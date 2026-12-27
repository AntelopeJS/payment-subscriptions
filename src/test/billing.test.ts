import assert from "node:assert/strict";
import { PaymentError } from "@antelopejs/interface-payment";
import {
  CancelSubscription,
  CreateSubscription,
  GetSubscription,
  ListSubscriptions,
  type SubscriptionRequest,
  UpdateSubscriptionPaymentMethod,
  isInvalidSubscriptionRequestError,
} from "@antelopejs/interface-subscriptions";

import { Engine } from "../engine";
import { LoadRecord } from "../records";
import { Decide } from "../transitions";
import { Runtime, SetRuntime } from "../runtime";
import type { ProviderSchedule } from "../schedule";
import {
  DAY_MS,
  SUITE_TIMEOUT,
  TOKENS,
  chargesMade,
  defined,
  key,
  monthly,
  newPayer,
  provider,
  saveMethod,
  subscribe,
  useManualClock,
  withTriggerStopped,
} from "./support";

const START = Date.UTC(2031, 0, 1);
const WEEK_LATER = START + 7 * DAY_MS;
const MONTH_LATER = Date.UTC(2031, 1, 1);

type FirstCharge = "times out" | "is declined";

function signal() {
  let resolve = (): void => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/**
 * Runs a creation whose provider call answers only once `whileCharging` ends,
 * long after its lease, and returns what that creation resolved to.
 */
async function createSlowly(
  request: SubscriptionRequest,
  operation: string,
  ending: FirstCharge,
  whileCharging: () => Promise<void>,
): Promise<PromiseSettledResult<{ id: string }>> {
  const original = Runtime();
  const charging = signal();
  const answered = signal();
  const slow: ProviderSchedule = {
    ...original.schedule,
    charge: async (charge) => {
      const payment = await original.schedule.charge(charge);
      charging.resolve();
      await answered.promise;
      if (ending === "times out") throw new PaymentError("timed out");
      return { ...payment, status: "failed" };
    },
  };
  const engine = new Engine(original.settings, slow);
  SetRuntime({ ...original, engine, schedule: slow });
  const first = Promise.allSettled([CreateSubscription(request, operation)]);
  await charging.promise;
  SetRuntime(original);
  await whileCharging();
  answered.resolve();
  const [settled] = await first;
  return settled;
}

describe("[fallback] a creation that another instance finished first", function () {
  this.timeout(SUITE_TIMEOUT);
  const clock = useManualClock(START);

  for (const ending of ["times out", "is declined"] as const) {
    it(`keeps the paid subscription when the slow first charge ${ending}`, async () => {
      const payer = await newPayer();
      const request = monthly(payer);
      const operation = key();
      const { settings } = Runtime();
      await withTriggerStopped(async () => {
        const slow = await createSlowly(
          request,
          operation,
          ending,
          async () => {
            clock.advance(settings.leaseMs + 1);
            await CreateSubscription(request, operation);
            clock.advance(settings.guaranteedReplayMs);
          },
        );

        const [kept] = await ListSubscriptions(payer.customer);
        assert.ok(kept, "the paid subscription is still listed");
        assert.equal(kept.vendorData?.reconciliationRequired, false);
        assert.equal(defined(await LoadRecord(kept.id)).dueAt, MONTH_LATER);
        assert.equal(slow.status, "fulfilled");
        assert.equal(chargesMade(kept.id).length, 1);
      });
    });
  }
});

describe("[fallback] a period too long to have an end date", function () {
  this.timeout(SUITE_TIMEOUT);
  useManualClock(START);

  it("is refused before the payer is charged", async () => {
    const request = monthly(await newPayer(), {
      interval: "year",
      intervalCount: 300_000,
    });

    await assert.rejects(
      CreateSubscription(request, key()),
      isInvalidSubscriptionRequestError,
    );
    const charged = provider
      .ledger()
      .filter((entry) => entry.request.reference === request.reference);
    assert.equal(charged.length, 0);
  });
});

describe("[fallback] a past_due subscription set to end at period end", function () {
  this.timeout(SUITE_TIMEOUT);
  const clock = useManualClock(START);
  const renewals = [WEEK_LATER, WEEK_LATER + DAY_MS, WEEK_LATER + 4 * DAY_MS];

  for (const cancelAt of [1, 3]) {
    it(`ends on time when cancelled after failed charge ${cancelAt}`, async () => {
      const payer = await newPayer();
      const created = await subscribe(payer, { interval: "week" });
      await UpdateSubscriptionPaymentMethod(
        created.id,
        await saveMethod(payer.customer, TOKENS.declinesOffSession),
        key(),
      );
      await withTriggerStopped(async () => {
        const { engine } = Runtime();
        for (const [index, at] of renewals.entries()) {
          clock.advanceTo(at);
          await engine.process(created.id);
          if (index + 1 === cancelAt)
            await CancelSubscription(created.id, key(), "period_end");
        }
        const periodEnd = WEEK_LATER + 7 * DAY_MS;
        clock.advanceTo(periodEnd);
        await engine.process(created.id);

        const ended = await GetSubscription(created.id);
        assert.equal(ended.status, "canceled");
        assert.equal(ended.endedAt, periodEnd);
        assert.equal(ended.endReason, "requested");
        assert.equal(chargesMade(created.id).length, 1 + renewals.length);
      });
    });
  }
});

describe("[fallback] what a charge carries and leaves behind", function () {
  this.timeout(SUITE_TIMEOUT);
  const clock = useManualClock(START);

  it("shows the payer the description of the subscription", async () => {
    const created = await subscribe(await newPayer(), {
      description: "Pro plan",
    });
    assert.equal(chargesMade(created.id)[0].request.description, "Pro plan");
  });

  it("counts a refusal from another copy of the payment interface as a decline", async () => {
    const created = await subscribe(await newPayer());
    await withTriggerStopped(async () => {
      const { settings, schedule } = Runtime();
      const refusal = new PaymentError("No such payment method: pm_gone");
      refusal.name = "CustomerNotFoundError";
      const engine = new Engine(settings, {
        ...schedule,
        charge: () => Promise.reject(refusal),
      });
      clock.advanceTo(MONTH_LATER);
      await engine.process(created.id);
      assert.equal((await GetSubscription(created.id)).status, "past_due");
    });
  });

  it("does not hold a cancelled subscription whose charge is known to be settling", async () => {
    const payer = await newPayer();
    const created = await subscribe(payer);
    await UpdateSubscriptionPaymentMethod(
      created.id,
      await saveMethod(payer.customer, TOKENS.settlesLater),
      key(),
    );
    await withTriggerStopped(async () => {
      const { engine } = Runtime();
      clock.advanceTo(MONTH_LATER);
      const due = defined(await LoadRecord(created.id));
      const decided = Decide(due, MONTH_LATER);
      const outcome = await engine.perform(due, decided);
      assert.equal(outcome.kind, "pending");
      await CancelSubscription(created.id, key(), "now");
      await engine.commit(due, decided, outcome);

      const canceled = await GetSubscription(created.id);
      assert.equal(canceled.vendorData?.reconciliationRequired, false);
    });
  });
});
