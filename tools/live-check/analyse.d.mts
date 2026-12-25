import type { JsonlProblem } from "./lib/jsonl.mjs";
export function analyse(dir: string): {
  markdown: string;
  status: "complete" | "incomplete" | "failed" | "unconfirmed";
  reasons: string[];
  problems: JsonlProblem[];
  runEnded: { probe: boolean | null; browser: boolean | null };
  coverage: "complete" | "incomplete" | "unverifiable" | null;
  probeFormat: string | null;
};
