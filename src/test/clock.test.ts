import assert from "node:assert/strict";
import { mock } from "node:test";
import { GetClient } from "@antelopejs/interface-redis";
import { Events } from "@antelopejs/interface-core/modules";
import { runTasks } from "@antelopejs/interface-redis-scheduler";
import { setTimeout as delay } from "node:timers/promises";
import {
  GetSubscription,
  type Subscription,
  SubscriptionEvents,
} from "@antelopejs/interface-subscriptions";

import { Engine } from "../engine";
import { Runtime } from "../runtime";
import { ActiveClock, start, stop } from "../index";
import { LoadRecord } from "../records";
import { ChooseTrigger } from "../triggers";
import {
  CLOCK_UNDER_TEST,
  DAY_MS,
  MINUTE_MS,
  SUITE_TIMEOUT,
  chargesMade,
  defined,
  newPayer,
  subscribe,
  useManualClock,
  withTriggerStopped,
} from "./support";

const TRIAL_MS = 1500;
const SHORT_LEASE_MS = 1500;
const WAIT_MS = 8_000;
const POLL_MS = 50;
const STOP_LEAD_MS = 200;
const REDIS_TASKS = "SchedulerUtil.Tasks";
const SCHEDULER_CHANNEL = "SchedulerUtil";
const DUE_TOGETHER = 3;
const CHARGE_MS = 200;
const HANDED_BACK_WITHIN_MS = 5_000;
const TASK_PREFIX = "payment-subscriptions:";
const SCHEDULING_SLACK_MS = 50;
const SWEPT_SUBSCRIPTIONS = 5;
const START = Date.UTC(2027, 8, 1, 6);
const MONTH_LATER = Date.UTC(2027, 9, 1, 6);
const TWO_MONTHS_LATER = Date.UTC(2027, 10, 1, 6);

async function waitFor<T>(
  read: () => Promise<T>,
  isDone: (value: T) => boolean,
): Promise<T> {
  const deadline = Date.now() + WAIT_MS;
  let value = await read();
  while (!isDone(value) && Date.now() < deadline) {
    await delay(POLL_MS);
    value = await read();
  }
  return value;
}

async function taskScore(id: string): Promise<number | undefined> {
  const score = await (
    await GetClient()
  ).zscore(REDIS_TASKS, `${TASK_PREFIX}${id}`);
  return score === null ? undefined : Number(score);
}

function holdCharges(ids: string[], ms: number): Promise<void> {
  const { engine } = Runtime();
  const perform = engine.perform.bind(engine);
  return new Promise((resolve) => {
    mock.method(
      engine,
      "perform",
      async (...args: Parameters<typeof perform>) => {
        const outcome = await perform(...args);
        if (!ids.includes(args[0]._id)) return outcome;
        resolve();
        await delay(ms);
        return outcome;
      },
    );
  });
}

function isRenewed(subscription: Subscription): boolean {
  return (
    subscription.status === "active" && subscription.latestPayment !== undefined
  );
}

describe("[fallback] the renewal clock without Redis", function () {
  this.timeout(WAIT_MS * 2);

  before(function () {
    if (CLOCK_UNDER_TEST !== "polling") this.skip();
  });

  it("polls the database, because nothing implements Redis", () => {
    assert.equal(ActiveClock(), "polling");
  });

  it("renews on its own when a trial ends, with nobody calling", async () => {
    const created = await subscribe(await newPayer(), {
      trialEnd: Date.now() + TRIAL_MS,
    });

    const renewed = await waitFor(() => GetSubscription(created.id), isRenewed);

    assert.ok(
      isRenewed(renewed),
      `still ${renewed.status} after the trial ended`,
    );
    assert.equal(chargesMade(created.id).length, 1);
  });

  it("does not sweep without pause when the interval is longer than a timer can hold", async () => {
    const { settings, schedule } = Runtime();
    const engine = new Engine(settings, schedule);
    const sweep = mock.method(engine, "sweep", () => Promise.resolve());
    const trigger = await ChooseTrigger(engine, {
      ...settings,
      pollIntervalMs: 30 * DAY_MS,
    });

    trigger.start();
    await delay(POLL_MS);
    await trigger.stop();

    assert.equal(sweep.mock.callCount(), 1);
  });
});

describe("[fallback] the renewal clock with Redis wired, as published", function () {
  before(function () {
    if (CLOCK_UNDER_TEST !== "redis") this.skip();
  });

  it("uses the published scheduler through normal interface routing", () => {
    assert.equal(ActiveClock(), "redis");
  });
});

