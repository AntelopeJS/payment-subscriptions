import assert from "node:assert/strict";
import {
  CancelSubscription,
  GetSubscription,
  type Subscription,
  UpdateSubscriptionPaymentMethod,
} from "@antelopejs/interface-subscriptions";

import { Engine } from "../engine";
import { Runtime } from "../runtime";
import { Decide } from "../transitions";
import { LoadRecord, MutateRecord } from "../records";
import {
  MINUTE_MS,
  SUITE_TIMEOUT,
  TOKENS,
  chargesMade,
  eventTypes,
  key,
  newPayer,
  provider,
  recordEvents,
  saveMethod,
  subscribe,
  useManualClock,
  withTriggerStopped,
  defined,
} from "./support";

const START = Date.UTC(2027, 8, 1, 6);
const MONTH_LATER = Date.UTC(2027, 9, 1, 6);
const RACING_SUBSCRIPTIONS = 25;
const HELD_START = Date.UTC(2022, 0, 1, 6);
const TIED_START = Date.UTC(2020, 0, 1, 6);
const TIED_SUBSCRIPTIONS = 5;
const TIED_BATCH = 2;

function secondInstance(): Engine {
  const { settings, schedule } = Runtime();
  return new Engine(settings, schedule);
}

function attemptsFor(id: string, period: number): number {
  return provider
    .chargesFor(id)
    .filter((entry) => entry.idempotencyKey.endsWith(`:${period}:0`)).length;
}

describe("[fallback] several instances", function () {
  this.timeout(SUITE_TIMEOUT);
  const clock = useManualClock(START);

  it("charges a renewal once when two instances race on it", async () => {
    const created: Subscription[] = [];
    for (let index = 0; index < RACING_SUBSCRIPTIONS; index += 1) {
      created.push(await subscribe(await newPayer()));
    }
    const first = Runtime().engine;
    const second = secondInstance();
    const lostBefore = first.stats.claimsLost;

    clock.advanceTo(MONTH_LATER);
    await Promise.all(
      created.flatMap(({ id }) => [first.process(id), second.process(id)]),
    );

    for (const { id } of created) {
      assert.equal(
        (await GetSubscription(id)).currentPeriodStart,
        MONTH_LATER,
        `${id} renewed`,
      );
      assert.equal(
        chargesMade(id).length,
        2,
        `${id} charged once for the renewal`,
      );
      assert.equal(
        attemptsFor(id, 1),
        1,
        `${id}: the losing instance never reached the provider`,
      );
    }
    const lost = first.stats.claimsLost - lostBefore + second.stats.claimsLost;
    assert.ok(
      lost > 0,
      "the instances must actually have contended for the same renewals",
    );
  });

  it("replays the original charge when an instance takes over an expired claim", async () => {
    const created = await subscribe(await newPayer());

    await withTriggerStopped(async () => {
      clock.advanceTo(MONTH_LATER);
      const due = defined(await LoadRecord(created.id));
      const crashed = defined(
        await MutateRecord(due, {
          leaseOwner: "an-instance-that-dies-mid-charge",
          leaseUntil: MONTH_LATER + Runtime().settings.leaseMs,
        }),
      );
      const crashedCharge = await Runtime().engine.perform(
        crashed,
        Decide(crashed, MONTH_LATER),
      );

      const survivor = secondInstance();
      await survivor.process(created.id);
      assert.equal(
        (await GetSubscription(created.id)).currentPeriodStart,
        START,
        "nobody may take a claim over before it expires",
      );

      clock.advance(Runtime().settings.leaseMs + MINUTE_MS);
      await survivor.process(created.id);
      const renewed = await GetSubscription(created.id);

      assert.equal(renewed.currentPeriodStart, MONTH_LATER);
      assert.equal(
        renewed.latestPayment,
        crashedCharge.payment,
        "the takeover found the original charge",
      );
      assert.equal(
        attemptsFor(created.id, 1),
        2,
        "both instances asked the provider",
      );
      assert.equal(
        chargesMade(created.id).length,
        2,
        "but the payer was charged once for the renewal",
      );
    });
  });
});

