import { randomUUID } from "node:crypto";
import { Logging } from "@antelopejs/interface-core/logging";
import { SubscriptionError } from "@antelopejs/interface-subscriptions";
import {
  CustomerNotFoundError,
  GetPayment,
  InvalidPaymentStateError,
  PaymentError,
  PaymentNotFoundError,
  UnsupportedOperationError,
} from "@antelopejs/interface-payment";

import { Now } from "./clock";
import { Deliver } from "./events";
import { IsPaymentError } from "./payment-error";
import { ToSubscription } from "./view";
import type { Settings } from "./config";
import type { ProviderSchedule } from "./schedule";
import {
  DueRecords,
  EnsureInstance,
  LoadRecord,
  MutateRecord,
  type RecordPatch,
  type StoredEvent,
  type SubscriptionRecord,
} from "./records";
import {
  Apply,
  ChargeKey,
  Decide,
  type Decision,
  type Outcome,
  RESULT_OF_PAYMENT,
  type Transition,
} from "./transitions";

const WRITE_ATTEMPTS = 5;
const REFUSALS = [
  CustomerNotFoundError,
  PaymentNotFoundError,
  InvalidPaymentStateError,
  UnsupportedOperationError,
];

function isRefusal(error: PaymentError): boolean {
  return REFUSALS.some(
    (refusal) => error instanceof refusal || error.name === refusal.name,
  );
}

function replayExpired(record: SubscriptionRecord): boolean {
  return (
    record.attemptReplayUntil == null || Now() >= record.attemptReplayUntil
  );
}

/**
 * Whether the next charge starts a new attempt: no method is pinned and no
 * attempt has started. A live record without `attemptStartedAt` also counts,
 * because the old live engine pinned the method before every charge, but
 * creation did not.
 */
function isFreshAttempt(record: SubscriptionRecord): boolean {
  return (
    record.attemptMethod === null &&
    (record.attemptStartedAt === null ||
      (record.attemptStartedAt === undefined && record.phase === "live"))
  );
}
const NO_LEASE = 0;
const MAX_REDELIVERY_MS = 60 * 60 * 1000;

export type WriteListener = (record: SubscriptionRecord) => void;

export interface EngineStats {
  claimed: number;
  claimsLost: number;
  charges: number;
}

function providerOf(record: SubscriptionRecord): string | undefined {
  return record.provider === "" ? undefined : record.provider;
}

export function Finalize(
  record: SubscriptionRecord,
  transition: Transition,
  now: number,
): RecordPatch {
  const outbox = [...record.outbox, ...transition.events];
  const nextActionAt =
    transition.patch.nextActionAt === undefined
      ? record.nextActionAt
      : transition.patch.nextActionAt;
  return {
    ...transition.patch,
    outbox,
    dueAt: outbox.length > 0 ? now : nextActionAt,
  };
}

function Combine(
  record: SubscriptionRecord,
  transition: Transition,
  extra: Partial<Transition>,
  now: number,
): Transition {
  const patch = { ...transition.patch, ...extra.patch };
  const after = { ...record, ...patch };
  const leading = (extra.events ?? []).map((event) => ({
    ...event,
    createdAt: now,
    subscription: ToSubscription(after),
  }));
  return { patch, events: [...leading, ...transition.events] };
}

export class Engine {
  readonly instanceId = randomUUID();
  readonly stats: EngineStats = { claimed: 0, claimsLost: 0, charges: 0 };
  private listener: WriteListener = () => undefined;
  private readonly inFlight = new Set<Promise<void>>();

  constructor(
    private readonly settings: Settings,
    private readonly schedule: ProviderSchedule,
  ) {}

  onWrite(listener: WriteListener): void {
    this.listener = listener;
  }

  notify(record: SubscriptionRecord): void {
    this.listener(record);
  }

  async sweep(isStopped = () => false): Promise<void> {
    await EnsureInstance();
    const due = await DueRecords(Now(), this.settings.batchSize);
    for (const record of due) {
      if (isStopped()) return;
      await this.process(record._id, record);
    }
  }

  /**
   * Claims the subscription and runs its due action. `held` is a copy the
   * caller already read: the claim tries it first, and reads the record again
   * when that copy cannot be claimed.
   */
  process(id: string, held?: SubscriptionRecord): Promise<void> {
    const work = this.processClaimed(id, held).finally(() =>
      this.inFlight.delete(work),
    );
    this.inFlight.add(work);
    return work;
  }

