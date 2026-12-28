import { randomUUID } from "node:crypto";
import {
  type AtomicRecord,
  Schema,
  ValidateAtomicMutation,
} from "@antelopejs/interface-database";
import type { Amount } from "@antelopejs/interface-payment";
import type {
  Subscription,
  SubscriptionEndReason,
  SubscriptionEventType,
  SubscriptionInterval,
  SubscriptionStatus,
} from "@antelopejs/interface-subscriptions";

type Phase = "creating" | "live" | "refused";

export type Snapshot = Omit<Subscription, "vendorData">;

export interface StoredEvent {
  id: string;
  type: SubscriptionEventType;
  createdAt: number;
  subscription: Snapshot;
  payment: string | null;
}

export interface SubscriptionRecord {
  _id: string;
  revision: string;
  phase: Phase;
  provider: string;
  reference: string;
  customer: string;
  paymentMethod: string;
  amount: Amount;
  interval: SubscriptionInterval;
  intervalCount: number;
  description: string | null;
  metadata: Record<string, string> | null;
  status: SubscriptionStatus;
  anchor: number;
  periodIndex: number;
  currentPeriodStart: number;
  currentPeriodEnd: number;
  trialEnd: number | null;
  cancelAtPeriodEnd: boolean;
  endedAt: number | null;
  endReason: SubscriptionEndReason | null;
  latestPayment: string | null;
  attempt: number;
  pendingPayment: string | null;
  refusedPayment: string | null;
  refusal: string | null;
  attemptMethod: string | null;
  attemptStartedAt?: number | null;
  attemptReplayUntil?: number | null;
  reconciliationRequired?: boolean;
  providerReference: string | null;
  nextActionAt: number | null;
  dueAt: number | null;
  leaseOwner: string | null;
  leaseUntil: number;
  outbox: StoredEvent[];
  operationKeys: string[];
  createdAt: number;
  createdOrder: number;
}

export type RecordPatch = Partial<Omit<SubscriptionRecord, "_id" | "revision">>;

interface Tables {
  subscriptions: SubscriptionRecord;
}

const SCHEMA_ID = "payment-subscriptions";
const NOT_DUE = null;
const EARLIEST_DUE = Number.MIN_SAFE_INTEGER;

const schema = new Schema<Tables>(SCHEMA_ID, {
  subscriptions: {
    fields: {},
    indexes: { dueAt: {}, customer: {} },
  },
});

let defaultInstance: Promise<string> | undefined;

/**
 * Creates the default instance, which holds every record. A database module
 * may refuse a query on an instance that was never created, and another module
 * can call this one before `start()`, so each flow awaits this before its first
 * read. It runs once per process, and again after a failure.
 */
export function EnsureInstance(): Promise<string> {
  defaultInstance ??= schema
    .createInstance()
    .run()
    .catch((error: unknown) => {
      defaultInstance = undefined;
      throw error;
    });
  return defaultInstance;
}

function table() {
  return schema.instance().table("subscriptions");
}

export function NewRevision(): string {
  return randomUUID();
}

export async function LoadRecord(
  id: string,
): Promise<SubscriptionRecord | undefined> {
  await EnsureInstance();
  return (await table().get(id).run()) ?? undefined;
}

export async function InsertRecord(
  record: SubscriptionRecord,
): Promise<boolean> {
  try {
    await table().insert(record).run();
    return true;
  } catch (error) {
    if (await LoadRecord(record._id)) return false;
    throw error;
  }
}

type RequestField = string | { [key: string]: RequestField };

function isWritable(key: string, value: RequestField | null): boolean {
  try {
    ValidateAtomicMutation<AtomicRecord>(SCHEMA_ID, {
      type: "update",
      revisionField: "revision",
      expectedRevision: "current",
      nextRevision: "next",
      patch: { metadata: { [key]: value } },
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Names the first of `fields` that no database can write in a conditional
 * update, as the path to its key. A top-level `undefined` is writable, because
 * the insert stores it as null.
 */
export function UnwritableKey(fields: RequestField): string | undefined {
  const entries: [string, RequestField | undefined][] = Object.entries(fields);
  for (const [key, value] of entries) {
    if (isWritable(key, value ?? null)) continue;
    const nested =
      value !== undefined && isWritable(key, null)
        ? UnwritableKey(value)
        : undefined;
    return [JSON.stringify(key), nested].filter(Boolean).join(" > ");
  }
  return undefined;
}

function withoutMetadata(event: StoredEvent): StoredEvent {
  const { metadata: _, ...subscription } = event.subscription;
  return { ...event, subscription };
}

function writable(record: SubscriptionRecord, patch: RecordPatch): RecordPatch {
  if (!patch.outbox || !UnwritableKey(record.metadata ?? {})) return patch;
  return { ...patch, outbox: patch.outbox.map(withoutMetadata) };
}

/**
 * Writes `patch` when the record still has the revision that was read. The
 * events of a record whose metadata no conditional update can write are stored
 * without it, and `Deliver` takes it from the record.
 */
export async function MutateRecord(
  record: SubscriptionRecord,
  patch: RecordPatch,
): Promise<SubscriptionRecord | undefined> {
  const nextRevision = NewRevision();
  const outcome = await table()
    .atomicMutation(record._id, {
      type: "update",
      revisionField: "revision",
      expectedRevision: record.revision,
      nextRevision,
      patch: writable(record, patch),
    })
    .run();
  if (outcome !== "applied") return undefined;
  return { ...record, ...patch, revision: nextRevision };
}

export async function DueRecordIds(
  now: number,
  limit: number,
): Promise<string[]> {
  const due = await table()
    .between("dueAt", EARLIEST_DUE, now + 1)
    .filter((record) =>
      record.key("dueAt").ne(NOT_DUE).and(record.key("dueAt").le(now)),
    )
    .orderBy("dueAt", "asc")
    .slice(0, limit)
    .run();
  return due.map((record) => record._id);
}

export async function CustomerRecords(
  customer: string,
  provider: string,
): Promise<SubscriptionRecord[]> {
  await EnsureInstance();
  return table()
    .getAll(customer, "customer")
    .filter((record) =>
      record.key("provider").eq(provider).and(record.key("phase").eq("live")),
    )
    .orderBy("createdOrder", "desc")
    .run();
}
