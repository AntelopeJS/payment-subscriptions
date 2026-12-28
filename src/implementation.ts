import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { GetPayment, ListPaymentMethods } from "@antelopejs/interface-payment";
import {
  type CancellationTiming,
  InvalidSubscriptionRequestError,
  InvalidSubscriptionStateError,
  type Subscription,
  SubscriptionError,
  SubscriptionNotFoundError,
  SubscriptionPaymentError,
  type SubscriptionRequest,
  ValidateSubscriptionRequest,
} from "@antelopejs/interface-subscriptions";

import { Now } from "./clock";
import { IsPaymentError } from "./payment-error";
import { Finalize } from "./engine";
import { PeriodBoundary } from "./calendar";
import { Runtime } from "./runtime";
import { ToSubscription } from "./view";
import { InitialRecord } from "./initial";
import { Decide, type Transition } from "./transitions";
import { RaiseEvent, RegisterHandler, UnregisterHandler } from "./events";
import {
  CustomerRecords,
  InsertRecord,
  LoadRecord,
  type RecordPatch,
  type SubscriptionRecord,
  UnwritableKey,
} from "./records";

const WRITE_ATTEMPTS = 5;
const REMEMBERED_OPERATIONS = 50;
const CREATION_WAIT_MS = 15_000;
const CREATION_POLL_MS = 100;
const SUBSCRIPTION_ID = /^sub_[\da-f]{32}$/;

function providerKey(provider: string | undefined): string {
  return provider ?? "";
}

function subscriptionId(
  idempotencyKey: string,
  provider: string | undefined,
): string {
  const digest = createHash("sha256")
    .update(`${providerKey(provider)}\n${idempotencyKey}`)
    .digest("hex");
  return `sub_${digest.slice(0, 32)}`;
}

async function loadLive(
  id: string,
  provider: string | undefined,
): Promise<SubscriptionRecord> {
  const record = SUBSCRIPTION_ID.test(id) ? await LoadRecord(id) : undefined;
  if (
    !record ||
    record.phase !== "live" ||
    record.provider !== providerKey(provider)
  ) {
    throw new SubscriptionNotFoundError(id);
  }
  return record;
}

async function wrappingProviderFailure<Result>(
  work: Promise<Result>,
): Promise<Result> {
  try {
    return await work;
  } catch (error) {
    if (IsPaymentError(error)) {
      throw new SubscriptionError(
        `The payment provider failed: ${error.message}`,
        error.providerCode,
      );
    }
    throw error;
  }
}

/**
 * Ends a creation that made no subscription, unless its lease expired and
 * another call took the record over. Returns whether this call ended it.
 */
async function abandonCreation(
  claimed: SubscriptionRecord,
  patch: RecordPatch,
): Promise<boolean> {
  const current = await LoadRecord(claimed._id);
  if (
    current?.phase !== "creating" ||
    current.leaseOwner !== claimed.leaseOwner ||
    current.leaseUntil !== claimed.leaseUntil
  )
    return false;
  const written = await Runtime().engine.write(current, {
    ...patch,
    leaseOwner: null,
    leaseUntil: 0,
  });
  return written !== undefined;
}

async function completeCreation(
  record: SubscriptionRecord,
  provider: string | undefined,
): Promise<Subscription> {
  const { engine } = Runtime();
  const decided = Decide(record, Now());
  const outcome = await wrappingProviderFailure(
    engine.perform(record, decided),
  );
  if (outcome.kind === "error") {
    if (!(await abandonCreation(record, {})))
      return replayCreation(record._id, provider);
    throw new SubscriptionError(
      "The payment provider could not be reached; replay the idempotency key to retry",
    );
  }
  if (outcome.kind === "reconcile") {
    const isHeld = await abandonCreation(record, {
      reconciliationRequired: true,
      nextActionAt: null,
      dueAt: null,
    });
    if (!isHeld) return replayCreation(record._id, provider);
    throw new SubscriptionError(
      `Subscription ${record._id} requires reconciliation; charge replay protection unavailable or expired`,
    );
  }
  if (outcome.kind === "failed") {
    const isRefused = await abandonCreation(record, {
      phase: "refused",
      refusedPayment: outcome.payment,
      refusal: outcome.reason ?? null,
    });
    if (!isRefused) return replayCreation(record._id, provider);
    if (outcome.reported && record.attemptStartedAt === null)
      throw new SubscriptionPaymentError(outcome.reported);
    throw await refusalOf(record, outcome.payment, outcome.reason, provider);
  }
  const live = await engine.commit(record, decided, outcome, {
    patch: { phase: "live" },
    events: [RaiseEvent(record, "subscription.created", Now())],
  });
  await engine.release(live);
  return ToSubscription(live);
}

