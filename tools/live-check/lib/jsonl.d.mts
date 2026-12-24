export interface JsonlProblem {
  file: string;
  line: number;
  kind: "malformed" | "truncated" | "not_object" | "blank";
  message: string;
  snippet: string;
}
export interface JsonlResult {
  file: string;
  exists: boolean;
  records: Record<string, unknown>[];
  problems: JsonlProblem[];
  lines: number;
}
export function parseJsonl(text: string, file: string): JsonlResult;
export function readJsonl(path: string): JsonlResult;
export function isFatal(p: JsonlProblem): boolean;
