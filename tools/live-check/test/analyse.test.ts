import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseJsonl } from "../lib/jsonl.mjs";
import { analyse } from "../analyse.mjs";

const line = (o: object) => JSON.stringify(o) + "\n";
function run(files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), "livecheck-"));
  for (const [f, s] of Object.entries(files)) writeFileSync(join(dir, f), s);
  return analyse(dir);
}

/** A complete probe run in the current format. */
function completeProbe() {
  const ev = [
    { t: "2026-12-24T10:00:00Z", kind: "c1_rpc_identity", chainId: 19480 },
    { t: "2026-12-24T10:00:01Z", kind: "c3_socket_status", status: "open" },
    { t: "2026-12-24T10:00:02Z", kind: "c3_push", height: 100 },
    { t: "2026-12-24T10:01:00Z", kind: "c4_block", height: 100, source: "push", outcome: "enriched", checksDone: 2, checksPlanned: 5, seenLagS: 3.1, enrichedWithinS: 18.2, lastPendingS: 8.1, hashAgree: true },
    { t: "2026-12-24T10:02:00Z", kind: "c4_block", height: 101, source: "push", outcome: "not_enriched", checksDone: 5, checksPlanned: 5, seenLagS: 4, enrichedWithinS: null, lastPendingS: 94, hashAgree: true },
    { t: "2026-12-24T10:03:00Z", kind: "c4_block", height: 102, source: "poll", outcome: "incomplete", reason: "run ended after 3 of 5 checks", checksDone: 3, checksPlanned: 5, seenLagS: 6, enrichedWithinS: null, lastPendingS: 31, hashAgree: true },
    { t: "2026-12-24T10:03:01Z", kind: "window_end", inFlight: 1, queued: 0 },
    { t: "2026-12-24T10:03:30Z", kind: "drain", timedOut: true, waitedMs: 30000, graceMs: 30000 },
    { t: "2026-12-24T10:03:31Z", kind: "probe_end" },
  ];
  const summary = { data: "SYNTHETIC (local stand-in)", startedAt: "2026-12-24T10:00:00Z", endedAt: "2026-12-24T10:03:31Z", minutes: 3, c4: { stats: { droppedAtClose: [], afterClose: 2 } }, c5: [{ head: 102, rpcFinalized: 100 }], c7: [] };
  return {
    "events.jsonl": ev.map(line).join(""),
    "requests.jsonl": line({ t: "2026-12-24T10:00:00Z", url: "http://127.0.0.1:8599/rpc", status: 200, ms: 3 }),
    "summary.json": JSON.stringify(summary),
  };
}

describe("parseJsonl", () => {
  it("valid lines, with and without a final newline", () => {
    expect(parseJsonl('{"a":1}\n{"b":2}\n', "x.jsonl")).toMatchObject({ records: [{ a: 1 }, { b: 2 }], problems: [], lines: 2 });
    expect(parseJsonl('{"a":1}\n{"b":2}', "x.jsonl").records).toHaveLength(2);
    expect(parseJsonl("", "x.jsonl")).toMatchObject({ records: [], problems: [], lines: 0 });
  });
  it("reports malformed lines with file and line number; keeps the rest", () => {
    const r = parseJsonl('{"a":1}\n{not json}\n{"c":3}\n', "events.jsonl");
    expect(r.records).toEqual([{ a: 1 }, { c: 3 }]);
    expect(r.problems).toEqual([expect.objectContaining({ file: "events.jsonl", line: 2, kind: "malformed", snippet: "{not json}" })]);
  });
  it("a cut-off last line is reported as truncated (interrupted write)", () => {
    const r = parseJsonl('{"a":1}\n{"b":', "requests.jsonl");
    expect(r.problems).toEqual([expect.objectContaining({ line: 2, kind: "truncated" })]);
    expect(r.problems[0]!.message).toMatch(/interrupted/);
  });
  it("a broken line that does end with a newline is malformed, not truncated", () => {
    expect(parseJsonl('{"a":1}\n{"b":\n', "f").problems[0]).toMatchObject({ line: 2, kind: "malformed" });
  });
  it("non-object JSON and blank lines are reported, not dropped silently", () => {
    const r = parseJsonl('[1,2]\n\n42\nnull\n{"ok":true}\n', "f");
    expect(r.records).toEqual([{ ok: true }]);
    expect(r.problems.map((p) => [p.line, p.kind])).toEqual([
      [1, "not_object"],
      [2, "blank"],
      [3, "not_object"],
      [4, "not_object"],
    ]);
  });
});

