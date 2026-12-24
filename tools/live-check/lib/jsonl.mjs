/**
 * Strict JSONL reading for live-check logs. Nothing is dropped silently:
 * every line that is not a JSON object is reported with file and line
 * number. A last line that is cut off (no final newline and not valid JSON)
 * is reported as "truncated": the run that wrote it was interrupted.
 */
import { existsSync, readFileSync } from "node:fs";
import { basename } from "node:path";

/**
 * @typedef {{ file: string; line: number; kind: "malformed" | "truncated" | "not_object" | "blank"; message: string; snippet: string }} JsonlProblem
 * @typedef {{ file: string; exists: boolean; records: Record<string, unknown>[]; problems: JsonlProblem[]; lines: number }} JsonlResult
 */

/** @returns {JsonlResult} */
export function parseJsonl(text, file) {
  /** @type {JsonlProblem[]} */
  const problems = [];
  const records = [];
  if (text === "") return { file, exists: true, records, problems, lines: 0 };
  const endsWithNewline = text.endsWith("\n");
  const lines = text.split("\n");
  if (endsWithNewline) lines.pop();
  lines.forEach((raw, i) => {
    const line = i + 1;
    const last = i === lines.length - 1;
    const snippet = raw.length > 120 ? `${raw.slice(0, 120)}…` : raw;
    if (raw.trim() === "") {
      problems.push({ file, line, kind: "blank", message: "blank line", snippet: "" });
      return;
    }
    let v;
    try {
      v = JSON.parse(raw);
    } catch (e) {
      const truncated = last && !endsWithNewline;
      problems.push({
        file,
        line,
        kind: truncated ? "truncated" : "malformed",
        message: truncated ? "last line is cut off (no final newline, not valid JSON): the run was probably interrupted while writing" : `not valid JSON: ${e instanceof Error ? e.message : String(e)}`,
        snippet,
      });
      return;
    }
    if (v === null || typeof v !== "object" || Array.isArray(v)) {
      problems.push({ file, line, kind: "not_object", message: `expected a JSON object, got ${Array.isArray(v) ? "an array" : v === null ? "null" : typeof v}`, snippet });
      return;
    }
    records.push(v);
  });
  return { file, exists: true, records, problems, lines: lines.length };
}

/** @returns {JsonlResult} */
export function readJsonl(path) {
  const file = basename(path);
  if (!existsSync(path)) return { file, exists: false, records: [], problems: [], lines: 0 };
  return parseJsonl(readFileSync(path, "utf8"), file);
}

/** Problems that make a log unreliable. Blank lines are reported but do not invalidate a log. */
export const isFatal = (p) => p.kind !== "blank";