async function refusalOf(
  record: SubscriptionRecord,
  payment: string | null,
  reason: string | undefined,
  provider: string | undefined,
): Promise<SubscriptionError> {
  if (payment !== null) {
    return new SubscriptionPaymentError(
      await wrappingProviderFailure(GetPayment(payment, provider)),
    );
  }
  return new InvalidSubscriptionRequestError(
    `The payment provider refused to charge ${record.paymentMethod}: ${reason ?? "no reason given"}`,
  );
}

async function waitForCreation(
  id: string,
): Promise<SubscriptionRecord | undefined> {
  const deadline = Date.now() + CREATION_WAIT_MS;
  let record = await LoadRecord(id);
  while (
    record?.phase === "creating" &&
    record.leaseUntil > Now() &&
    Date.now() < deadline
  ) {
    await delay(CREATION_POLL_MS);
    record = await LoadRecord(id);
  }
  return record;
}

async function resumeCreation(
  record: SubscriptionRecord,
  provider: string | undefined,
) {
  const { engine, settings } = Runtime();
  const claimed = await engine.write(record, {
    leaseOwner: engine.instanceId,
    leaseUntil: Now() + settings.leaseMs,
  });
  if (!claimed) return replayCreation(record._id, provider);
  return completeCreation(claimed, provider);
}

async function replayCreation(
  id: string,
  provider: string | undefined,
): Promise<Subscription> {
  const record = await waitForCreation(id);
  if (!record)
    throw new SubscriptionError(`Subscription ${id} vanished during creation`);
  if (record.phase === "live") return ToSubscription(record);
  if (record.phase === "refused") {
    throw await refusalOf(
      record,
      record.refusedPayment,
      record.refusal ?? undefined,
      provider,
    );
  }
  if (record.leaseUntil > Now()) {
    throw new SubscriptionError(
      `Subscription ${id} is still being created; replay the key later`,
    );
  }
  return resumeCreation(record, provider);
}

function assertPeriodHasEnd(record: SubscriptionRecord): void {
  const { anchor, interval, intervalCount } = record;
  if (Number.isFinite(PeriodBoundary(anchor, interval, intervalCount, 1)))
    return;
  throw new InvalidSubscriptionRequestError(
    `A period of ${intervalCount} ${interval} ends after the last date the module can represent`,
  );
}

function assertWritable(record: SubscriptionRecord): void {
  const { reference, customer, paymentMethod, metadata } = record;
  const field = UnwritableKey({ reference, customer, paymentMethod });
  if (field !== undefined)
    throw new InvalidSubscriptionRequestError(
      `${field} cannot be stored: it must be a string`,
    );
  const unwritable = UnwritableKey(metadata ?? {});
  if (unwritable === undefined) return;
  throw new InvalidSubscriptionRequestError(
    `metadata key ${unwritable} cannot be stored: a key must be non-empty, contain no "." and not start with "$", and its value must be a string`,
  );
}

async function CreateSubscription(
  request: SubscriptionRequest,
  idempotencyKey: string,
  provider?: string,
): Promise<Subscription> {
  const { engine, settings, schedule } = Runtime();
  ValidateSubscriptionRequest(request);
  const id = subscriptionId(idempotencyKey, provider);
  if (await LoadRecord(id)) return replayCreation(id, provider);
  ValidateSubscriptionRequest(request, Now());
  const record = InitialRecord(request, {
    id,
    provider: providerKey(provider),
    now: Now(),
    instanceId: engine.instanceId,
    settings,
  });
  assertPeriodHasEnd(record);
  assertWritable(record);
  record.providerReference =
    (await wrappingProviderFailure(
      schedule.register(ToSubscription(record), provider),
    )) ?? null;
  if (!(await InsertRecord(record))) return replayCreation(id, provider);
  if (record.phase === "live") {
    engine.notify(record);
    engine.processInBackground(id);
    return ToSubscription(record);
  }
  return completeCreation(record, provider);
}

