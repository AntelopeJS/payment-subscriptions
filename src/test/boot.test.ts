import path from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";

import { CLOCK_UNDER_TEST } from "./support";

const ROOT = path.resolve(__dirname, "../..");
const BOOT_TIMEOUT_MS = 60_000;
const MILESTONES = ["LAUNCHED", "RENEWED"];
const CORE_PACKAGE = "@antelopejs/core";
const BOOT_REDIS_DATABASE = 1;

function printed(output: string, line: string): boolean {
  return output.split("\n").includes(line);
}

function corePackageRoot(): string {
  const manifest = require.resolve(`${CORE_PACKAGE}/package.json`, {
    paths: [path.dirname(realpathSync(process.argv[1]))],
  });
  return path.dirname(manifest);
}

type ModuleSettings = Readonly<Record<string, number | string | undefined>>;

function moduleEntry(source: string, config: ModuleSettings = {}) {
  return { source: { type: "local", path: path.join(ROOT, source) }, config };
}

function projectModules() {
  const modules = {
    subscriptions: moduleEntry(".", { pollIntervalMs: 100 }),
    payments: moduleEntry("test/payment-provider"),
    mongodb: moduleEntry("node_modules/@antelopejs/mongodb", {
      url: process.env.ANTELOPE_SUBSCRIPTIONS_TEST_MONGO_URL,
      database: `boot_${CLOCK_UNDER_TEST}`,
    }),
    probe: moduleEntry("test/boot-probe"),
  };
  if (CLOCK_UNDER_TEST !== "redis") return modules;
  return {
    ...modules,
    redis: moduleEntry("node_modules/@antelopejs/redis", {
      url: `${process.env.ANTELOPE_SUBSCRIPTIONS_TEST_REDIS_URL}/${BOOT_REDIS_DATABASE}`,
    }),
  };
}

function writeProject(folder: string): void {
  const config = {
    name: "payment-subscriptions-boot",
    cacheFolder: ".antelope/cache",
    modules: projectModules(),
  };
  writeFileSync(
    path.join(folder, "antelope.config.ts"),
    `export default ${JSON.stringify(config, null, 2)};\n`,
  );
}

function launch(folder: string): ChildProcess {
  const script = `require(${JSON.stringify(corePackageRoot())}).launch(${JSON.stringify(folder)}).then(() => process.stdout.write("LAUNCHED\\n"), (error) => { process.stdout.write("LAUNCH FAILED " + error + "\\n"); process.exit(1); });`;
  return spawn(process.execPath, ["-e", script], {
    cwd: folder,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

async function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, "exit");
  child.kill("SIGKILL");
  await exited;
}

function milestones(child: ChildProcess): Promise<string> {
  let output = "";
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(output), BOOT_TIMEOUT_MS);
    const collect = (chunk: Buffer) => {
      output += chunk.toString();
      if (MILESTONES.every((line) => printed(output, line))) {
        clearTimeout(timer);
        resolve(output);
      }
    };
    child.stdout?.on("data", collect);
    child.stderr?.on("data", collect);
    child.on("exit", () => {
      clearTimeout(timer);
      resolve(output);
    });
  });
}

describe("[fallback] booting outside the test harness", function () {
  this.timeout(BOOT_TIMEOUT_MS * 2);

  it(`launches and renews, with the ${CLOCK_UNDER_TEST} clock, instead of hanging`, async () => {
    const folder = mkdtempSync(
      path.join(tmpdir(), "payment-subscriptions-boot-"),
    );
    writeProject(folder);
    const child = launch(folder);
    try {
      const output = await milestones(child);
      for (const line of MILESTONES) {
        assert.ok(
          printed(output, line),
          `never printed ${line}; the child said:\n${output.slice(-4000)}`,
        );
      }
    } finally {
      await stop(child);
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