describe("analyse()", () => {
  it("a complete run: status complete, the three outcomes counted separately", () => {
    const r = run(completeProbe());
    expect(r.status).toBe("complete");
    expect(r.markdown).toMatch(/\*\*Status: complete\.\*\*/);
    expect(r.markdown).toMatch(/Enriched within the observation: 1\n/);
    expect(r.markdown).toMatch(/Not enriched after all scheduled checks: 1\n/);
    expect(r.markdown).toMatch(/Observation incomplete or interrupted: 1\n/);
    expect(r.markdown).toMatch(/arrivals after the deadline \(not observed\): 2/);
    expect(r.markdown).toMatch(/time limit reached, remaining observations recorded as incomplete/);
    // An incomplete observation is not counted in the enrichment timing.
    expect(r.markdown).toMatch(/Enriched by \(upper bound, enriched blocks only\): median 18\.2 s/);
  });
  it("a malformed line: incomplete, with file and line number in the report", () => {
    const f = completeProbe();
    f["events.jsonl"] = f["events.jsonl"]!.replace('{"t":"2026-12-24T10:00:02Z"', '{"t":"2026-12-24T10:00:02Z" BROKEN');
    const r = run(f);
    expect(r.status).toBe("incomplete");
    expect(r.reasons[0]).toMatch(/1 malformed or truncated log line/);
    expect(r.markdown).toMatch(/\| events\.jsonl:3 \| malformed: not valid JSON/);
  });
  it("an interrupted probe (truncated log, no probe_end, no summary.json): incomplete and labelled partial", () => {
    const f = completeProbe();
    const ev = f["events.jsonl"]!.split("\n").slice(0, 4).join("\n") + '\n{"t":"2026-12-24T10:01:30Z","kind":"c4_bl';
    const r = run({ "events.jsonl": ev, "requests.jsonl": f["requests.jsonl"]! });
    expect(r.status).toBe("incomplete");
    expect(r.reasons.join("; ")).toMatch(/probe was interrupted: no probe_end event and no summary\.json/);
    expect(r.reasons.join("; ")).toMatch(/malformed or truncated/);
    expect(r.markdown).toMatch(/events\.jsonl:5 \| truncated/);
    expect(r.markdown).toMatch(/## 4\. Arrival and enrichment \(partial: run interrupted\)/);
  });
  it("a run that ended mid-drain says observations were in progress", () => {
    const f = completeProbe();
    f["events.jsonl"] = f["events.jsonl"]!.split("\n").filter((l) => !/"kind":"(drain|probe_end)"/.test(l)).join("\n");
    const r = run(f);
    expect(r.status).toBe("incomplete");
    expect(r.markdown).toMatch(/Run ended during the drain\*\*: 1 observation\(s\) were in progress/);
  });
  it("an unreadable summary.json is reported, not ignored", () => {
    const f = completeProbe();
    f["summary.json"] = '{"data": "LIVE", ';
    const r = run(f);
    expect(r.status).toBe("incomplete");
    expect(r.markdown).toMatch(/\| summary\.json:0 \| malformed: not valid JSON/);
  });
  it("an older probe log without end markers is not presented as confirmed complete", () => {
    const r = run({
      "events.jsonl": line({ t: "x", kind: "c4_block", height: 5, enrichedWithinS: null, pushLagS: 3 }) + line({ t: "x", kind: "c4_block", height: 6, enrichedWithinS: 12.5, pushLagS: 3 }),
      "summary.json": JSON.stringify({ data: "LIVE (QMS Testnet 2)", c5: [], c7: [] }),
    });
    expect(r.markdown).toMatch(/completeness not confirmable/);
    expect(r.markdown).toMatch(/Enriched within the observation: 1\n/);
    expect(r.markdown).toMatch(/outcome not recorded \(older log format\): 1/);
    expect(r.markdown).not.toMatch(/Not enriched after all scheduled checks: 1/);
  });
  it("browser run: failed multi-tab assertions and missing end marker make it incomplete; faults are labelled simulated", () => {
    const r = run({
      "browser-events.jsonl": [
        { t: "1", kind: "multitab_assert", name: "exactly one leader", pass: true, detail: "A leader, B follower" },
        { t: "2", kind: "multitab_assert", name: "follower makes no QMS requests", pass: false, detail: "B made 3" },
        { t: "3", kind: "fault_on", target: "Blockscout REST and WebSocket", simulated: true },
      ]
        .map(line)
        .join(""),
      "browser-requests.jsonl": line({ t: "1", tab: "B", host: "testnet.qmsscan.io", path: "/api/v2/stats", status: 200 }),
    });
    expect(r.status).toBe("incomplete");
    expect(r.reasons.join("; ")).toMatch(/browser run was interrupted/);
    expect(r.reasons.join("; ")).toMatch(/1 multi-tab assertion failed/);
    expect(r.markdown).toMatch(/\| follower makes no QMS requests \| \*\*FAIL\*\* \| B made 3 \|/);
    expect(r.markdown).toMatch(/SIMULATED faults \(client-side fault injection\)/);
    expect(r.markdown).toMatch(/not upstream outages and not a real QMS network reset/);
  });
  it("an empty directory is not a complete run", () => {
    const r = run({});
    expect(r.status).toBe("incomplete");
    expect(r.reasons).toContain("no live-check logs found in this directory");
  });
});
