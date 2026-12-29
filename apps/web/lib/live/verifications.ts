"use client";
import { create } from "zustand";
import { genesisKey, type RawQuboMeta } from "@qms-pouw/qms-data";
import type { QuboInstance, VerificationResult } from "@qms-pouw/qubo-engine";
import { NETWORK } from "../network";
import { VerifyFailure, type VerifyProgress, type VerifyRunner } from "../verification";
import { useLive } from "./store";
import { verifyInWorker } from "./verifyInWorker";

export type VerificationJob =
  | { status: "running"; id: string; height: number; progress: VerifyProgress }
  | { status: "done"; id: string; height: number; result: VerificationResult; bytes: number; finishedMs: number }
  | { status: "failed"; id: string; height: number; failure: VerifyFailure };

/**
 * What a result belongs to. Anything that changes the published problem or
 * answer (testnet reset, a replaced block) changes the id, so an old result
 * is never shown beside new data.
 */
export const verificationId = (m: RawQuboMeta): string =>
  [genesisKey(NETWORK), m.block_number, m.execution_block_hash.toLowerCase(), m.instance_hash.toLowerCase(), m.objective_value, m.solution].join(":");

interface VerificationState {
  /** This session only, by height. Nothing is stored or sent anywhere. */
  jobs: Record<number, VerificationJob>;
  /** The last matrix that passed its checks. Only one is kept: each takes about 4 MB of memory. */
  matrix: { id: string; instance: QuboInstance } | null;
  start(meta: RawQuboMeta): Promise<void>;
  cancel(): void;
  clear(): void;
}

/** One verification at a time: starting another cancels the one in progress. */
export function createVerifications(run: VerifyRunner, onReset: (detail: string) => void = () => {}) {
  let active: { height: number; ac: AbortController } | null = null;
  return create<VerificationState>((set, get) => {
    const put = (j: VerificationJob) => set({ jobs: { ...get().jobs, [j.height]: j } });
    const drop = (height: number) => {
      const jobs = { ...get().jobs };
      delete jobs[height];
      set({ jobs });
    };
    const stop = () => {
      if (!active) return;
      const { height, ac } = active;
      active = null;
      ac.abort();
      drop(height);
    };
    return {
      jobs: {},
      matrix: null,
      async start(meta) {
        const id = verificationId(meta);
        const height = meta.block_number;
        const cur = get().jobs[height];
        if (cur?.status === "running" && cur.id === id) return;
        stop();
        const me = { height, ac: new AbortController() };
        active = me;
        const current = () => active === me;
        put({ status: "running", id, height, progress: { phase: "connecting", bytes: 0, totalBytes: null } });
        try {
          const { result, instance, bytes } = await run(meta, {
            signal: me.ac.signal,
            onProgress: (progress) => current() && put({ status: "running", id, height, progress }),
          });
          if (!current()) return;
          // A file that failed a check may belong to another block, so its values are never shown.
          if (result.outcome !== "could_not_verify") set({ matrix: { id, instance } });
          put({ status: "done", id, height, result, bytes, finishedMs: Date.now() });
        } catch (e) {
          const failure = e instanceof VerifyFailure ? e : new VerifyFailure("unexpected", "Unexpected error.", e);
          if (current() && failure.kind !== "cancelled") put({ status: "failed", id, height, failure });
          if (failure.kind === "network_reset") onReset(failure.message);
        } finally {
          if (current()) active = null;
        }
      },
      cancel: stop,
      clear() {
        stop();
        set({ jobs: {}, matrix: null });
      },
    };
  });
}

export const useVerifications = createVerifications(verifyInWorker, (detail) => useLive.getState().setGenesis("reset", detail));

// Results from the old chain mean nothing after a testnet reset.
useLive.subscribe((s, prev) => {
  if (s.genesis === "reset" && prev.genesis !== "reset") useVerifications.getState().clear();
});

/** The job for exactly this metadata, or null. */
export function useVerification(meta: RawQuboMeta | null | undefined): VerificationJob | null {
  const job = useVerifications((s) => (meta ? s.jobs[meta.block_number] : undefined));
  return job && meta && job.id === verificationId(meta) ? job : null;
}

/** The downloaded matrix for exactly this metadata, or null. */
export function useMatrix(meta: RawQuboMeta | null | undefined): QuboInstance | null {
  const m = useVerifications((s) => s.matrix);
  return m && meta && m.id === verificationId(meta) ? m.instance : null;
}
