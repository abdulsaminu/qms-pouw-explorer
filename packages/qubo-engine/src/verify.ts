import { isQuboError } from "./errors.js";
import { storedCount, type QuboInstance } from "./instance.js";
import { objective } from "./objective.js";
import { parseSolution, type Solution } from "./solution.js";

/**
 * Approved wording (Phase 3 review, 21 Dec 2026). Shown, unchanged, wherever
 * a "Verified" result appears.
 */
export const VERIFICATION_SCOPE =
  "Verified means the explorer independently recomputed the published QUBO objective and confirmed that it matches the reported value. It does not verify the mining lottery, solver-state hash, nonce eligibility or QMS consensus process.";

/** What the engine needs from the published QUBO metadata. All fields optional except the solution. */
export interface VerifyInput {
  solution: string;
  objectiveValue?: bigint | string | null;
  problemSize?: number | null;
  solutionLength?: number | null;
  blockNumber?: number | null;
  executionBlockHash?: string | null;
  parentBlockRoot?: string | null;
  instanceHash?: string | null;
}

/** Maps the raw `/v1/blocks/{h}/qubo` JSON to VerifyInput. */
export function verifyInputFromApi(meta: {
  solution: string;
  objective_value?: string | null;
  problem_size?: number | null;
  solution_length?: number | null;
  block_number?: number | null;
  execution_block_hash?: string | null;
  parent_block_root?: string | null;
  instance_hash?: string | null;
}): VerifyInput {
  return {
    solution: meta.solution,
    objectiveValue: meta.objective_value ?? null,
    problemSize: meta.problem_size ?? null,
    solutionLength: meta.solution_length ?? null,
    blockNumber: meta.block_number ?? null,
    executionBlockHash: meta.execution_block_hash ?? null,
    parentBlockRoot: meta.parent_block_root ?? null,
    instanceHash: meta.instance_hash ?? null,
  };
}

export type CheckStatus = "pass" | "fail" | "not_available";

export interface Check {
  id: "dimensions" | "coefficients" | "solution_format" | "metadata_consistency" | "objective";
  label: string;
  status: CheckStatus;
  detail: string;
}

export interface MetadataComparison {
  field: "block_number" | "execution_block_hash" | "parent_block_root" | "instance_hash";
  /** Value in the instance file header. */
  file: string | null;
  /** Value in the published metadata. */
  published: string | null;
  status: CheckStatus;
}

/**
 * - verified: every structural check passed and xᵀQx equals the reported value exactly.
 * - mismatch: structure is sound but xᵀQx differs from the reported value.
 * - computed: structure is sound, no reported value was given; the objective is shown only.
 * - could_not_verify: a structural check failed, so no objective comparison is made.
 */
export type VerifyOutcome = "verified" | "mismatch" | "computed" | "could_not_verify";

export interface VerificationResult {
  outcome: VerifyOutcome;
  reported: bigint | null;
  computed: bigint | null;
  /** computed − reported, when both exist. */
  difference: bigint | null;
  checks: Check[];
  metadata: MetadataComparison[];
  /** Ones in the solution. */
  onesCount: number | null;
  objectiveMs: number | null;
  /** The approved scope statement, to be shown with any "verified" outcome. */
  scope: string;
}

const fmt = (n: number) => n.toLocaleString("en-US");
const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());
const norm = (s: string | null | undefined) => (s == null ? null : s.toLowerCase());

function compare(field: MetadataComparison["field"], file: string | null, published: string | null): MetadataComparison {
  const status: CheckStatus = file == null || published == null ? "not_available" : file === published ? "pass" : "fail";
  return { field, file, published, status };
}

/**
 * Runs the structural checks, then recomputes the objective and compares it
 * with the reported value. Identifier comparison is a string comparison of
 * file header against published metadata; it is not cryptographic
 * verification, and the instance hash is not recomputed.
 */