  private async processClaimed(
    id: string,
    held: SubscriptionRecord | undefined,
  ): Promise<void> {
    try {
      const claimed =
        (await this.claim(held)) ?? (await this.claim(await LoadRecord(id)));
      if (!claimed) return;
      const acted = await this.act(claimed);
      if (acted.outbox.length === 0 && acted.leaseOwner !== this.instanceId)
        return;
      await this.release(acted);
    } catch (error) {
      Logging.Error(`payment-subscriptions: processing ${id} failed`, error);
    }
  }

  processInBackground(id: string): void {
    void this.process(id);
  }

  async drain(): Promise<void> {
    await Promise.all(this.inFlight);
  }

  private async claim(
    record: SubscriptionRecord | undefined,
  ): Promise<SubscriptionRecord | undefined> {
    const now = Now();
    if (!record || record.phase !== "live") return undefined;
    if (record.dueAt === null || record.dueAt > now) return undefined;
    if (record.leaseOwner !== null && record.leaseUntil > now) return undefined;
    const leaseUntil = now + this.settings.leaseMs;
    const claimed = await MutateRecord(record, {
      leaseOwner: this.instanceId,
      leaseUntil,
      dueAt: leaseUntil,
    });
    this.stats[claimed ? "claimed" : "claimsLost"] += 1;
    return claimed;
  }

  private async act(record: SubscriptionRecord): Promise<SubscriptionRecord> {
    const now = Now();
    if (record.nextActionAt === null || record.nextActionAt > now)
      return record;
    const decided = Decide(record, now);
    const outcome = await this.perform(record, decided);
    const committed = await this.commit(record, decided, outcome);
    if (record.status !== "canceled" && committed.status === "canceled") {
      await this.releaseScheduleFor(committed);
    }
    return committed;
  }

  async pinAttemptMethod(
    record: SubscriptionRecord,
    decided: Decision,
  ): Promise<SubscriptionRecord | undefined> {
    if (decided.kind !== "charge" || !isFreshAttempt(record)) {
      return record;
    }
    const now = Now();
    return this.write(record, {
      attemptMethod: record.paymentMethod,
      attemptStartedAt: now,
      attemptReplayUntil: now + this.settings.guaranteedReplayMs,
    });
  }

  private async settleOrCharge(record: SubscriptionRecord, decided: Decision) {
    if (decided.kind !== "settle") return this.charge(record, decided);
    if (record.pendingPayment === null)
      throw new Error(`Subscription ${record._id} has no payment to settle`);
    return GetPayment(record.pendingPayment, providerOf(record));
  }

  /**
   * Runs the decided action against the provider and reports its outcome.
   * A charge that resumes an attempt, or runs with replay protection, rechecks
   * its replay window after pinning the attempt, because a process can stall
   * even between the durable write and the provider call.
   */
  async perform(
    record: SubscriptionRecord,
    decided: Decision,
  ): Promise<Outcome> {
    if (decided.kind === "end") return { kind: "end", payment: null };
    if (decided.kind === "charge") {
      const fresh = isFreshAttempt(record);
      if (record.reconciliationRequired || (!fresh && replayExpired(record))) {
        Logging.Error(
          `payment-subscriptions: reconciliation required for ${record._id}; charge replay protection unavailable or expired`,
        );
        return { kind: "reconcile", payment: null };
      }
      const pinned = await this.pinAttemptMethod(record, decided);
      if (!pinned)
        throw new Error(`Subscription ${record._id} changed before charging`);
      record = pinned;
      if (
        (!fresh || this.settings.guaranteedReplayMs > 0) &&
        replayExpired(record)
      ) {
        Logging.Error(
          `payment-subscriptions: reconciliation required for ${record._id}; charge replay protection expired before dispatch`,
        );
        return { kind: "reconcile", payment: null, record };
      }
    }
    try {
      const payment = await this.settleOrCharge(record, decided);
      return {
        kind: RESULT_OF_PAYMENT[payment.status],
        payment: payment.id,
        reported: payment,
        record,
      };
    } catch (error) {
      if (!IsPaymentError(error)) throw error;
      const kind = isRefusal(error)
        ? decided.kind === "settle"
          ? "reconcile"
          : "failed"
        : decided.kind === "charge" && replayExpired(record)
          ? "reconcile"
          : "error";
      Logging.Warn(
        `payment-subscriptions: ${kind === "reconcile" ? "reconciliation required for" : kind === "failed" ? "the provider refused" : "the provider could not take"} ${record._id}'s charge`,
        error.message,
      );
      return { kind, payment: null, reason: error.message, record };
    }
  }

