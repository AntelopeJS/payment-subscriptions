import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import {
  DetachPaymentMethod,
  type Payment,
} from "@antelopejs/interface-payment";
import {
  CancelSubscription,
  CreateSubscription,
  GetSubscription,
  InvalidSubscriptionRequestError,
  ListSubscriptions,
  type SubscriptionEvent,
  SubscriptionEvents,
  type SubscriptionRequest,
  UpdateSubscriptionPaymentMethod,
  isSubscriptionPaymentError,
} from "@antelopejs/interface-subscriptions";

import { Engine } from "../engine";
import { Runtime, SetRuntime } from "../runtime";
import { InitialRecord } from "../initial";
import { InsertRecord, LoadRecord } from "../records";
import { Decide } from "../transitions";
import type { ProviderSchedule } from "../schedule";
import {
  DAY_MS,
  MINUTE_MS,
  SUITE_TIMEOUT,
  TOKENS,
  chargesMade,
  key,
  monthly,
  newPayer,
  provider,
  quiesce,
  recordEvents,
  saveMethod,
  settleOn,
  subscribe,
  useManualClock,
  withTriggerStopped,
  defined,
} from "./support";

const START = Date.UTC(2028, 4, 15, 10);
const MONTH_LATER = Date.UTC(2028, 5, 15, 10);
const RETRY_OFFSETS = [0, DAY_MS, 4 * DAY_MS, 11 * DAY_MS];

describe("[fallback] a provider that refuses the charge outright", function () {
  this.timeout(SUITE_TIMEOUT);
  const clock = useManualClock(START);
  const received = recordEvents();

  it("treats a removed payment method as a declined renewal, not an outage", async () => {
    const payer = await newPayer();
    const created = await subscribe(payer);
    await DetachPaymentMethod(payer.paymentMethod, key());

    clock.advanceTo(MONTH_LATER);
    const failed = await settleOn(
      created.id,
      (s) => s.status === "past_due",
      "refused renewal",
    );
    assert.equal(failed.currentPeriodStart, MONTH_LATER);
    assert.equal(failed.latestPayment, created.latestPayment);
    const failure = received.find(
      (event) =>
        event.subscription.id === created.id &&
        event.type === "subscription.payment_failed",
    );
    assert.ok(failure, "the refusal is reported");
    assert.equal(failure.payment, undefined, "no charge was made to point at");
  });

  it("ends it under the retry policy, reporting each refusal once", async () => {
    const payer = await newPayer();
    const created = await subscribe(payer);
    await DetachPaymentMethod(payer.paymentMethod, key());

    await withTriggerStopped(async () => {
      const { engine } = Runtime();
      for (const offset of RETRY_OFFSETS) {
        clock.advanceTo(MONTH_LATER + offset);
        await engine.process(created.id);
      }
    });
    const ended = await GetSubscription(created.id);
    assert.equal(ended.status, "canceled");
    assert.equal(ended.endReason, "payment_failed");
    const failures = received.filter(
      (event) =>
        event.subscription.id === created.id &&
        event.type === "subscription.payment_failed",
    );
    assert.equal(failures.length, RETRY_OFFSETS.length);
    assert.equal(
      new Set(failures.map((event) => event.id)).size,
      failures.length,
    );
  });

  it("refuses a subscription on a removed method, and refuses its replay the same way", async () => {
    const payer = await newPayer();
    await DetachPaymentMethod(payer.paymentMethod, key());
    const request = {
      reference: `refused-${payer.customer}`,
      customer: payer.customer,
      paymentMethod: payer.paymentMethod,
      amount: { value: 1900, currency: "EUR" },
      interval: "month" as const,
    };
    const idempotencyKey = key();

    await assert.rejects(
      CreateSubscription(request, idempotencyKey),
      InvalidSubscriptionRequestError,
    );
    await assert.rejects(
      CreateSubscription(request, idempotencyKey),
      InvalidSubscriptionRequestError,
    );
  });
});

