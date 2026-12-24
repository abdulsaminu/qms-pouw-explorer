import type { JsonlProblem } from "./lib/jsonl.mjs";
export function analyse(dir: string): { markdown: string; status: "complete" | "incomplete"; reasons: string[]; problems: JsonlProblem[] };