  private charge(record: SubscriptionRecord, decided: Decision) {
    this.stats.charges += 1;
    return this.schedule.charge({
      subscription: {
        ...ToSubscription(record),
        paymentMethod: record.attemptMethod ?? record.paymentMethod,
      },
      description: record.description ?? undefined,
      provider: providerOf(record),
      providerReference: record.providerReference ?? undefined,
      idempotencyKey: ChargeKey(record, decided),
    });
  }

  /**
   * Applies the outcome to the stored record and persists it. The first write
   * expects the revision that `perform` left, or that of `record` when the
   * outcome carries none. When another write landed since, the record is
   * reloaded and the outcome is applied to what is stored now. When no event
   * waits for delivery, not even one that another writer left, the same write
   * drops the lease of this instance.
   */
  async commit(
    record: SubscriptionRecord,
    decided: Decision,
    outcome: Outcome,
    extra: Partial<Transition> = {},
  ): Promise<SubscriptionRecord> {
    let current: SubscriptionRecord | undefined = outcome.record ?? record;
    for (let attempt = 0; attempt <= WRITE_ATTEMPTS && current; attempt += 1) {
      const now = Now();
      const transition = Apply(current, decided, outcome, now, this.settings);
      if (!transition) return current;
      const patch = Finalize(
        current,
        Combine(current, transition, extra, now),
        now,
      );
      if (
        patch.outbox?.length === 0 &&
        current.leaseOwner === this.instanceId
      ) {
        patch.leaseOwner = null;
        patch.leaseUntil = NO_LEASE;
      }
      const written = await this.write(current, patch);
      if (written) return written;
      current = await LoadRecord(record._id);
    }
    throw new SubscriptionError(
      `Could not persist the payment outcome for subscription ${record._id}; replay the original idempotency key to recover`,
    );
  }

  async write(
    record: SubscriptionRecord,
    patch: RecordPatch,
  ): Promise<SubscriptionRecord | undefined> {
    const written = await MutateRecord(record, patch);
    if (written && (record.dueAt !== null || written.dueAt !== null))
      this.listener(written);
    return written;
  }

  async release(record: SubscriptionRecord): Promise<void> {
    const deliveredIds = await Deliver(record);
    const delivered = new Set(deliveredIds);
    const failed = deliveredIds.length < record.outbox.length;
    let current: SubscriptionRecord | undefined = record;
    for (let attempt = 0; attempt < WRITE_ATTEMPTS && current; attempt += 1) {
      const written = await this.write(
        current,
        this.releasePatch(current, delivered, failed),
      );
      if (written) return;
      current = await LoadRecord(record._id);
    }
  }

  private releasePatch(
    record: SubscriptionRecord,
    delivered: Set<string>,
    failed: boolean,
  ): RecordPatch {
    const outbox = record.outbox.filter((event) => !delivered.has(event.id));
    const patch: RecordPatch = {
      outbox,
      dueAt:
        outbox.length === 0
          ? record.nextActionAt
          : failed
            ? this.redeliveryAt(outbox[0], record.nextActionAt)
            : Now(),
    };
    if (record.leaseOwner === this.instanceId) {
      patch.leaseOwner = null;
      patch.leaseUntil = NO_LEASE;
    }
    return patch;
  }

  /**
   * The delay grows with the age of the refused event, from `errorBackoffMs` up
   * to `MAX_REDELIVERY_MS`. A renewal that is due waits `errorBackoffMs` at
   * most.
   */
  private redeliveryAt(
    refused: StoredEvent,
    nextActionAt: number | null,
  ): number {
    const now = Now();
    const soonest = now + this.settings.errorBackoffMs;
    const slowed = Math.max(
      soonest,
      now + Math.min(now - refused.createdAt, MAX_REDELIVERY_MS),
    );
    return nextActionAt === null
      ? slowed
      : Math.min(slowed, Math.max(nextActionAt, soonest));
  }

  async releaseScheduleFor(record: SubscriptionRecord): Promise<void> {
    try {
      await this.schedule.release(
        ToSubscription(record),
        record.providerReference ?? undefined,
        providerOf(record),
      );
    } catch (error) {
      Logging.Warn(
        `payment-subscriptions: releasing ${record._id} with the provider failed`,
        error,
      );
    }
  }
}