describe("[fallback] a request that no database can write", function () {
  this.timeout(SUITE_TIMEOUT);
  const clock = useManualClock(START);
  afterEach(() => provider.setLosesResponses(false));

  const callsFor = (customer: string) =>
    provider.ledger().filter((entry) => entry.request.customer === customer);

  const nested: Record<string, string> = {};
  Reflect.set(nested, "order", { lines: [{ "line.id": "1" }] });
  const endless: Partial<SubscriptionRequest> = {};
  Reflect.set(endless, "reference", Infinity);
  const badKey = (named: string) =>
    `metadata key ${named} cannot be stored: a key must be non-empty, contain no "." and not start with "$", and its value must be a string`;
  const REFUSED: [string, Partial<SubscriptionRequest>][] = [
    [badKey('"order.id"'), { metadata: { plan: "pro", "order.id": "1" } }],
    [badKey('"$order"'), { metadata: { $order: "1" } }],
    [badKey('""'), { metadata: { "": "1" } }],
    [badKey('"order" > "lines" > "0" > "line.id"'), { metadata: nested }],
    ['"reference" cannot be stored: it must be a string', endless],
  ];
  for (const [message, fields] of REFUSED) {
    it(`refuses before any provider call: ${message}`, async () => {
      const request = monthly(await newPayer(), fields);
      const calls = callsFor(request.customer).length;

      const outcomes = await Promise.allSettled([
        CreateSubscription(request, key()),
        CreateSubscription({ ...request, trialEnd: START + DAY_MS }, key()),
      ]);
      assert.equal(
        callsFor(request.customer).length,
        calls,
        "nothing is charged",
      );
      for (const outcome of outcomes) {
        assert.equal(outcome.status, "rejected");
        assert.equal(outcome.reason.name, "InvalidSubscriptionRequestError");
        assert.equal(outcome.reason.message, message);
      }
      assert.deepEqual(await ListSubscriptions(request.customer), []);
    });
  }

  it("keeps the keys that only look special, and an optional value left out", async () => {
    const metadata = { id: "1", _id: "2", revision: "3", a$b: "4", "é-": "" };
    const request = monthly(await newPayer(), { metadata });
    Reflect.set(metadata, "coupon", undefined);
    const created = await CreateSubscription(request, key());
    assert.deepEqual((await GetSubscription(created.id)).metadata, {
      ...metadata,
      coupon: null,
    });
  });

  it("still finishes a charged creation when its key is replayed with such metadata", async () => {
    const request = monthly(await newPayer());
    const operation = key();
    provider.setLosesResponses(true);
    await assert.rejects(CreateSubscription(request, operation));
    provider.setLosesResponses(false);

    const recovered = await CreateSubscription(
      { ...request, metadata: { "order.id": "1" } },
      operation,
    );
    assert.equal(recovered.status, "active");
    assert.equal(chargesMade(recovered.id).length, 1);
  });

  it("renews, reports and cancels a trial stored with such metadata by an earlier version, after a handler failed", async () => {
    const payer = await newPayer();
    const metadata = { "order.id": "1" };
    const trialEnd = START + DAY_MS;
    const id = `sub_${randomBytes(16).toString("hex")}`;
    const handler = `fails-once-${id}`;
    const received: SubscriptionEvent[] = [];
    let isDown = true;
    SubscriptionEvents.register(handler, (event) => {
      if (event.subscription.id !== id) return;
      if (isDown) throw new Error("the handler is down");
      received.push(event);
    });

    await withTriggerStopped(async () => {
      const { engine, settings } = Runtime();
      await InsertRecord(
        InitialRecord(monthly(payer, { metadata, trialEnd }), {
          id,
          provider: "",
          now: START,
          instanceId: engine.instanceId,
          settings,
        }),
      );
      await engine.process(id);
      isDown = false;
      clock.advanceTo(trialEnd);
      await engine.process(id);

      const renewed = await GetSubscription(id);
      assert.equal(renewed.currentPeriodStart, trialEnd);
      assert.ok(renewed.latestPayment, "the charge is recorded");
      assert.equal(chargesMade(id).length, 1);

      const canceled = await CancelSubscription(id, key(), "now");
      assert.equal(canceled.status, "canceled");
      await engine.drain();
    });
    SubscriptionEvents.unregister(handler);
    assert.deepEqual(
      received.map((event) => [event.type, event.subscription.metadata]),
      [
        ["subscription.created", metadata],
        ["subscription.payment_succeeded", metadata],
        ["subscription.canceled", metadata],
      ],
    );
  });
});

