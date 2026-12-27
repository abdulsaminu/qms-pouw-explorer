import { createQuboClient, type RawQuboMeta } from "@qms-pouw/qms-data";
import { NETWORK } from "../network";
import { toFailure, verifyBlock, type VerifyFailureKind, type VerifyProgress, type VerifyRun } from "../verification";

/** Background worker: downloads one matrix, parses it and recomputes the objective. Terminated to cancel. */
export type WorkerMessage = { type: "progress"; progress: VerifyProgress } | { type: "done"; run: VerifyRun } | { type: "failed"; kind: VerifyFailureKind; message: string };

const scope = self as unknown as { onmessage: ((e: MessageEvent<RawQuboMeta>) => void) | null; postMessage(m: WorkerMessage, transfer?: Transferable[]): void };
const qubo = createQuboClient(NETWORK);

scope.onmessage = ({ data: meta }) => {
  // The page confirms the network before it starts this worker.
  void verifyBlock(meta, { assertNetwork: async () => {}, instance: qubo.instance }, { signal: new AbortController().signal, onProgress: (progress) => scope.postMessage({ type: "progress", progress }) }).then(
    (run) => scope.postMessage({ type: "done", run }, [run.instance.tri.buffer]),
    (e: unknown) => {
      const f = toFailure(e);
      scope.postMessage({ type: "failed", kind: f.kind, message: f.message });
    },
  );
};
