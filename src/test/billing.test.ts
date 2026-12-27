import assert from "node:assert/strict";
import { PaymentError } from "@antelopejs/interface-payment";
import {
  CreateSubscription,
  ListSubscriptions,
  type SubscriptionRequest,
  isInvalidSubscriptionRequestError,
} from "@antelopejs/interface-subscriptions";

import { Engine } from "../engine";
import { LoadRecord } from "../records";
import { Runtime, SetRuntime } from "../runtime";
import type { ProviderSchedule } from "../schedule";
import {
  SUITE_TIMEOUT,
  chargesMade,
  defined,
  key,
  monthly,
  newPayer,
  provider,
  useManualClock,
  withTriggerStopped,
} from "./support";

const START = Date.UTC(2031, 0, 1);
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
