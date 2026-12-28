import { setImmediate as nextTurn } from "node:timers/promises";
import { Logging } from "@antelopejs/interface-core/logging";
import { GetInterfaceInstances } from "@antelopejs/interface-core";

import type { Engine } from "./engine";
import { Now, RealDelayUntil } from "./clock";
import type { Settings } from "./config";
import { LoadRecord, type SubscriptionRecord } from "./records";

type SchedulerModule = typeof import("@antelopejs/interface-redis-scheduler");

const REDIS_INTERFACE = "@antelopejs/interface-redis";
const SCHEDULER_INTERFACE = "@antelopejs/interface-redis-scheduler";
const HANDLER_NAME = "payment-subscriptions";
const LISTENER_STOP_TIMEOUT_MS = 2_000;
const HAND_BACK_TIMEOUT_MS = 2_000;
const HAND_BACK_DELAY_MS = 1_000;
const MAX_TIMER_MS = 2 ** 31 - 1;

export interface Trigger {
  readonly kind: "polling" | "redis";
  start(): void;
  stop(): Promise<void>;
  schedule(record: SubscriptionRecord): Promise<void>;
}

class Sweeper {
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> | undefined;

  constructor(
    private readonly engine: Engine,
    private readonly intervalMs: number,
  ) {}

  start(): void {
    this.tick();
    this.timer = setInterval(
      () => this.tick(),
      Math.min(this.intervalMs, MAX_TIMER_MS),
    );
    this.timer.unref();
  }

  async stop(): Promise<void> {
    clearInterval(this.timer);
    this.timer = undefined;
    await this.running;
  }

  private tick(): void {
    if (this.running) return;
    this.running = this.sweepLogged().finally(() => {
      this.running = undefined;
    });
  }

  private async sweepLogged(): Promise<void> {
    try {
      await this.engine.sweep(() => this.timer === undefined);
    } catch (error) {
      Logging.Error("payment-subscriptions: sweep failed", error);
    }
  }
}

function pollingTrigger(engine: Engine, settings: Settings): Trigger {
  const sweeper = new Sweeper(engine, settings.pollIntervalMs);
  return {
    kind: "polling",
    start: () => sweeper.start(),
    stop: () => sweeper.stop(),
    schedule: () => Promise.resolve(),
  };
}

async function reporting(action: string, work: Promise<void>): Promise<void> {
  try {
    await work;
  } catch (error) {
    Logging.Warn(
      `payment-subscriptions: Redis scheduler ${action} failed`,
      error,
    );
  }
}

async function withTimeout(work: Promise<unknown>, ms: number): Promise<void> {
  await Promise.race([
    work,
    new Promise<void>((resolve) => setTimeout(resolve, ms).unref()),
  ]);
}

/**
 * Takes its tasks from the scheduler, which removes every due task from Redis
 * at once, runs them one by one, then takes those that fell due meanwhile. Once
 * stopped, it hands each of them back after its last take, because the scheduler
 * announces no task to the other instances during one. The task falls due after
 * a delay, or a listener still open in this process would take it again at once,
 * over and over.
 */
function RedisTrigger(
  engine: Engine,
  settings: Settings,
  scheduler: SchedulerModule,
): Trigger {
  const sweeper = new Sweeper(engine, settings.sweepIntervalMs);
  const handingBack = new Set<Promise<void>>();
  let listening = false;
  let lastTake = Promise.resolve();
  const takeLastTasks = async (): Promise<void> => {
    await sweeper.stop();
    await withTimeout(
      reporting("shutdown", scheduler.disableListener()),
      LISTENER_STOP_TIMEOUT_MS,
    );
    await engine.drain();
    await nextTurn();
    await withTimeout(
      reporting("last take", scheduler.runTasks()),
      HAND_BACK_TIMEOUT_MS,
    );
  };
  const handBack = async (id: string): Promise<void> => {
    await lastTake;
    await nextTurn();
    const record = await LoadRecord(id);
    if (!record) return;
    const dueAt =
      record.dueAt && Math.max(record.dueAt, Now() + HAND_BACK_DELAY_MS);
    await trigger.schedule({ ...record, dueAt });
  };
  scheduler.setHandler(HANDLER_NAME, async (id) => {
    if (listening) return engine.process(id);
    const work = reporting("hand-back", handBack(id)).finally(() =>
      handingBack.delete(work),
    );
    handingBack.add(work);
  });
  const trigger: Trigger = {
    kind: "redis",
    start: () => {
      listening = true;
      void reporting("listener", scheduler.enableListener());
      sweeper.start();
    },
    stop: async () => {
      listening = false;
      lastTake = takeLastTasks();
      await lastTake;
      await withTimeout(Promise.all(handingBack), HAND_BACK_TIMEOUT_MS);
    },
    schedule: (record) => {
      const task =
        record.dueAt === null
          ? scheduler.removeTask(HANDLER_NAME, record._id)
          : scheduler.addTask(
              HANDLER_NAME,
              Date.now() +
                RealDelayUntil(Math.max(record.dueAt, record.leaseUntil)),
              record._id,
            );
      return reporting("scheduling", task);
    },
  };
  return trigger;
}

function isWired(interfaceId: string): boolean {
  return GetInterfaceInstances(interfaceId).length > 0;
}

export async function ChooseTrigger(
  engine: Engine,
  settings: Settings,
): Promise<Trigger> {
  if (!isWired(SCHEDULER_INTERFACE) || !isWired(REDIS_INTERFACE)) {
    return pollingTrigger(engine, settings);
  }
  const scheduler: SchedulerModule =
    await import("@antelopejs/interface-redis-scheduler");
  try {
    return RedisTrigger(engine, settings, scheduler);
  } catch (error) {
    Logging.Warn(
      "payment-subscriptions: the Redis scheduler refused the renewal handler; polling the database instead",
      error,
    );
    return pollingTrigger(engine, settings);
  }
}