export function verify(inst: QuboInstance, input: VerifyInput): VerificationResult {
  const checks: Check[] = [];

  // 1. Dimensions
  const ps = input.problemSize ?? null;
  checks.push({
    id: "dimensions",
    label: "Matrix dimensions match problem_size",
    status: ps == null ? "not_available" : ps === inst.n ? "pass" : "fail",
    detail: ps == null ? `${inst.n} × ${inst.n}; no problem_size published` : `${inst.n} × ${inst.n}, problem_size ${ps}`,
  });

  // 2. Coefficient integrity (enforced by the parser; restated here as a result)
  const expected = storedCount(inst.n);
  const ok = inst.tri.length === expected;
  checks.push({
    id: "coefficients",
    label: "Coefficient integrity",
    status: ok ? "pass" : "fail",
    detail: ok
      ? `${fmt(expected)} stored values (lower triangle incl. diagonal), all integers within ±(2^53 − 1); range ${fmt(inst.minValue)} to ${fmt(inst.maxValue)}`
      : `found ${fmt(inst.tri.length)} stored values, expected ${fmt(expected)}`,
  });

  // 3. Solution format
  let sol: Solution | null = null;
  let solDetail: string;
  try {
    sol = parseSolution(input.solution, inst.n);
    const sl = input.solutionLength ?? null;
    if (sl != null && sl !== inst.n) {
      solDetail = `solution_length ${sl} differs from n = ${inst.n}`;
      sol = null;
    } else solDetail = `${fmt(sol.n)} characters, ${fmt(sol.ones.length)} ones`;
  } catch (e) {
    if (!isQuboError(e)) throw e;
    solDetail = e.message;
  }
  checks.push({ id: "solution_format", label: "Solution format (length, 0/1 only)", status: sol ? "pass" : "fail", detail: solDetail });

  // 4. Metadata consistency (string comparison only)
  const h = inst.header;
  const metadata: MetadataComparison[] = [
    compare("block_number", h?.executionBlockNumber != null ? String(h.executionBlockNumber) : null, input.blockNumber != null ? String(input.blockNumber) : null),
    compare("execution_block_hash", norm(h?.executionBlockHash), norm(input.executionBlockHash)),
    compare("parent_block_root", norm(h?.beaconParentRoot), norm(input.parentBlockRoot)),
    compare("instance_hash", norm(h?.instanceHash), norm(input.instanceHash)),
  ];
  const mFail = metadata.filter((m) => m.status === "fail");
  const mPass = metadata.filter((m) => m.status === "pass");
  checks.push({
    id: "metadata_consistency",
    label: "Metadata consistent (string comparison; instance hash not recomputed)",
    status: mFail.length ? "fail" : mPass.length ? "pass" : "not_available",
    detail: mFail.length
      ? `file header differs from published metadata: ${mFail.map((m) => m.field).join(", ")}`
      : mPass.length
        ? `${mPass.length} of 4 identifiers equal the published metadata` + (mPass.length < 4 ? "; others not available" : "")
        : "no identifiers to compare",
  });

  const structuralFail = checks.some((c) => c.status === "fail");
  let reported: bigint | null = null;
  if (input.objectiveValue != null) {
    try {
      reported = typeof input.objectiveValue === "bigint" ? input.objectiveValue : BigInt(input.objectiveValue);
    } catch {
      checks.push({ id: "objective", label: "Reported objective is an integer", status: "fail", detail: `"${String(input.objectiveValue)}" is not an integer` });
      return result("could_not_verify", null, null, checks, metadata, sol, null);
    }
  }
  if (structuralFail || !sol) return result("could_not_verify", reported, null, checks, metadata, sol, null);

  // 5. Objective
  const t0 = now();
  const computed = objective(inst, sol);
  const ms = now() - t0;
  if (reported == null) {
    checks.push({ id: "objective", label: "Objective xᵀQx", status: "not_available", detail: "no reported value to compare" });
    return result("computed", null, computed, checks, metadata, sol, ms);
  }
  const match = computed === reported;
  checks.push({
    id: "objective",
    label: "Objective xᵀQx equals the reported value",
    status: match ? "pass" : "fail",
    detail: match ? "exact match" : `differs by ${(computed - reported).toString()}`,
  });
  return result(match ? "verified" : "mismatch", reported, computed, checks, metadata, sol, ms);
}

function result(
  outcome: VerifyOutcome,
  reported: bigint | null,
  computed: bigint | null,
  checks: Check[],
  metadata: MetadataComparison[],
  sol: Solution | null,
  ms: number | null,
): VerificationResult {
  return {
    outcome,
    reported,
    computed,
    difference: reported != null && computed != null ? computed - reported : null,
    checks,
    metadata,
    onesCount: sol ? sol.ones.length : null,
    objectiveMs: ms,
    scope: VERIFICATION_SCOPE,
  };
}
