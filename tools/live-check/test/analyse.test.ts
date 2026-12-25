import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseJsonl } from "../lib/jsonl.mjs";
import { analyse } from "../analyse.mjs";

const line = (o: object) => JSON.stringify(o) + "\n";
const jsonl = (rows: object[]) => rows.map(line).join("");
function write(files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), "livecheck-"));
  for (const [f, s] of Object.entries(files)) writeFileSync(join(dir, f), s);
  return dir;
}
const run = (files: Record<string, string>) => analyse(write(files));
const FORMAT = "qms-live-check/probe@3";

type Ev = { t: string; kind: string; [k: string]: unknown };
/** A complete probe run in the current format (probe@3). `edit` adjusts the events and summary. */
function probeRun(edit: (x: { ev: Ev[]; summary: Record<string, any> }) => void = () => {}) {
  const ev: Ev[] = [
    { t: "2026-12-24T10:00:00Z", kind: "run_start", format: FORMAT, data: "SYNTHETIC (local stand-in)", minutes: 3 },
    { t: "2026-12-24T10:00:00Z", kind: "c1_rpc_identity", chainId: 19480 },
    { t: "2026-12-24T10:00:10Z", kind: "c7_sample", ok: true },
    { t: "2026-12-24T10:00:20Z", kind: "window_start", minutes: 3 },
    { t: "2026-12-24T10:00:21Z", kind: "c3_socket_status", status: "open" },
    { t: "2026-12-24T10:00:22Z", kind: "c3_push", height: 100 },
    { t: "2026-12-24T10:01:00Z", kind: "c4_block", height: 100, source: "push", outcome: "enriched", checksDone: 2, checksPlanned: 5, seenLagS: 3.1, enrichedWithinS: 18.2, lastPendingS: 8.1, hashAgree: true },
    { t: "2026-12-24T10:02:00Z", kind: "c4_block", height: 101, source: "poll", outcome: "not_enriched", checksDone: 5, checksPlanned: 5, seenLagS: 4, enrichedWithinS: null, lastPendingS: 94, hashAgree: true },
    { t: "2026-12-24T10:03:20Z", kind: "window_end", inFlight: 1, queued: 0, measuredMs: 180000 },
    { t: "2026-12-24T10:04:00Z", kind: "drain", timedOut: false, waitedMs: 40000, graceMs: 105000, abandoned: 0 },
    { t: "2026-12-24T10:04:01Z", kind: "probe_end", format: FORMAT },
  ];
  const summary: Record<string, any> = {
    format: FORMAT,
    data: "SYNTHETIC (local stand-in)",
    startedAt: "2026-12-24T10:00:00Z",
    endedAt: "2026-12-24T10:04:01Z",
    minutes: 3,
    window: { requestedMs: 180000, startedAt: "2026-12-24T10:00:20Z", endedAt: "2026-12-24T10:03:20Z", measuredMs: 180000 },
    c3: { socket: [], frames: 3, push: { offered: 1, completed: 1, abandoned: 0, droppedQueueFull: 0, droppedAtClose: 0, duplicates: 2 }, poll: { offered: 1, completed: 1, abandoned: 0, droppedQueueFull: 0, droppedAtClose: 0, duplicates: 0 } },
    c4: { outcomes: { enriched: 1, not_enriched: 1, incomplete: 0 }, stats: { droppedQueueFull: [], droppedAtClose: [], abandoned: 0, afterClose: 2 } },
    c5: [{ head: 102, rpcFinalized: 100 }],
    c7: [],
    c7Sample: { requestUrl: "http://127.0.0.1:8599/api/v2/blocks?type=block&block_number=101", finalized: 100, top: 100, bottom: 51, count: 50, ok: true, problems: [], notes: [] },
  };
  const x = { ev, summary };
  edit(x);
  return { "events.jsonl": jsonl(x.ev), "requests.jsonl": line({ t: "2026-12-24T10:00:00Z", url: "http://127.0.0.1:8599/rpc", status: 200, ms: 3 }), "summary.json": JSON.stringify(x.summary) };
}
const without = (kinds: string[]) => (x: { ev: Ev[] }) => {
  x.ev = x.ev.filter((e) => !kinds.includes(e.kind));
};
/** A genuine probe@1 log (e92e5c1 and earlier): c4 is an array, no format, no end markers. */
function legacyRun() {
  return {
    "events.jsonl": jsonl([
      { t: "2026-12-23T20:10:39Z", kind: "c1_rpc_identity", chainId: 19480 },
      { t: "2026-12-23T20:10:40Z", kind: "c3_socket_status", status: "open" },
      { t: "2026-12-23T20:11:00Z", kind: "c4_block", height: 5, enrichedWithinS: null, pushLagS: 3 },
      { t: "2026-12-23T20:11:10Z", kind: "c4_block", height: 6, enrichedWithinS: 12.5, pushLagS: 3 },
    ]),
    "summary.json": JSON.stringify({ data: "LIVE (QMS Testnet 2)", c1: { chainId: 19480 }, c3: { socket: [], pushes: 12 }, c4: [{ height: 5 }, { height: 6 }], c5: [], c7: [] }),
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

describe("analyse(): run status and coverage", () => {
  it("a complete run: status complete; run ended and coverage complete are reported separately", () => {
    const r = run(probeRun());
    expect(r.status).toBe("complete");
    expect(r.runEnded.probe).toBe(true);
    expect(r.coverage).toBe("complete");
    expect(r.markdown).toMatch(/\*\*Status: complete\.\*\*/);
    expect(r.markdown).toMatch(/Probe run: ended normally/);
    expect(r.markdown).toMatch(/Measurement coverage: complete/);
    expect(r.markdown).toMatch(/Enriched within the observation: 1\n/);
    expect(r.markdown).toMatch(/Not enriched after all scheduled checks: 1\n/);
    expect(r.markdown).toMatch(/Enriched by \(upper bound, enriched blocks only\): median 18\.2 s/);
  });
  it("arrivals after the window closed are reported but are not a coverage gap", () => {
    const r = run(probeRun());
    expect(r.markdown).toMatch(/Arrivals after the window closed \(outside the window, not a coverage gap\): 2/);
    expect(r.status).toBe("complete");
  });
  it("blocks dropped because the queue was full: run ended normally, but the measurement is incomplete", () => {
    const r = run(probeRun(({ summary }) => (summary.c4.stats.droppedQueueFull = [{ height: 103, at: 1, source: "push" }])));
    expect(r.runEnded.probe).toBe(true);
    expect(r.coverage).toBe("incomplete");
    expect(r.status).toBe("incomplete");
    expect(r.markdown).toMatch(/Probe run: ended normally/);
    expect(r.markdown).toMatch(/Measurement coverage: \*\*incomplete\*\*: 1 block\(s\) dropped because the queue was full/);
  });
  it("blocks queued but not started by the deadline: the measurement is incomplete", () => {
    const r = run(probeRun(({ summary }) => (summary.c4.stats.droppedAtClose = [{ height: 104, at: 1, source: "poll" }, { height: 105, at: 2, source: "poll" }])));
    expect(r.status).toBe("incomplete");
    expect(r.reasons.join()).toMatch(/2 block\(s\) queued but not started by the deadline/);
  });
  it("incomplete or abandoned observations make the measurement incomplete", () => {
    const r = run(
      probeRun(({ summary }) => {
        summary.c4.outcomes.incomplete = 3;
        summary.c4.stats.abandoned = 1;
      }),
    );
    expect(r.status).toBe("incomplete");
    expect(r.reasons.join()).toMatch(/1 observation\(s\) abandoned at the drain limit; 2 observation\(s\) incomplete/);
  });
  it("a window shorter than requested makes the measurement incomplete", () => {
    const r = run(probeRun(({ summary }) => (summary.window.measuredMs = 150000)));
    expect(r.status).toBe("incomplete");
    expect(r.reasons.join()).toMatch(/observation window 150\.0 s, 30\.0 s shorter than requested/);
  });
  it("a rewards sample page outside the intended heights makes the measurement incomplete", () => {
    const r = run(probeRun(({ summary }) => (summary.c7Sample = { ...summary.c7Sample, ok: false, problems: ["3 height(s) above finalized 100 (e.g. 103)"] })));
    expect(r.status).toBe("incomplete");
    expect(r.markdown).toMatch(/\*\*not the intended range\*\*: 3 height\(s\) above finalized 100/);
  });
  it("push and poll counts are kept apart; frames are not presented as observations", () => {
    const r = run(probeRun());
    expect(r.markdown).toMatch(/WebSocket new_block frames received: 3/);
    expect(r.markdown).toMatch(/\| WebSocket push \| 1 \| 1 \| 0 \| 0 \| 0 \| 2 \|/);
    expect(r.markdown).toMatch(/\| Polling \(socket not open\) \| 1 \| 1 \| 0 \| 0 \| 0 \| 0 \|/);
  });
});

describe("analyse(): completion markers and older formats", () => {
  it("a genuine older (probe@1) log: unconfirmed, never complete", () => {
    const r = run(legacyRun());
    expect(r.status).toBe("unconfirmed");
    expect(r.probeFormat).toBe("probe@1 (inferred)");
    expect(r.markdown).toMatch(/Status: UNCONFIRMED \(older log format\)/);
    expect(r.markdown).toMatch(/outcome not recorded \(older log format\): 1/);
    expect(r.markdown).not.toMatch(/Not enriched after all scheduled checks: 1/);
    // Its mixed "pushes" figure is not shown as a push count.
    expect(r.markdown).toMatch(/older summary's "pushes" figure \(12\) mixes observations with drops/);
  });
  it("a current-format summary with no end markers: incomplete, not mistaken for an older log", () => {
    const r = run(probeRun(without(["window_end", "drain", "probe_end"])));
    expect(r.status).toBe("incomplete");
    expect(r.reasons.join()).toMatch(/probe was interrupted: no window_end, drain, probe_end events/);
  });
  it("a 2d45b42 (probe@2) summary with no end markers: incomplete, not mistaken for an older log", () => {
    const r = run(
      probeRun((x) => {
        delete x.summary.format;
        x.ev = x.ev.filter((e) => !["run_start", "window_start", "window_end", "drain", "probe_end", "c7_sample"].includes(e.kind));
      }),
    );
    expect(r.probeFormat).toBe("probe@2 (inferred)");
    expect(r.status).toBe("incomplete");
    expect(r.reasons.join()).toMatch(/no window_end, drain, probe_end events/);
  });
  it("a 2d45b42 (probe@2) log with its end markers: still incomplete, since its window length cannot be verified", () => {
    const r = run(
      probeRun((x) => {
        delete x.summary.format;
        delete x.summary.window;
        x.ev = x.ev.filter((e) => !["run_start", "window_start", "c7_sample"].includes(e.kind));
      }),
    );
    expect(r.probeFormat).toBe("probe@2 (inferred)");
    expect(r.runEnded.probe).toBe(true);
    expect(r.status).toBe("incomplete");
    expect(r.reasons.join()).toMatch(/window length not verifiable/);
  });
  it("a summary written successfully but the event log missing: incomplete", () => {
    const f = probeRun();
    const r = run({ "summary.json": f["summary.json"] });
    expect(r.status).toBe("incomplete");
    expect(r.reasons.join()).toMatch(/events\.jsonl is missing, so completion cannot be verified/);
    // The same for an older-shaped summary: without its event log it is not recognised as older.
    expect(run({ "summary.json": legacyRun()["summary.json"] }).status).toBe("incomplete");
  });
  it("a summary written but the event log cut off before its end markers: incomplete", () => {
    const r = run(probeRun((x) => (x.ev = x.ev.slice(0, 6))));
    expect(r.status).toBe("incomplete");
    expect(r.reasons.join()).toMatch(/no window_end, drain, probe_end events/);
  });
  it("no verifiable completion marker (unrecognised summary, no markers): incomplete", () => {
    const r = run({ "events.jsonl": jsonl([{ t: "x", kind: "c1_rpc_identity" }]), "summary.json": JSON.stringify({ data: "LIVE", c5: [] }) });
    expect(r.status).toBe("incomplete");
    expect(r.reasons.join()).toMatch(/log format not recognised and no verifiable completion marker/);
  });
  it("a malformed line: incomplete, with file and line number in the report", () => {
    const f = probeRun();
    f["events.jsonl"] = f["events.jsonl"].replace('{"t":"2026-12-24T10:00:22Z"', '{"t":"2026-12-24T10:00:22Z" BROKEN');
    const r = run(f);
    expect(r.status).toBe("incomplete");
    expect(r.reasons[0]).toMatch(/1 malformed or truncated log line/);
    expect(r.markdown).toMatch(/\| events\.jsonl:6 \| malformed: not valid JSON/);
  });
  it("an interrupted probe (truncated log, no end markers, no summary.json): incomplete and labelled partial", () => {
    const f = probeRun();
    const ev = f["events.jsonl"].split("\n").slice(0, 6).join("\n") + '\n{"t":"2026-12-24T10:01:30Z","kind":"c4_bl';
    const r = run({ "events.jsonl": ev, "requests.jsonl": f["requests.jsonl"] });
    expect(r.status).toBe("incomplete");
    expect(r.reasons.join("; ")).toMatch(/probe was interrupted: no window_end, drain, probe_end events/);
    expect(r.reasons.join("; ")).toMatch(/summary\.json is missing or unreadable/);
    expect(r.markdown).toMatch(/events\.jsonl:7 \| truncated/);
    expect(r.markdown).toMatch(/## 4\. Arrival and enrichment \(partial: run interrupted\)/);
  });
  it("a run that ended mid-drain says observations were in progress", () => {
    const r = run(probeRun(without(["drain", "probe_end"])));
    expect(r.status).toBe("incomplete");
    expect(r.markdown).toMatch(/Run ended during the drain\*\*: 1 observation\(s\) were in progress/);
  });
  it("an unreadable summary.json is reported, not ignored", () => {
    const f = probeRun();
    f["summary.json"] = '{"data": "LIVE", ';
    const r = run(f);
    expect(r.status).toBe("incomplete");
    expect(r.markdown).toMatch(/\| summary\.json:0 \| malformed: not valid JSON/);
  });
  it("the exit code agrees with the status: 0 complete, 2 incomplete, 3 unconfirmed", () => {
    const cli = (files: Record<string, string>) => spawnSync(process.execPath, [resolve(__dirname, "../analyse.mjs"), write(files)], { encoding: "utf8" }).status;
    expect(cli(probeRun())).toBe(0);
    expect(cli(probeRun(without(["probe_end"])))).toBe(2);
    expect(cli(legacyRun())).toBe(3);
  });
});

describe("analyse(): browser run", () => {
  const browser = (rows: object[], done: object | null, reqs: object[] = []) => ({
    "browser-events.jsonl": jsonl([{ t: "0", kind: "run", format: "qms-live-check/browser@2", data: "SYNTHETIC" }, ...rows]),
    "browser-requests.jsonl": jsonl(reqs),
    ...(done ? { "browser-done.json": JSON.stringify({ format: "qms-live-check/browser@2", ...done }) } : {}),
  });
  const mt = (name: string, pass: boolean, detail = "") => ({ t: "1", kind: "multitab_assert", name, pass, detail });
  const c8 = (name: string, pass: boolean, detail = "") => ({ t: "2", kind: "check8_assert", name, pass, detail });

  it("a failed check 8 assertion: status failed, shown in the check 8 table", () => {
    const rows = [mt("exactly one leader", true), c8("RPC becomes unavailable after fault injection", false, "not marked unavailable within 45 s"), { t: "3", kind: "fault_on", target: "RPC", simulated: true }];
    const r = run(browser(rows, { assertions: [{ pass: true }, { pass: false }] }));
    expect(r.status).toBe("failed");
    expect(r.reasons.join()).toMatch(/1 browser assertion failed \(check 8\)/);
    expect(r.markdown).toMatch(/Status: FAILED/);
    expect(r.markdown).toMatch(/\| RPC becomes unavailable after fault injection \| \*\*FAIL\*\* \| not marked unavailable within 45 s \|/);
    expect(r.markdown).toMatch(/not upstream outages and not a real QMS network reset/);
  });
  it("a current-format run with no check 8 assertions recorded: incomplete", () => {
    const r = run(browser([mt("exactly one leader", true)], { assertions: [{ pass: true }] }));
    expect(r.status).toBe("incomplete");
    expect(r.reasons.join()).toMatch(/no check 8 assertions recorded/);
  });
  it("failed multi-tab assertions and a missing end marker: failed, and the interruption is reported", () => {
    const r = run(browser([mt("exactly one leader", true), mt("follower opens no WebSocket to QMS hosts (30 s)", false, "B opened 1")], null));
    expect(r.status).toBe("failed");
    expect(r.reasons.join("; ")).toMatch(/browser run was interrupted/);
    expect(r.markdown).toMatch(/\| follower opens no WebSocket to QMS hosts \(30 s\) \| \*\*FAIL\*\* \| B opened 1 \|/);
  });
  it("reports HTTP requests and WebSocket connections per tab separately", () => {
    const rows = [mt("x", true), c8("y", true), { t: "4", kind: "websocket_open", tab: "B", url: "wss://testnet.qmsscan.io/socket/v2/websocket", qms: true }, { t: "5", kind: "websocket_close", tab: "B", frames: 4 }];
    const r = run(browser(rows, { assertions: [] }, [{ t: "1", tab: "A", host: "testnet.qmsscan.io", path: "/api/v2/stats", status: 200 }]));
    expect(r.markdown).toMatch(/\| A \| 1 \| 0 \| 0 \|/);
    expect(r.markdown).toMatch(/\| B \| 0 \| 1 \| 4 \|/);
  });
  it("an empty directory is not a complete run", () => {
    const r = run({});
    expect(r.status).toBe("incomplete");
    expect(r.reasons).toContain("no live-check logs found in this directory");
  });
});