describe("[fallback] the Redis trigger through public routing", function () {
  this.timeout(WAIT_MS * 3);

  before(function () {
    if (CLOCK_UNDER_TEST !== "redis") this.skip();
  });

  it("schedules a Redis task for the trial end, and Redis fires the renewal", async () => {
    const trialEnd = Date.now() + TRIAL_MS;
    const created = await subscribe(await newPayer(), { trialEnd });

    const score = await waitFor(
      () => taskScore(created.id),
      (value) => value !== undefined && value >= trialEnd - SCHEDULING_SLACK_MS,
    );
    assert.ok(score !== undefined, "a task must be waiting in Redis");
    assert.ok(
      Math.abs(score - trialEnd) <= SCHEDULING_SLACK_MS,
      `task due at ${score}, trial ends at ${trialEnd}`,
    );

    const renewed = await waitFor(() => GetSubscription(created.id), isRenewed);
    assert.ok(
      isRenewed(renewed),
      `still ${renewed.status}: Redis did not fire`,
    );
    assert.equal(chargesMade(created.id).length, 1);
  });

  async function trialWithoutTask(): Promise<string> {
    const trialEnd = Date.now() + TRIAL_MS;
    const { id } = await subscribe(await newPayer(), { trialEnd });
    await waitFor(
      () => taskScore(id),
      (value) => value !== undefined && value >= trialEnd - SCHEDULING_SLACK_MS,
    );
    await (await GetClient()).zrem(REDIS_TASKS, `${TASK_PREFIX}${id}`);
    return id;
  }

  it("still renews from the database when Redis has lost the task", async () => {
    const id = await trialWithoutTask();

    await delay(TRIAL_MS + 500);
    assert.equal(
      (await GetSubscription(id)).status,
      "trialing",
      "nothing fired without the task",
    );

    await Runtime().engine.sweep();
    assert.ok(
      isRenewed(await GetSubscription(id)),
      "the database sweep renews it",
    );
  });

  it("delivers an event again at the end of the lease when its first delivery hangs", async () => {
    const { settings } = Runtime();
    const { leaseMs } = settings;
    const payer = await newPayer();
    let deliveries = 0;
    let releaseHandler = (): void => undefined;
    const handlerReleased = new Promise<void>((resolve) => {
      releaseHandler = resolve;
    });
    SubscriptionEvents.register("hangs", async (event) => {
      if (event.subscription.customer !== payer.customer) return;
      if (event.type !== "subscription.created") return;
      deliveries += 1;
      if (deliveries === 1) await handlerReleased;
    });
    settings.leaseMs = SHORT_LEASE_MS;
    const creation = subscribe(payer);
    try {
      await waitFor(
        () => Promise.resolve(deliveries),
        (count) => count > 1,
      );
      assert.equal(deliveries, 2, "Redis must fire once the lease has ended");
    } finally {
      settings.leaseMs = leaseMs;
      releaseHandler();
      await creation;
      SubscriptionEvents.unregister("hangs");
    }
  });

  it("keeps a task at the end of the lease while the charge of a renewal hangs", async () => {
    const id = await trialWithoutTask();
    await delay(TRIAL_MS);
    const { engine, schedule, settings } = Runtime();
    let answer = (): void => undefined;
    const answered = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const charging = new Engine(settings, {
      ...schedule,
      charge: (charge) => answered.then(() => schedule.charge(charge)),
    });
    charging.onWrite((record) => engine.notify(record));
    const renewal = charging.process(id);
    try {
      const score = await waitFor(
        () => taskScore(id),
        (value) => value !== undefined,
      );
      const { leaseUntil } = defined(await LoadRecord(id));
      assert.ok(
        Math.abs(defined(score) - leaseUntil) <= SCHEDULING_SLACK_MS,
        `task due at ${score}, lease ends at ${leaseUntil}`,
      );
    } finally {
      answer();
      await renewal;
    }
  });
});

