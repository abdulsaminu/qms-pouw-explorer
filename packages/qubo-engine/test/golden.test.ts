/**
 * Golden fixtures: three real QMS Testnet 2 instances (blocks 1, 179940,
 * 179949). Each is streamed through the parser exactly as it would arrive over
 * the network, and the computed objective must equal the reported one to the
 * last digit. Runs unchanged in Node.js and in Chromium.
 */
import { describe, expect, it } from "vitest";
import { objective, parseInstance, parseSolution, verify, verifyInputFromApi, VERIFICATION_SCOPE } from "../src/index.js";
import { sha256 } from "./helpers.js";

/** Values from the approved Phase 2 architecture table, typed independently of the fixture files. */
const PHASE2_TABLE: Record<number, bigint> = {
  1: -44_482_463_934_060_952_229n,
  179940: -46_055_456_035_501_190_195n,
  179949: -43_887_380_526_172_163_756n,
};

interface Expected {
  block_number: number;
  expected_objective: string;
  ones_in_solution: number;
  instance_bytes: number;
  instance_sha256: string;
  genesis_hash: string;
}

const json = async <T>(rel: string): Promise<T> => JSON.parse(new TextDecoder().decode(await loadFixtureBytes(rel))) as T;

describe.each([1, 179940, 179949])(`golden instance, block %i (${TEST_RUNTIME})`, (block) => {
  const dir = `fixtures/qubo/${block}`;

  it("fixture file is the exact file served by QMS", async () => {
    const exp = await json<Expected>(`${dir}/expected.json`);
    const bytes = await loadFixtureBytes(`${dir}/instance.mtx.gz`);
    expect(bytes.byteLength).toBe(exp.instance_bytes);
    expect(await sha256(bytes)).toBe(exp.instance_sha256);
    expect(exp.genesis_hash).toBe("0xd6cc3645464c52b28689279443579352b41211474f0ed14b1fb9115b341cc8dc");
  });

  it("expected value agrees with the metadata and the Phase 2 table", async () => {
    const exp = await json<Expected>(`${dir}/expected.json`);
    const meta = await json<{ objective_value: string; block_number: number }>(`${dir}/meta.json`);
    expect(meta.block_number).toBe(block);
    expect(BigInt(exp.expected_objective)).toBe(BigInt(meta.objective_value));
    expect(BigInt(exp.expected_objective)).toBe(PHASE2_TABLE[block]);
  });

  it("streams, parses and reproduces the reported objective exactly", async () => {
    const exp = await json<Expected>(`${dir}/expected.json`);
    const meta = await json<Parameters<typeof verifyInputFromApi>[0]>(`${dir}/meta.json`);
    let progressCalls = 0;
    let lastBytes = 0;
    const t0 = performance.now();
    const inst = await parseInstance(await openFixtureStream(`${dir}/instance.mtx.gz`), {
      totalBytes: exp.instance_bytes,
      onProgress: (p) => {
        progressCalls++;
        expect(p.bytesIn).toBeGreaterThanOrEqual(lastBytes);
        lastBytes = p.bytesIn;
      },
    });
    const parseMs = performance.now() - t0;

    expect(inst.n).toBe(1024);
    expect(inst.tri.length).toBe(524_800);
    expect(inst.bytesIn).toBe(exp.instance_bytes);
    expect(progressCalls).toBeGreaterThan(1);
    expect(Math.max(Math.abs(inst.minValue), Math.abs(inst.maxValue))).toBeLessThanOrEqual(2 ** 52);

    const sol = parseSolution(meta.solution, 1024);
    expect(sol.ones.length).toBe(exp.ones_in_solution);

    const t1 = performance.now();
    const value = objective(inst, sol);
    const objMs = performance.now() - t1;
    expect(value).toBe(BigInt(exp.expected_objective));

    const res = verify(inst, verifyInputFromApi(meta));
    expect(res.outcome).toBe("verified");
    expect(res.computed).toBe(BigInt(exp.expected_objective));
    expect(res.difference).toBe(0n);
    expect(res.checks.map((c) => [c.id, c.status])).toEqual([
      ["dimensions", "pass"],
      ["coefficients", "pass"],
      ["solution_format", "pass"],
      ["metadata_consistency", "pass"],
      ["objective", "pass"],
    ]);
    expect(res.metadata.every((m) => m.status === "pass")).toBe(true);
    expect(res.scope).toBe(VERIFICATION_SCOPE);

    console.info(
      `[golden ${TEST_RUNTIME}] block ${block}: objective ${value} (exact match), ` +
        `parse ${parseMs.toFixed(0)} ms, objective ${objMs.toFixed(1)} ms, ${progressCalls} progress events`,
    );
  });
});
