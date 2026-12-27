import { rmSync } from "node:fs";
import { join } from "node:path";
import { defineConfig } from "@playwright/test";

/**
 * End-to-end tests against the production build and the local synthetic
 * stand-in (tools/qms-standin). Build first with the stand-in environment:
 *   pnpm --filter @qms-pouw/web build:standin && pnpm --filter @qms-pouw/web e2e
 * Tests share the stand-in's failure switches, so they run serially.
 */
const env = {
  NEXT_TELEMETRY_DISABLED: "1",
  NEXT_PUBLIC_QMS_NETWORK: "standin",
  QMS_RPC_URL: "http://127.0.0.1:8599/rpc",
  QMS_QUBO_UPSTREAM: "http://127.0.0.1:8599",
  QMS_BLOCKSCOUT_API_URL: "http://127.0.0.1:8599/api/v2",
};

// The server keeps finalized blocks on disk across restarts. Stand-in blocks change between runs and
// versions, so a run must not start with an earlier run's blocks. Workers load this file too: main process only.
if (process.env.TEST_WORKER_INDEX === undefined) rmSync(join(import.meta.dirname, ".next/cache/fetch-cache"), { recursive: true, force: true });

export default defineConfig({
  testDir: "e2e",
  fullyParallel: false,
  workers: 1,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  reporter: [["list"]],
  use: {
    baseURL: "http://127.0.0.1:3100",
    launchOptions: { executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome" },
    trace: "off",
  },
  webServer: [
    { command: "node ../../tools/qms-standin/server.mjs --port 8599", url: "http://127.0.0.1:8599/__control", reuseExistingServer: true, timeout: 20_000 },
    { command: "next start -p 3100 -H 127.0.0.1", url: "http://127.0.0.1:3100/", env, reuseExistingServer: false, timeout: 60_000 },
  ],
});
