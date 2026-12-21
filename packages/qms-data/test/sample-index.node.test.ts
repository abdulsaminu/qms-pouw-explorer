import { readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { SAMPLE_FILES } from "./sample-index.js";

it("sample index lists exactly the committed Phase 1 samples", () => {
  const dir = join(__REPO_ROOT__, "fixtures/samples");
  const files = readdirSync(dir).flatMap((d) => readdirSync(join(dir, d)).map((f) => `${d}/${f}`)).filter((f) => f.endsWith(".json")).sort();
  expect(SAMPLE_FILES).toEqual(files);
  expect(files.length).toBe(40);
});
