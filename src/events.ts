import { Logging } from "@antelopejs/interface-core/logging";
import type {
  SubscriptionEvent,
  SubscriptionEventHandler,
  SubscriptionEventType,
} from "@antelopejs/interface-subscriptions";

import { ToSubscription } from "./view";
import type { StoredEvent, SubscriptionRecord } from "./records";

const handlers = new Map<string, SubscriptionEventHandler>();
const reportedFailures = new Set<string>();

export function RegisterHandler(
  id: string,
  handler: SubscriptionEventHandler,
): void {
  handlers.set(id, handler);
}

export function UnregisterHandler(id: string): void {
  handlers.delete(id);
}

export function RaiseEvent(
  record: SubscriptionRecord,
  type: SubscriptionEventType,
  createdAt: number,
  payment: string | null = null,
  occurrence: string | null = payment,
): StoredEvent {
  return {
    id:
      occurrence === null
        ? `${record._id}:${type}`
        : `${record._id}:${type}:${occurrence}`,
    type,
    createdAt,
    subscription: ToSubscription(record),
    payment,
  };
}

async function deliverOne(
  event: StoredEvent,
  metadata: SubscriptionRecord["metadata"],
): Promise<boolean> {
  const delivered: SubscriptionEvent = {
    id: event.id,
    type: event.type,
    createdAt: event.createdAt,
    subscription:
      metadata === null
        ? event.subscription
        : { ...event.subscription, metadata },
  };
  if (event.payment !== null) delivered.payment = event.payment;
  const outcomes = await Promise.allSettled(
    [...handlers.values()].map(async (handler) =>
      handler(structuredClone(delivered)),
    ),
  );
  const failure = outcomes.find((outcome) => outcome.status === "rejected");
  if (!failure) {
    reportedFailures.delete(event.id);
    return true;
  }
  if (!reportedFailures.has(event.id)) {
    reportedFailures.add(event.id);
    Logging.Error(
      `payment-subscriptions: a handler failed on ${event.type} of ${event.subscription.id}, the event is delivered again until every handler accepts it`,
      failure.reason,
    );
  }
  return false;
}

export async function Deliver({
  outbox,
  metadata,
}: SubscriptionRecord): Promise<string[]> {
  const delivered: string[] = [];
  for (const event of outbox) {
    if (!(await deliverOne(event, metadata))) break;
    delivered.push(event.id);
  }
  return delivered;
}
