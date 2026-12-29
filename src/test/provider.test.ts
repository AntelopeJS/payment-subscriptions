import assert from "node:assert/strict";
import { mock } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { Logging } from "@antelopejs/interface-core/logging";
import { Events } from "@antelopejs/interface-core/modules";
import { Schema } from "@antelopejs/interface-database";
import { DeleteCustomer } from "@antelopejs/interface-payment";
import {
  CancelSubscription,
  CreateSubscription,
  GetSubscription,
  ListSubscriptions,
  isInvalidSubscriptionRequestError,
  isSubscriptionError,
  type SubscriptionEvent,
  SubscriptionEvents,
  SubscriptionNotFoundError,
  UpdateSubscriptionPaymentMethod,
} from "@antelopejs/interface-subscriptions";

import { Runtime } from "../runtime";
import { start, stop } from "../index";
import {
  DAY_MS,
  HOUR_MS,
  MINUTE_MS,
  type ManualClock,
  SUITE_TIMEOUT,
  TOKENS,
  chargesMade,
  eventTypes,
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

const START = Date.UTC(2027, 5, 1, 9);
const MONTH_LATER = Date.UTC(2027, 6, 1, 9);
const SECONDARY = "secondary";
const START_LAG_MS = 100;

async function readSettlementTwice(clock: ManualClock): Promise<void> {
  for (const _read of [1, 2]) {
    clock.advance(HOUR_MS);
    await quiesce();
  }
}

describe("[fallback] a charge that settles later", function () {
  this.timeout(SUITE_TIMEOUT);
  const clock = useManualClock(START);
  const received = recordEvents();

  async function settlingSubscription(token: string) {
    const payer = await newPayer();
    const created = await subscribe(payer);
    await UpdateSubscriptionPaymentMethod(
      created.id,
      await saveMethod(payer.customer, token),
      key(),
    );
    clock.advanceTo(MONTH_LATER);
    return settleOn(
      created.id,
      (s) => s.currentPeriodStart === MONTH_LATER,
      "renewal attempted",
    );
  }

  it("keeps the subscription active and reports nothing until the charge settles", async () => {
    const renewing = await settlingSubscription(TOKENS.settlesLater);
    assert.equal(renewing.status, "active");
    assert.equal(
      provider.paymentStatus(defined(renewing.latestPayment)),
      "pending",
    );
    assert.deepEqual(eventTypes(received, renewing.id), [
      "subscription.created",
      "subscription.payment_succeeded",
    ]);

    await readSettlementTwice(clock);
    await settleOn(
      renewing.id,
      () => eventTypes(received, renewing.id).length === 3,
      "settled",
    );
    assert.equal(
      eventTypes(received, renewing.id).at(-1),
      "subscription.payment_succeeded",
    );
    assert.equal(
      chargesMade(renewing.id).length,
      2,
      "reading a settling charge is not charging again",
    );
  });

  it("goes past_due when a settling charge fails", async () => {
    const renewing = await settlingSubscription(TOKENS.failsLater);

    await readSettlementTwice(clock);
    const failed = await settleOn(
      renewing.id,
      (s) => s.status === "past_due",
      "failed later",
    );
    assert.equal(failed.latestPayment, renewing.latestPayment);
    assert.equal(
      eventTypes(received, renewing.id).at(-1),
      "subscription.payment_failed",
    );
  });
});

describe("[fallback] a provider that cannot be reached", function () {
  this.timeout(SUITE_TIMEOUT);
  const clock = useManualClock(START);

  afterEach(() => provider.setUnreachable(false));

  it("changes nothing, retries later, and charges under the same key", async () => {
    const created = await subscribe(await newPayer());

    provider.setUnreachable(true);
    clock.advanceTo(MONTH_LATER);
    await quiesce();
    const untouched = await GetSubscription(created.id);
    assert.equal(untouched.status, "active", "an outage is not a decline");
    assert.equal(untouched.currentPeriodEnd, MONTH_LATER);
    const attempted = provider
      .chargesFor(created.id)
      .filter((entry) => entry.unreachable);
    assert.ok(attempted.length >= 1, "the renewal was attempted");

    provider.setUnreachable(false);
    clock.advance(5 * MINUTE_MS);
    const renewed = await settleOn(
      created.id,
      (s) => s.currentPeriodStart === MONTH_LATER,
      "after the outage",
    );
    assert.equal(renewed.status, "active");
    const charged = defined(chargesMade(created.id).at(-1));
    assert.equal(charged.idempotencyKey, attempted[0].idempotencyKey);
  });

  it("rejects the replay of a declined creation with a subscription error", async () => {
    const request = monthly(await newPayer(TOKENS.declinesOffSession));
    const operation = key();
    await assert.rejects(CreateSubscription(request, operation));

    provider.setUnreachable(true);
    await assert.rejects(
      CreateSubscription(request, operation),
      isSubscriptionError,
    );
  });
});

describe("[fallback] a method change for a customer that no longer exists", function () {
  this.timeout(SUITE_TIMEOUT);
  useManualClock(START);

  it("is an invalid request, not a provider failure", async () => {
    const payer = await newPayer();
    const created = await subscribe(payer);
    await DeleteCustomer(payer.customer, key());

    await assert.rejects(
      UpdateSubscriptionPaymentMethod(created.id, payer.paymentMethod, key()),
      isInvalidSubscriptionRequestError,
    );
  });
});

describe("[fallback] a database that cannot be read", function () {
  this.timeout(SUITE_TIMEOUT);
  useManualClock(START);

  it("reports the failure instead of a missing subscription", async () => {
    const created = await subscribe(await newPayer());

    await withTriggerStopped(async () => {
      const outage = mock.method(Schema.prototype, "instance", () => {
        throw new Error("the database is down");
      });
      try {
        await assert.rejects(GetSubscription(created.id), {
          message: "the database is down",
        });
      } finally {
        outage.mock.restore();
      }
    });
  });

  it("does not fail a cancellation that was already written", async () => {
    const created = await subscribe(await newPayer());

    await withTriggerStopped(async () => {
      const outage = mock.method(Schema.prototype, "instance");
      Runtime().engine.onWrite(() =>
        outage.mock.mockImplementation(() => {
          throw new Error("the database is down");
        }),
      );
      try {
        const canceled = await CancelSubscription(created.id, key(), "now");
        assert.equal(canceled.status, "canceled");
      } finally {
        outage.mock.restore();
        await quiesce();
      }
    });

    assert.equal((await GetSubscription(created.id)).status, "canceled");
  });
});

describe("[fallback] several payment accounts", function () {
  this.timeout(SUITE_TIMEOUT);
  const clock = useManualClock(START);

  it("charges every period to the account the subscription was created on", async () => {
    const payer = await newPayer(TOKENS.succeeds, SECONDARY);
    const created = await subscribe(payer, {}, SECONDARY);

    clock.advanceTo(MONTH_LATER);
    await settleOn(
      created.id,
      () => chargesMade(created.id).length === 2,
      "renewal",
      SECONDARY,
    );

    assert.deepEqual(
      chargesMade(created.id).map((charge) => charge.provider),
      [SECONDARY, SECONDARY],
    );
  });

  it("finds a subscription only under the account it belongs to", async () => {
    const payer = await newPayer(TOKENS.succeeds, SECONDARY);
    const created = await subscribe(payer, {}, SECONDARY);

    assert.equal((await GetSubscription(created.id, SECONDARY)).id, created.id);
    await assert.rejects(
      GetSubscription(created.id),
      SubscriptionNotFoundError,
    );
    assert.deepEqual(await ListSubscriptions(payer.customer), []);
    assert.equal(
      (await ListSubscriptions(payer.customer, SECONDARY)).length,
      1,
    );
  });
});

describe("[fallback] delivering events", function () {
  this.timeout(SUITE_TIMEOUT);
  const clock = useManualClock(START);
  recordEvents();

  it("delivers an event again errorBackoffMs after a handler throws, and stops once it is handled", async () => {
    const seen: SubscriptionEvent[] = [];
    let shouldFail = true;
    SubscriptionEvents.register("flaky", (event) => {
      seen.push(event);
      if (shouldFail && event.type === "subscription.created") {
        shouldFail = false;
        throw new Error("handler failed once");
      }
    });
    try {
      const created = await subscribe(await newPayer());
      await settleOn(
        created.id,
        () =>
          seen.filter((event) => event.subscription.id === created.id).length >=
          1,
        "first delivery",
      );
      await quiesce();
      clock.advance(Runtime().settings.errorBackoffMs - 1);
      await quiesce();
      assert.equal(
        seen.filter((event) => event.subscription.id === created.id).length,
        1,
        "a rejected event waits out errorBackoffMs before its redelivery",
      );
      clock.advance(1);
      await settleOn(
        created.id,
        () =>
          seen.filter(
            (event) =>
              event.type === "subscription.created" &&
              event.subscription.id === created.id,
          ).length === 2,
        "redelivery",
      );
      const deliveries = seen.filter(
        (event) =>
          event.subscription.id === created.id &&
          event.type === "subscription.created",
      );
      assert.equal(
        deliveries[0].id,
        deliveries[1].id,
        "a redelivery carries the same event id",
      );

      clock.advance(10 * MINUTE_MS);
      await quiesce();
      const after = seen.filter(
        (event) =>
          event.subscription.id === created.id &&
          event.type === "subscription.created",
      );
      assert.equal(after.length, 2, "a handled event is not delivered again");
    } finally {
      SubscriptionEvents.unregister("flaky");
    }
  });

  it("delivers an event raised during a delivery without waiting out the error backoff", async () => {
    const seen: SubscriptionEvent[] = [];
    let reachHandler = (): void => undefined;
    let releaseHandler = (): void => undefined;
    const handlerReached = new Promise<void>((resolve) => {
      reachHandler = resolve;
    });
    const handlerReleased = new Promise<void>((resolve) => {
      releaseHandler = resolve;
    });
    SubscriptionEvents.register("slow", async (event) => {
      seen.push(event);
      if (event.type !== "subscription.created") return;
      reachHandler();
      await handlerReleased;
    });
    try {
      const created = await CreateSubscription(
        monthly(await newPayer(), { trialEnd: START + 14 * DAY_MS }),
        key(),
      );
      await handlerReached;
      await CancelSubscription(created.id, key(), "now");
      releaseHandler();
      await settleOn(
        created.id,
        () => eventTypes(seen, created.id).includes("subscription.canceled"),
        "cancellation delivered while the clock stands still",
      );
      assert.deepEqual(eventTypes(seen, created.id), [
        "subscription.created",
        "subscription.canceled",
      ]);
    } finally {
      releaseHandler();
      SubscriptionEvents.unregister("slow");
    }
  });
});

describe("[fallback] a handler that keeps failing", function () {
  this.timeout(SUITE_TIMEOUT);
  const clock = useManualClock(START);

  it("logs a handler that keeps failing once, not at every retry", async () => {
    const { errorBackoffMs } = Runtime().settings;
    let attempts = 0;
    SubscriptionEvents.register("broken", () => {
      attempts += 1;
      throw new Error("handler always fails");
    });
    const logged = mock.method(Logging, "Error", () => undefined);
    try {
      const created = await subscribe(await newPayer());
      await quiesce();
      clock.advance(errorBackoffMs);
      await quiesce();
      assert.equal(attempts, 2);
      assert.equal(logged.mock.callCount(), 1);
      assert.match(
        String(logged.mock.calls[0].arguments[0]),
        new RegExp(`subscription\\.created.*${created.id}`),
      );
    } finally {
      logged.mock.restore();
      SubscriptionEvents.unregister("broken");
    }
  });

  it("retries a handler that keeps failing ever more slowly, within an hour", async () => {
    const { errorBackoffMs } = Runtime().settings;
    let attempts = 0;
    SubscriptionEvents.register("broken", () => {
      attempts += 1;
      throw new Error("handler always fails");
    });
    const logged = mock.method(Logging, "Error", () => undefined);
    try {
      await subscribe(await newPayer());
      await quiesce();
      for (let waited = 0; waited < DAY_MS; waited += errorBackoffMs) {
        clock.advance(errorBackoffMs);
        await quiesce();
      }
      assert.ok(attempts <= 30, `${attempts} attempts in one day`);
      const before = attempts;
      clock.advance(HOUR_MS);
      await quiesce();
      assert.ok(attempts > before, "retried within an hour");
    } finally {
      logged.mock.restore();
      SubscriptionEvents.unregister("broken");
    }
  });

  it("renews on time while a handler keeps failing", async () => {
    const { errorBackoffMs } = Runtime().settings;
    SubscriptionEvents.register("broken", () => {
      throw new Error("handler always fails");
    });
    const logged = mock.method(Logging, "Error", () => undefined);
    try {
      const created = await subscribe(await newPayer(), {
        trialEnd: START + DAY_MS,
      });
      for (const at of [DAY_MS / 2, DAY_MS - MINUTE_MS]) {
        clock.advanceTo(START + at);
        await quiesce();
      }
      clock.advanceTo(START + DAY_MS - MINUTE_MS + errorBackoffMs);
      await quiesce();
      const renewed = await GetSubscription(created.id);
      assert.equal(renewed.currentPeriodStart, START + DAY_MS);
    } finally {
      logged.mock.restore();
      SubscriptionEvents.unregister("broken");
    }
  });
});

describe("[fallback] handing events to their handlers", function () {
  this.timeout(SUITE_TIMEOUT);
  const clock = useManualClock(START);

  it("keeps an undelivered event for a handler registered while the project starts", async () => {
    const seen: string[] = [];
    await stop();
    SubscriptionEvents.register("rejects", () => {
      throw new Error("handler failed");
    });
    const created = await subscribe(await newPayer(), {
      trialEnd: START + DAY_MS,
    });
    SubscriptionEvents.unregister("rejects");
    clock.advance(Runtime().settings.errorBackoffMs);

    await start();
    await delay(START_LAG_MS);
    await Runtime().engine.drain();
    const delivered = new Promise<void>((resolve) => {
      SubscriptionEvents.register("late", (event) => {
        if (event.subscription.id !== created.id) return;
        seen.push(event.type);
        resolve();
      });
    });
    try {
      Events.ModulesStarted.emit();
      await delivered;
      await Runtime().engine.drain();
      assert.deepEqual(seen, ["subscription.created"]);
    } finally {
      SubscriptionEvents.unregister("late");
    }
  });

  it("hands each handler its own copy of the event", async () => {
    const seen: string[] = [];
    SubscriptionEvents.register("mutates", (event) => {
      event.subscription.reference = "overwritten";
    });
    SubscriptionEvents.register("reads", (event) => {
      seen.push(event.subscription.reference);
    });
    try {
      const created = await subscribe(await newPayer(), {
        trialEnd: START + DAY_MS,
      });
      assert.deepEqual(seen, [created.reference]);
    } finally {
      SubscriptionEvents.unregister("mutates");
      SubscriptionEvents.unregister("reads");
    }
  });
});
