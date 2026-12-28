import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { Schema } from "@antelopejs/interface-database";
import { Events } from "@antelopejs/interface-core/modules";
import {
  CreateCustomer,
  CreatePayment,
  ListPaymentMethods,
} from "@antelopejs/interface-payment";
import {
  CreateSubscription,
  GetSubscription,
  type Subscription,
  type SubscriptionEvent,
  SubscriptionEvents,
  type SubscriptionRequest,
} from "@antelopejs/interface-subscriptions";

import { type LedgerEntry, testControl } from "../../test/payment-provider";
import type { Engine } from "../engine";
import { Runtime } from "../runtime";
import { start, stop } from "../index";
import { type Clock, SYSTEM_CLOCK, UseClock } from "../clock";

after(
  "quiesce renewals before the runner tears down the database provider",
  () => stop(),
);

const SECOND_MS = 1000;
export const MINUTE_MS = 60 * SECOND_MS;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;
export const SUITE_TIMEOUT = 30_000;
const SETTLE_TIMEOUT = 10_000;
const SETTLE_POLL = 25;
const DELIVERY_LAG_MS = 2 * SETTLE_POLL;
const PERIOD_VALUE = 1900;

export const CLOCK_UNDER_TEST =
  process.env.ANTELOPE_SUBSCRIPTIONS_TEST_CLOCK ?? "polling";

export function defined<T>(value: T | null | undefined): T {
  assert.ok(value !== null && value !== undefined, "expected a value");
  return value;
}

export const provider = testControl;
export const TOKENS = provider.TOKENS;

export function chargesMade(subscriptionId: string): LedgerEntry[] {
  return provider
    .chargesFor(subscriptionId)
    .filter((entry) => !entry.replayed && !entry.unreachable);
}

export class ManualClock implements Clock {
  constructor(public time: number) {}

  now(): number {
    return this.time;
  }

  advanceTo(time: number): void {
    assert.ok(time >= this.time, "the clock only moves forward");
    this.time = time;
  }

  advance(ms: number): void {
    this.time += ms;
  }
}

async function forgetSubscriptions(): Promise<void> {
  await Runtime().engine.drain();
  await defined(Schema.list().get("payment-subscriptions"))
    .instance()
    .table("subscriptions")
    .delete()
    .run();
}

/**
 * Sets the clock to `start` before each test of the suite, on an empty table:
 * a clock moved forward makes every subscription an earlier test left behind
 * due, and the test would sweep them all.
 */
export function useManualClock(start: number): ManualClock {
  const clock = new ManualClock(start);
  beforeEach(async () => {
    await forgetSubscriptions();
    clock.time = start;
    UseClock(clock);
  });
  afterEach(() => UseClock(SYSTEM_CLOCK));
  return clock;
}

/**
 * Sweeps until the subscription matches `predicate`, then waits for the
 * engine work in flight, so the events of the matching write are delivered
 * before it returns. The renewal clock can commit that write in the
 * background and deliver its outbox only afterwards.
 */
export async function settleOn(
  id: string,
  predicate: (subscription: Subscription) => boolean,
  label: string,
  account?: string,
  engine: Pick<Engine, "sweep"> = Runtime().engine,
): Promise<Subscription> {
  const deadline = Date.now() + SETTLE_TIMEOUT;
  let subscription = await GetSubscription(id, account);
  while (!predicate(subscription) && Date.now() < deadline) {
    await engine.sweep();
    await delay(SETTLE_POLL);
    subscription = await GetSubscription(id, account);
  }
  await Runtime().engine.drain();
  assert.ok(
    predicate(subscription),
    `${label}: got ${JSON.stringify(subscription)}`,
  );
  return subscription;
}

export async function quiesce(): Promise<void> {
  await Runtime().engine.drain();
  await Runtime().engine.sweep();
  await Runtime().engine.drain();
}

export async function withTriggerStopped(
  work: () => Promise<void>,
): Promise<void> {
  await stop();
  try {
    await work();
  } finally {
    await start();
    Events.ModulesStarted.emit();
  }
}

export function key(): string {
  return `fallback-suite-${randomUUID()}`;
}

export interface Payer {
  customer: string;
  paymentMethod: string;
}

export async function saveMethod(
  customer: string,
  token: string,
  account?: string,
): Promise<string> {
  const before = new Set(
    (await ListPaymentMethods(customer, account)).map((method) => method.id),
  );
  await CreatePayment(
    {
      amount: { value: PERIOD_VALUE, currency: "EUR" },
      reference: `save-${randomUUID()}`,
      customer,
      paymentMethod: token,
      savePaymentMethod: true,
      returnUrl: "https://merchant.invalid/return",
    },
    key(),
    account,
  );
  const saved = (await ListPaymentMethods(customer, account)).find(
    (method) => !before.has(method.id),
  );
  assert.ok(saved, "the saving payment must save a method");
  return saved.id;
}

export async function newPayer(
  token: string = TOKENS.succeeds,
  account?: string,
): Promise<Payer> {
  const customer = await CreateCustomer(
    { name: "Fallback Payer" },
    key(),
    account,
  );
  return {
    customer: customer.id,
    paymentMethod: await saveMethod(customer.id, token, account),
  };
}

export function monthly(
  payer: Payer,
  overrides: Partial<SubscriptionRequest> = {},
): SubscriptionRequest {
  return {
    reference: `fallback-${randomUUID()}`,
    customer: payer.customer,
    paymentMethod: payer.paymentMethod,
    amount: { value: PERIOD_VALUE, currency: "EUR" },
    interval: "month",
    ...overrides,
  };
}

/**
 * Creates a monthly subscription and waits for the engine work in flight, so
 * the creation lease is released before a test moves the clock. A clock move
 * past a live lease lets another process claim the record and deliver its
 * outbox a second time.
 */
export async function subscribe(
  payer: Payer,
  overrides: Partial<SubscriptionRequest> = {},
  account?: string,
): Promise<Subscription> {
  const created = await CreateSubscription(
    monthly(payer, overrides),
    key(),
    account,
  );
  await Runtime().engine.drain();
  return created;
}

/**
 * Records the events delivered to this instance. Each delivery lags by
 * `DELIVERY_LAG_MS`, so the delivering engine keeps its lease and outbox open
 * long enough that a test reading events or moving the clock before
 * `engine.drain()` fails on every run, not only on a loaded runner.
 */
export function recordEvents(): SubscriptionEvent[] {
  const received: SubscriptionEvent[] = [];
  const id = `fallback-suite-${randomUUID()}`;
  before(() =>
    SubscriptionEvents.register(id, async (event) => {
      await delay(DELIVERY_LAG_MS);
      received.push(event);
    }),
  );
  after(() => SubscriptionEvents.unregister(id));
  return received;
}

export function eventTypes(
  received: SubscriptionEvent[],
  id: string,
): string[] {
  return received
    .filter((event) => event.subscription.id === id)
    .map((event) => event.type);
}
