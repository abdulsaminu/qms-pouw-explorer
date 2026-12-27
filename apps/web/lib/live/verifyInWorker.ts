"use client";
import { VerifyFailure, cancelled, orAbort, toFailure, type VerifyRun, type VerifyRunner } from "../verification";
import { rpc, tracked } from "./clients";
import { useLive } from "./store";
import type { WorkerMessage } from "./verify.worker";

/** Confirms the live genesis hash, then runs verifyBlock in a background worker. Aborting terminates it, download included. */
export const verifyInWorker: VerifyRunner = async (meta, { signal, onProgress }) => {
  try {
    onProgress?.({ phase: "connecting", bytes: 0, totalBytes: null });
    await orAbort(
      tracked("rpc", () => rpc.assertNetwork()),
      signal,
    );
  } catch (e) {
    throw toFailure(e);
  }
  const worker = new Worker(new URL("./verify.worker.ts", import.meta.url));
  try {
    const run = await orAbort(
      new Promise<VerifyRun>((resolve, reject) => {
        worker.onmessage = ({ data: m }: MessageEvent<WorkerMessage>) => {
          if (m.type === "progress") onProgress?.(m.progress);
          else if (m.type === "done") resolve(m.run);
          else reject(new VerifyFailure(m.kind, m.message));
        };
        worker.onerror = () => reject(new VerifyFailure("unexpected", "The background calculation could not run in this browser."));
        worker.postMessage(meta);
      }),
      signal,
    );
    useLive.getState().ok("qubo");
    return run;
  } catch (e) {
    if (signal.aborted) throw cancelled();
    if (e instanceof VerifyFailure && e.kind === "unavailable") useLive.getState().fail("qubo", "QUBO service not responding");
    throw e;
  } finally {
    worker.terminate();
  }
};
