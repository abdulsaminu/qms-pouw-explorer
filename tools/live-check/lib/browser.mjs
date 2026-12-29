/**
 * Shared by app.mjs (which records a browser run) and analyse.mjs (which
 * judges it), so that both agree on what counts as QMS traffic and on which
 * assertions a completed run must contain.
 */

/** The browser log format: in the first event (run) and in browser-done.json. */
export const BROWSER_FORMAT = "qms-live-check/browser@2";

/** Exact hosts (URL.host: lower case, with any non-default port). */
const QMS_HOSTS = new Set(["rpc.testnet.qms.finance", "testnet.qmsscan.io"]);
/** The local stand-in plays the part of the QMS hosts, in a SYNTHETIC run only. */
const STANDIN_HOSTS = new Set(["127.0.0.1:8599"]);

/** Whether `host` is a QMS host. Compares the whole host, never a part of it. */
export function isQmsHost(host, synthetic) {
  return QMS_HOSTS.has(host) || (synthetic && STANDIN_HOSTS.has(host));
}

/** The same for a URL (http, https, ws or wss). False if it cannot be parsed. */
export function isQmsUrl(url, synthetic) {
  try {
    const u = new URL(url);
    return ["http:", "https:", "ws:", "wss:"].includes(u.protocol) && isQmsHost(u.host, synthetic);
  } catch {
    return false;
  }
}

/** Every assertion a completed run records. app.mjs refuses to record one that is not listed. */
export const EXPECTED_ASSERTIONS = {
  multitab: [
    "exactly one leader among the two visible tabs",
    "follower sends no HTTP requests to QMS hosts (30 s)",
    "follower opens no WebSocket to QMS hosts and holds none (30 s)",
    "leader keeps polling QMS (30 s)",
    "hidden leader: the visible tab takes over within 12 s",
    "hidden leader steps down",
    "hidden tab sends no HTTP requests to QMS hosts (20 s)",
    "hidden tab opens no WebSocket to QMS hosts and holds none (20 s)",
    "new leader polls QMS (20 s)",
    "after A is visible again: exactly one leader",
    "leader closed: the remaining tab takes over within 12 s",
  ],
  /** Multi-tab, but not checked on the stand-in, which has no WebSocket. */
  multitabLiveOnly: ["leader holds the QMS WebSocket"],
  check8: [
    "Blockscout shown unavailable after fault injection (45 s)",
    "Blockscout shown responding again after the fault is removed (60 s)",
    "RPC shown unavailable after fault injection (45 s)",
    "RPC shown responding again after the fault is removed (60 s)",
    "simulated genesis-hash change shows the network-reset notice (30 s)",
    "the notice clears after the original RPC response is restored (30 s)",
  ],
};

/** The assertions required of a run, as { group, name }. */
export function expectedAssertions(synthetic) {
  const e = EXPECTED_ASSERTIONS;
  return [
    ...[...e.multitab, ...(synthetic ? [] : e.multitabLiveOnly)].map((name) => ({ group: "multitab", name })),
    ...e.check8.map((name) => ({ group: "check8", name })),
  ];
}

/**
 * Problems with a parsed browser-done.json (current format) as evidence that
 * the run ended: its structure, then its assertion results against the ones
 * recorded in browser-events.jsonl ({ group, name, pass }), one by one, then
 * both against the assertions a completed run must contain, no fewer and no
 * others. Empty: no problems.
 */
export function browserDoneProblems(done, format, recorded, synthetic) {
  if (done === null || typeof done !== "object" || Array.isArray(done)) return ["browser-done.json is not an object"];
  const problems = [];
  if (done.format !== format) problems.push(`browser-done.json has format ${done.format ?? "none"}, expected ${format}`);
  if (typeof done.endedAt !== "string" || Number.isNaN(Date.parse(done.endedAt))) problems.push("browser-done.json has no valid endedAt");
  if (!Array.isArray(done.assertions) || !done.assertions.length) return [...problems, "browser-done.json has no assertion results"];
  const valid = (a) => a !== null && typeof a === "object" && (a.group === "multitab" || a.group === "check8") && typeof a.name === "string" && a.name.trim() !== "" && typeof a.pass === "boolean";
  const bad = done.assertions.filter((a) => !valid(a)).length;
  if (bad) return [...problems, `browser-done.json has ${bad} malformed assertion result(s)`];
  const badEvents = recorded.filter((a) => !valid(a)).length;
  if (badEvents) return [...problems, `browser-events.jsonl has ${badEvents} malformed assertion result(s)`];

  const key = (a) => `${a.group}: ${a.name}`;
  const byKey = (list, where) => {
    const m = new Map();
    for (const a of list) {
      if (m.has(key(a))) problems.push(`"${key(a)}" is recorded more than once in ${where}`);
      m.set(key(a), a.pass);
    }
    return m;
  };
  const inDone = byKey(done.assertions, "browser-done.json");
  const inEvents = byKey(recorded, "browser-events.jsonl");
  for (const [k, pass] of inDone) {
    if (!inEvents.has(k)) problems.push(`"${k}" is in browser-done.json but not in browser-events.jsonl`);
    else if (inEvents.get(k) !== pass) problems.push(`"${k}" ${pass ? "passed" : "failed"} in browser-done.json but ${pass ? "failed" : "passed"} in browser-events.jsonl`);
  }
  for (const k of inEvents.keys()) if (!inDone.has(k)) problems.push(`"${k}" is in browser-events.jsonl but not in browser-done.json`);
  const expected = new Set(expectedAssertions(synthetic).map(key));
  for (const k of new Set([...inDone.keys(), ...inEvents.keys()])) if (!expected.has(k)) problems.push(`"${k}" is not an expected assertion`);
  for (const k of expected) if (!inDone.has(k) && !inEvents.has(k)) problems.push(`expected assertion "${k}" was not recorded`);
  return problems;
}