describe("[fallback] a module stopped in the middle of a sweep", function () {
  this.timeout(SUITE_TIMEOUT);
  const clock = useManualClock(START);

  it("records the charge in progress and leaves the other renewals to the next start", async () => {
    const ids: string[] = [];

    await withTriggerStopped(async () => {
      while (ids.length < SWEPT_SUBSCRIPTIONS) {
        const created = await subscribe(await newPayer(), {
          trialEnd: START + DAY_MS,
        });
        ids.push(created.id);
      }
      clock.advance(DAY_MS);

      const { engine } = Runtime();
      const perform = engine.perform.bind(engine);
      const stopped = new Promise<void>((resolve) => {
        mock.method(
          engine,
          "perform",
          async (...args: Parameters<typeof perform>) => {
            const outcome = await perform(...args);
            if (ids.includes(args[0]._id)) {
              mock.restoreAll();
              resolve(stop());
            }
            return outcome;
          },
        );
      });
      await start();
      Events.ModulesStarted.emit();
      await stopped;

      const charged = ids.filter((id) => chargesMade(id).length > 0);
      assert.equal(charged.length, 1, "no charge starts after the stop");
      const subscriptions = await Promise.all(
        ids.map((id) => GetSubscription(id)),
      );
      assert.deepEqual(
        subscriptions.filter(isRenewed).map(({ id }) => id),
        charged,
        "the charge in progress is recorded before the stop returns",
      );
    });

    for (const id of ids) {
      const renewed = await waitFor(() => GetSubscription(id), isRenewed);
      assert.ok(isRenewed(renewed), `still ${renewed.status} after the start`);
    }
    assert.deepEqual(
      ids.map((id) => chargesMade(id).length),
      ids.map(() => 1),
      "every renewal is charged exactly once",
    );
  });
});

describe("[fallback] the Redis trigger while the module is stopped", function () {
  this.timeout(SUITE_TIMEOUT);
  const clock = useManualClock(START);

  before(function () {
    if (CLOCK_UNDER_TEST !== "redis") this.skip();
  });

  for (const [when, dueDuringCharge] of [
    ["when it stops during the first", 0],
    ["with those that fell due during the first", 2],
  ] as const) {
    it(`hands back the due tasks it has not run, ${when}`, async () => {
      const ids: string[] = [];
      while (ids.length < DUE_TOGETHER + dueDuringCharge) {
        ids.push((await subscribe(await newPayer())).id);
      }
      clock.advanceTo(MONTH_LATER);
      const charging = holdCharges(ids, CHARGE_MS);
      const client = await GetClient();
      const makeDue = (due: string[]) =>
        client.zadd(
          REDIS_TASKS,
          ...due.flatMap((id) => [Date.now(), `${TASK_PREFIX}${id}`]),
        );
      await makeDue(ids.slice(0, DUE_TOGETHER));
      const batch = runTasks();
      await charging;
      if (dueDuringCharge > 0) await makeDue(ids.slice(DUE_TOGETHER));
      mock.restoreAll();
      let announcements = 0;
      const otherInstance = client.duplicate();
      await otherInstance.subscribe(SCHEDULER_CHANNEL);
      otherInstance.on("message", () => (announcements += 1));

      await withTriggerStopped(async () => {
        const waiting = ids.filter((id) => chargesMade(id).length === 1);
        assert.equal(waiting.length, ids.length - 1, "only one was charged");
        for (const id of waiting) {
          const score = await taskScore(id);
          assert.ok(
            score !== undefined && score < Date.now() + HANDED_BACK_WITHIN_MS,
            `${id} is due but its task is ${score ?? "gone"}`,
          );
        }
        await waitFor(
          () => Promise.resolve(announcements),
          (count) => count > 0,
        );
        assert.ok(announcements > 0, "the other instances are told");
      });
      await batch;
      await otherInstance.quit();

      for (const id of ids) {
        const renewed = await waitFor(
          () => GetSubscription(id),
          ({ currentPeriodStart }) => currentPeriodStart === MONTH_LATER,
        );
        assert.equal(renewed.currentPeriodStart, MONTH_LATER);
        assert.equal(chargesMade(id).length, 2, "each renewal is charged once");
      }
    });
  }

  it("renews nothing when the scheduler fires a due task after stop", async () => {
    const created = await subscribe(await newPayer());

    await withTriggerStopped(async () => {
      clock.advanceTo(MONTH_LATER);
      await (
        await GetClient()
      ).zadd(REDIS_TASKS, Date.now(), `${TASK_PREFIX}${created.id}`);
      await runTasks();

      assert.equal(
        (await GetSubscription(created.id)).currentPeriodStart,
        START,
        "a stopped module renews nothing",
      );
      assert.equal(chargesMade(created.id).length, 1);
    });
  });

  it("schedules the next renewal of a charge that ends while the module stops", async () => {
    const created = await subscribe(await newPayer());
    clock.advanceTo(MONTH_LATER);
    const charged = holdCharges([created.id], STOP_LEAD_MS);
    Runtime().engine.processInBackground(created.id);
    await charged;
    mock.restoreAll();

    await withTriggerStopped(async () => {
      const score = defined(await taskScore(created.id));
      const nextRenewal = Date.now() + TWO_MONTHS_LATER - MONTH_LATER;
      assert.equal(chargesMade(created.id).length, 2);
      assert.ok(
        Math.abs(score - nextRenewal) < MINUTE_MS,
        `task due at ${score}, next renewal at ${nextRenewal}`,
      );
    });
  });
});
