import { defineConfig } from "vitest/config";
import { playwright } from "@vitest/browser-playwright";
import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";
import { join, normalize } from "node:path";
import type { Plugin } from "vite";

const root = fileURLToPath(new URL(".", import.meta.url));
const chrome = process.env.CHROME_PATH ?? "/usr/bin/google-chrome";

/**
 * Serves repository fixtures to the browser as raw bytes. Vite's static
 * handler would label *.gz as Content-Encoding: gzip, so the browser would
 * decompress the instance before the engine saw it.
 */
const rawFixtures = (): Plugin => ({
  name: "raw-fixtures",
  configureServer(server) {
    server.middlewares.use("/__fixtures__/", (req, res) => {
      const rel = normalize(decodeURIComponent((req.url ?? "").split("?")[0]!)).replace(/^([/\\])+/, "");
      if (rel.startsWith("..") || !rel.startsWith("fixtures")) {
        res.statusCode = 403;
        return res.end();
      }
      readFile(join(root, rel)).then(
        (buf) => {
          res.setHeader("Content-Type", "application/octet-stream");
          res.setHeader("Content-Length", String(buf.length));
          res.setHeader("Cache-Control", "no-transform");
          res.end(buf);
        },
        () => {
          res.statusCode = 404;
          res.end();
        },
      );
    });
  },
});

/** Packages that run in Node and in the browser. */
const packages = ["qms-data", "qubo-engine"] as const;
/** Server-only packages: Node project only. */
const serverPackages = ["qubo-proxy"] as const;

const nodeProject = (name: string) => ({
  extends: true as const,
  test: {
    name: `${name}:node`,
    root: `packages/${name}`,
    environment: "node" as const,
    include: ["test/**/*.test.ts"],
    setupFiles: [`${root}test-support/setup-node.ts`],
  },
});

const browserProject = (name: string) => ({
  extends: true as const,
  test: {
    name: `${name}:browser`,
    root: `packages/${name}`,
    include: ["test/**/*.test.ts"],
    exclude: ["test/**/*.node.test.ts"],
    setupFiles: [`${root}test-support/setup-browser.ts`],
    browser: {
      enabled: true,
      headless: true,
      provider: playwright({ launchOptions: { executablePath: chrome } }),
      instances: [{ browser: "chromium" as const }],
      screenshotFailures: false,
    },
  },
});

/** Web app: pure library modules (formats, search, series, live store) in Node. */
const webProject = {
  extends: true as const,
  resolve: { alias: { "@": join(root, "apps/web") } },
  test: {
    name: "web:node",
    root: "apps/web",
    environment: "node" as const,
    include: ["test/**/*.test.ts"],
    setupFiles: [`${root}test-support/setup-node.ts`],
  },
};

/** Live-check tooling: measurement mechanics and log parsing, in Node. */
const toolsProject = {
  extends: true as const,
  test: {
    name: "tools:node",
    root: "tools/live-check",
    environment: "node" as const,
    include: ["test/**/*.test.ts"],
  },
};

export default defineConfig({
  plugins: [rawFixtures()],
  define: { __REPO_ROOT__: JSON.stringify(root) },
  server: { fs: { allow: [root] } },
  test: {
    globals: true,
    testTimeout: 60_000,
    projects: [...packages.flatMap((p) => [nodeProject(p), browserProject(p)]), ...serverPackages.map((p) => nodeProject(p)), webProject, toolsProject],
  },
});
