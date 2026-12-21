import { describe, expect, it } from "vitest";
import { objective, parseInstance, parseSolution, QuboError, verify, VERIFICATION_SCOPE, type QuboInstance } from "../src/index.js";
import { enc, HEX, toMatrixMarket } from "./helpers.js";

const Q = [
  [3, -4, 1],
  [-4, 2, 6],
  [1, 6, -5],
];
const header = `QUBO PoUW instance for execution block 7 (${HEX("a")}), beacon parent root ${HEX("b")}, instance hash ${HEX("c")}`;
let inst: QuboInstance;
const sol = "110"; // f = 3 + 2 + 2·(−4) = −3

const meta = {
  solution: sol,
  objectiveValue: "-3",
  problemSize: 3,
  solutionLength: 3,
  blockNumber: 7,
  executionBlockHash: HEX("a"),
  parentBlockRoot: HEX("b"),
  instanceHash: HEX("C"), // case-insensitive comparison
};

describe("verify", () => {
  it("setup: hand-computed objective", async () => {
    inst = await parseInstance(enc(toMatrixMarket(Q, header)));
    expect(objective(inst, sol)).toBe(-3n);
  });

  it("verified: structure sound and exact match", () => {
    const r = verify(inst, meta);
    expect(r.outcome).toBe("verified");
    expect(r.computed).toBe(-3n);
    expect(r.difference).toBe(0n);
    expect(r.onesCount).toBe(2);
    expect(r.checks.find((c) => c.id === "metadata_consistency")!.label).toMatch(/string comparison; instance hash not recomputed/);
    expect(r.scope).toBe(VERIFICATION_SCOPE);
  });

  it("scope statement is the approved wording", () => {
    expect(VERIFICATION_SCOPE).toBe(
      "Verified means the explorer independently recomputed the published QUBO objective and confirmed that it matches the reported value. It does not verify the mining lottery, solver-state hash, nonce eligibility or QMS consensus process.",
    );
  });

  it("mismatch: reported value differs, both values and difference kept", () => {
    const r = verify(inst, { ...meta, objectiveValue: -2n });
    expect(r.outcome).toBe("mismatch");
    expect(r.reported).toBe(-2n);
    expect(r.computed).toBe(-3n);
    expect(r.difference).toBe(-1n);
  });

  it("computed: no reported value", () => {
    const r = verify(inst, { solution: sol });
    expect(r.outcome).toBe("computed");
    expect(r.computed).toBe(-3n);
    expect(r.checks.find((c) => c.id === "metadata_consistency")!.status).toBe("not_available");
  });

  it("could not verify: file header disagrees with published metadata", () => {
    const r = verify(inst, { ...meta, parentBlockRoot: HEX("d") });
    expect(r.outcome).toBe("could_not_verify");
    expect(r.computed).toBeNull();
    expect(r.metadata.find((m) => m.field === "parent_block_root")!.status).toBe("fail");
  });

  it("could not verify: wrong dimensions, bad solution, bad solution_length, non-integer reported value", () => {
    expect(verify(inst, { ...meta, problemSize: 4 }).outcome).toBe("could_not_verify");
    expect(verify(inst, { ...meta, solution: "1x0" }).outcome).toBe("could_not_verify");
    expect(verify(inst, { ...meta, solution: "1100" }).outcome).toBe("could_not_verify");
    expect(verify(inst, { ...meta, solutionLength: 4 }).outcome).toBe("could_not_verify");
    expect(verify(inst, { ...meta, objectiveValue: "-3.5" }).outcome).toBe("could_not_verify");
  });

  it("parseSolution and objective reject wrong lengths", () => {
    expect(() => parseSolution("101", 4)).toThrow(QuboError);
    expect(() => objective(inst, "1010")).toThrow(/3 variables|4 variables/);
  });

  it("works on the Phase 1 excerpt header (identifiers only)", async () => {
    const txt = new TextDecoder().decode(await loadFixtureBytes("fixtures/qubo/179949/EXCERPT.mtx"));
    const comment = txt.split("\n").find((l) => l.startsWith("% QUBO"))!.slice(2);
    const parsed = await parseInstance(enc(toMatrixMarket(Q, comment)));
    const m = JSON.parse(new TextDecoder().decode(await loadFixtureBytes("fixtures/qubo/179949/meta.json"))) as {
      execution_block_hash: string;
      parent_block_root: string;
      instance_hash: string;
    };
    expect(parsed.header?.executionBlockNumber).toBe(179949);
    expect(parsed.header?.executionBlockHash).toBe(m.execution_block_hash);
    expect(parsed.header?.beaconParentRoot).toBe(m.parent_block_root);
    expect(parsed.header?.instanceHash).toBe(m.instance_hash);
  });
});