async function GetSubscription(
  id: string,
  provider?: string,
): Promise<Subscription> {
  return ToSubscription(await loadLive(id, provider));
}

async function ListSubscriptions(
  customer: string,
  provider?: string,
): Promise<Subscription[]> {
  return (await CustomerRecords(customer, providerKey(provider))).map(
    ToSubscription,
  );
}

type Change = (
  record: SubscriptionRecord,
  now: number,
) => Promise<Transition> | Transition;

async function changeLive(
  id: string,
  idempotencyKey: string,
  provider: string | undefined,
  change: Change,
): Promise<SubscriptionRecord> {
  const { engine } = Runtime();
  for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt += 1) {
    const record = await loadLive(id, provider);
    if (record.operationKeys.includes(idempotencyKey)) return record;
    const now = Now();
    const transition = await change(record, now);
    const operationKeys = [...record.operationKeys, idempotencyKey].slice(
      -REMEMBERED_OPERATIONS,
    );
    const written = await engine.write(record, {
      ...Finalize(record, transition, now),
      operationKeys,
    });
    if (!written) continue;
    if (transition.events.length > 0) engine.processInBackground(id);
    return written;
  }
  throw new SubscriptionError(
    `Subscription ${id} kept changing underneath the request; retry it`,
  );
}

function assertNotEnded(record: SubscriptionRecord): void {
  if (record.status === "canceled") {
    throw new InvalidSubscriptionStateError(
      `Subscription ${record._id} has ended`,
      record.status,
    );
  }
}

const CANCELLATIONS: Record<CancellationTiming, Change> = {
  now: (record, now) => {
    const patch = {
      status: "canceled" as const,
      endedAt: now,
      endReason: "requested" as const,
      reconciliationRequired:
        record.reconciliationRequired ||
        (record.pendingPayment === null && record.attemptMethod !== null),
      nextActionAt: record.pendingPayment === null ? null : record.nextActionAt,
    };
    const ended = { ...record, ...patch };
    return { patch, events: [RaiseEvent(ended, "subscription.canceled", now)] };
  },
  period_end: (record) => ({
    patch: {
      cancelAtPeriodEnd: true,
      nextActionAt:
        record.nextActionAt === null
          ? null
          : Math.min(record.nextActionAt, record.currentPeriodEnd),
    },
    events: [],
  }),
};

async function CancelSubscription(
  id: string,
  idempotencyKey: string,
  timing: CancellationTiming,
  provider?: string,
): Promise<Subscription> {
  if (!Object.prototype.hasOwnProperty.call(CANCELLATIONS, timing))
    throw new InvalidSubscriptionRequestError(
      `Unknown cancellation timing: ${timing}`,
    );
  const cancel = CANCELLATIONS[timing];
  const canceled = await changeLive(
    id,
    idempotencyKey,
    provider,
    (record, now) => {
      assertNotEnded(record);
      return cancel(record, now);
    },
  );
  if (canceled.status === "canceled")
    await Runtime().engine.releaseScheduleFor(canceled);
  return ToSubscription(canceled);
}

async function UpdateSubscriptionPaymentMethod(
  id: string,
  paymentMethod: string,
  idempotencyKey: string,
  provider?: string,
): Promise<Subscription> {
  const updated = await changeLive(
    id,
    idempotencyKey,
    provider,
    async (record) => {
      assertNotEnded(record);
      const saved = await wrappingProviderFailure(
        ListPaymentMethods(record.customer, provider).catch(
          (error: unknown) => {
            if (IsPaymentError(error) && error.name === "CustomerNotFoundError")
              return [];
            throw error;
          },
        ),
      );
      if (!saved.some((method) => method.id === paymentMethod)) {
        throw new InvalidSubscriptionRequestError(
          `Payment method ${paymentMethod} is not saved against customer ${record.customer}`,
        );
      }
      return { patch: { paymentMethod }, events: [] };
    },
  );
  return ToSubscription(updated);
}

export const Implementation = {
  CreateSubscription,
  GetSubscription,
  ListSubscriptions,
  CancelSubscription,
  UpdateSubscriptionPaymentMethod,
  SubscriptionEvents: {
    register: RegisterHandler,
    unregister: UnregisterHandler,
  },
};