describe("[fallback] a charge in doubt", function () {
  this.timeout(SUITE_TIMEOUT);
  const clock = useManualClock(START);

  afterEach(() => {
    provider.setUnreachable(false);
    provider.setLosesResponses(false);
  });

  it("is not retried once the subscription has been cancelled", async () => {
    const created = await subscribe(await newPayer());

    await withTriggerStopped(async () => {
      clock.advanceTo(MONTH_LATER);
      const { engine } = Runtime();
      const due = defined(await LoadRecord(created.id));
      const decided = Decide(due, MONTH_LATER);
      provider.setUnreachable(true);
      const unreachable = await engine.perform(due, decided);
      provider.setUnreachable(false);

      await CancelSubscription(created.id, key(), "now");
      await engine.commit(due, decided, unreachable);
      clock.advance(Runtime().settings.errorBackoffMs + MINUTE_MS);
      await quiesce();

      assert.equal((await GetSubscription(created.id)).status, "canceled");
      assert.equal(
        chargesMade(created.id).length,
        1,
        "nothing is charged after the cancellation",
      );
    });
  });

  it("is retried with the method it was made with, even after the method changes", async () => {
    const payer = await newPayer();
    const created = await subscribe(payer);
    const original = payer.paymentMethod;

    provider.setLosesResponses(true);
    clock.advanceTo(MONTH_LATER);
    await quiesce();
    provider.setLosesResponses(false);
    assert.equal(
      (await GetSubscription(created.id)).currentPeriodEnd,
      MONTH_LATER,
    );

    const replacement = await saveMethod(payer.customer, TOKENS.succeeds);
    await UpdateSubscriptionPaymentMethod(created.id, replacement, key());
    clock.advance(Runtime().settings.errorBackoffMs + MINUTE_MS);
    const renewed = await settleOn(
      created.id,
      (s) => s.currentPeriodStart === MONTH_LATER,
      "in-doubt retry",
    );

    const charges = chargesMade(created.id);
    assert.equal(charges.length, 2, "the lost charge is found, not repeated");
    assert.equal(charges[1].request.paymentMethod, original);
    assert.equal(renewed.paymentMethod, replacement);

    clock.advanceTo(renewed.currentPeriodEnd);
    await settleOn(
      created.id,
      () => chargesMade(created.id).length === 3,
      "next renewal",
    );
    assert.equal(chargesMade(created.id)[2].request.paymentMethod, replacement);
  });
});

describe("[fallback] the payment a declined creation reports", function () {
  this.timeout(SUITE_TIMEOUT);
  useManualClock(START);

  afterEach(() => {
    provider.setUnreachable(false);
    provider.setLosesResponses(false);
  });

  async function withDecline(
    answer: (payment: Payment) => Payment,
    work: () => Promise<void>,
  ): Promise<void> {
    const original = Runtime();
    const schedule: ProviderSchedule = {
      ...original.schedule,
      charge: async (charge) => answer(await original.schedule.charge(charge)),
    };
    const engine = new Engine(original.settings, schedule);
    SetRuntime({ ...original, engine, schedule });
    try {
      await work();
    } finally {
      SetRuntime(original);
    }
  }

  it("is the declined payment, even when the provider stops answering after the decline", async () => {
    const payer = await newPayer(TOKENS.declinesOffSession);
    let declined: Payment | undefined;
    const thenGoDown = (payment: Payment) => {
      declined = payment;
      provider.setUnreachable(true);
      return payment;
    };

    await withDecline(thenGoDown, () =>
      assert.rejects(CreateSubscription(monthly(payer), key()), (error) => {
        assert.ok(isSubscriptionPaymentError(error), String(error));
        assert.equal(error.payment.status, "failed");
        assert.deepEqual(error.payment, declined);
        return true;
      }),
    );
  });

  it("is the payment's current state when a resumed creation replays an outdated decline", async () => {
    const request = monthly(await newPayer());
    const operation = key();
    provider.setLosesResponses(true);
    await assert.rejects(CreateSubscription(request, operation));
    provider.setLosesResponses(false);
    const outdated = (payment: Payment): Payment => ({
      ...payment,
      status: "failed",
    });

    await withDecline(outdated, () =>
      assert.rejects(CreateSubscription(request, operation), (error) => {
        assert.ok(isSubscriptionPaymentError(error), String(error));
        assert.equal(error.payment.status, "succeeded");
        return true;
      }),
    );
  });
});

describe("[fallback] a subscription that keeps failing to process", function () {
  this.timeout(SUITE_TIMEOUT);
  const clock = useManualClock(START);

  it("does not hold up the renewals queued behind it", async () => {
    const stuck = await subscribe(await newPayer());
    clock.advance(DAY_MS);
    const healthy = await subscribe(await newPayer());

    const { settings, schedule } = Runtime();
    const broken: ProviderSchedule = {
      register: (subscription, account) =>
        schedule.register(subscription, account),
      charge: (charge) => {
        if (charge.subscription.id === stuck.id) throw new TypeError("broken");
        return schedule.charge(charge);
      },
      release: (subscription, reference, account) =>
        schedule.release(subscription, reference, account),
    };

    await withTriggerStopped(async () => {
      const engine = new Engine({ ...settings, batchSize: 1 }, broken);
      clock.advanceTo(healthy.currentPeriodEnd);
      await settleOn(
        healthy.id,
        (s) => s.currentPeriodStart === healthy.currentPeriodEnd,
        "renewal queued behind the stuck one",
        undefined,
        engine,
      );
      assert.equal(
        (await GetSubscription(stuck.id)).currentPeriodStart,
        stuck.currentPeriodStart,
      );
    });
  });
});