describe("[fallback] instances that fall behind", function () {
  this.timeout(SUITE_TIMEOUT);
  const clock = useManualClock(START);
  const received = recordEvents();

  it("reports a cancellation that lands while another instance reads a settling charge", async () => {
    const created = await subscribe(await newPayer(TOKENS.settlesLater));

    await withTriggerStopped(async () => {
      clock.advance(Runtime().settings.settlementPollMs);
      provider.delayNextRead(async () => {
        await CancelSubscription(created.id, key(), "now");
        await Runtime().engine.drain();
      });
      await secondInstance().process(created.id);

      assert.equal(
        provider.paymentStatus(defined(created.latestPayment)),
        "pending",
      );
      assert.deepEqual(eventTypes(received, created.id), [
        "subscription.created",
        "subscription.canceled",
      ]);
    });
  });

  it("ignores an outcome that arrives after another instance has moved the renewal on", async () => {
    const created = await subscribe(await newPayer());

    await withTriggerStopped(async () => {
      clock.advanceTo(MONTH_LATER);
      const slow = secondInstance();
      const due = defined(await LoadRecord(created.id));
      const decided = Decide(due, MONTH_LATER);
      provider.setUnreachable(true);
      const unreachable = await slow.perform(due, decided);
      provider.setUnreachable(false);

      await Runtime().engine.process(created.id);
      await slow.commit(due, decided, unreachable);
      clock.advance(Runtime().settings.errorBackoffMs + MINUTE_MS);
      await Runtime().engine.sweep();

      const after = await GetSubscription(created.id);
      assert.equal(
        after.currentPeriodStart,
        MONTH_LATER,
        "renewed once, not twice",
      );
      assert.equal(
        chargesMade(created.id).length,
        2,
        "the next period is not charged early",
      );
    });
  });

  it("renews from the database alone, with no trigger and nothing in memory", async () => {
    const created = await subscribe(await newPayer());

    await withTriggerStopped(async () => {
      clock.advanceTo(MONTH_LATER);
      const fresh = secondInstance();
      await fresh.sweep();

      const renewed = await GetSubscription(created.id);
      assert.equal(renewed.currentPeriodStart, MONTH_LATER);
      assert.equal(renewed.status, "active");
      assert.equal(chargesMade(created.id).length, 2);
    });
  });
});

describe("[fallback] subscriptions changed while a sweep charges an earlier one", function () {
  this.timeout(SUITE_TIMEOUT);
  const clock = useManualClock(HELD_START);

  it("skips the cancelled one and charges the other on its new method, in the same sweep", async () => {
    const charged = await subscribe(await newPayer());
    clock.advance(MINUTE_MS);
    const cancelled = await subscribe(await newPayer());
    clock.advance(MINUTE_MS);
    const payer = await newPayer();
    const changed = await subscribe(payer);
    const newMethod = await saveMethod(
      payer.customer,
      provider.TOKENS.succeeds,
    );

    await withTriggerStopped(async () => {
      const { settings, schedule } = Runtime();
      const engine = new Engine(settings, {
        ...schedule,
        charge: async (charge) => {
          if (charge.subscription.id === charged.id) {
            await CancelSubscription(cancelled.id, key(), "now");
            await UpdateSubscriptionPaymentMethod(changed.id, newMethod, key());
          }
          return schedule.charge(charge);
        },
      });
      clock.advanceTo(changed.currentPeriodEnd);
      await engine.sweep();

      assert.equal(chargesMade(charged.id).length, 2);
      assert.equal((await GetSubscription(cancelled.id)).status, "canceled");
      assert.equal(
        chargesMade(cancelled.id).length,
        1,
        "the cancelled subscription is not charged for a renewal",
      );
      assert.deepEqual(
        chargesMade(changed.id).map(({ request }) => request.paymentMethod),
        [payer.paymentMethod, newMethod],
        "the changed subscription renews once, on its new method",
      );
      assert.equal(
        (await GetSubscription(changed.id)).currentPeriodStart,
        changed.currentPeriodEnd,
      );
      await CancelSubscription(charged.id, key(), "now");
      await CancelSubscription(changed.id, key(), "now");
    });
  });
});

describe("[fallback] a batch smaller than a group due at once", function () {
  this.timeout(SUITE_TIMEOUT);
  const clock = useManualClock(TIED_START);

  it("reaches every subscription of the group exactly once", async () => {
    const created: Subscription[] = [];
    for (let index = 0; index < TIED_SUBSCRIPTIONS; index += 1) {
      created.push(await subscribe(await newPayer()));
    }
    const renewal = defined(created[0]).currentPeriodEnd;
    for (const { id } of created) {
      assert.equal(defined(await LoadRecord(id)).dueAt, renewal);
    }

    await withTriggerStopped(async () => {
      const { settings, schedule } = Runtime();
      const engine = new Engine(
        { ...settings, batchSize: TIED_BATCH },
        schedule,
      );
      clock.advanceTo(renewal);
      for (let done = 0; done < TIED_SUBSCRIPTIONS; done += TIED_BATCH) {
        await engine.sweep();
        assert.equal(
          engine.stats.claimed,
          Math.min(done + TIED_BATCH, TIED_SUBSCRIPTIONS),
        );
      }
      await engine.sweep();

      assert.equal(engine.stats.claimed, TIED_SUBSCRIPTIONS);
      for (const { id } of created) {
        assert.equal(
          (await GetSubscription(id)).currentPeriodStart,
          renewal,
          `${id} renewed`,
        );
        assert.equal(chargesMade(id).length, 2, `${id} charged once`);
        await CancelSubscription(id, key(), "now");
      }
    });
  });
});
