import { describe, expect, it } from "vitest";
import { connectBlockSocket, QMS_TESTNET_2, type SocketLike, type SocketStatus } from "../src/index.js";

class FakeSocket implements SocketLike {
  readyState = 0;
  onopen: SocketLike["onopen"] = null;
  onclose: SocketLike["onclose"] = null;
  onerror: SocketLike["onerror"] = null;
  onmessage: SocketLike["onmessage"] = null;
  sent: unknown[][] = [];
  constructor(readonly url: string) {}
  send(d: string) {
    this.sent.push(JSON.parse(d) as unknown[]);
  }
  close() {
    this.readyState = 3;
    this.onclose?.({});
  }
  open() {
    this.readyState = 1;
    this.onopen?.({});
  }
  push(frame: unknown[]) {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }
}

function fakeTimers() {
  const timeouts: { fn: () => void; ms: number }[] = [];
  const intervals: { fn: () => void; ms: number }[] = [];
  return {
    timeouts,
    intervals,
    timers: {
      setTimeout: (fn: () => void, ms: number) => timeouts.push({ fn, ms }),
      clearTimeout: () => {},
      setInterval: (fn: () => void, ms: number) => intervals.push({ fn, ms }),
      clearInterval: () => {},
    },
  };
}

describe("Blockscout block socket (push trigger)", () => {
  it("joins blocks:new_block, signals new heights, heartbeats, reconnects with back-off", () => {
    const sockets: FakeSocket[] = [];
    const seen: number[] = [];
    const status: SocketStatus[] = [];
    const t = fakeTimers();
    const conn = connectBlockSocket(QMS_TESTNET_2, {
      onNewBlock: (b) => seen.push(b.height),
      onStatus: (s) => status.push(s),
      socketFactory: (u) => {
        const s = new FakeSocket(u);
        sockets.push(s);
        return s;
      },
      timers: t.timers,
    });
    const s0 = sockets[0]!;
    expect(s0.url).toBe("wss://testnet.qmsscan.io/socket/v2/websocket?vsn=2.0.0");
    s0.open();
    expect(s0.sent[0]).toEqual(["1", "1", "blocks:new_block", "phx_join", {}]);
    s0.push(["1", "1", "blocks:new_block", "phx_reply", { status: "ok", response: {} }]);
    expect(conn.status).toBe("open");

    // Payload keys as recorded in Phase 1: { block, average_block_time }
    s0.push([null, null, "blocks:new_block", "new_block", { block: { height: 179972, hash: "0xAB", difficulty: "0" }, average_block_time: 9800 }]);
    s0.push([null, null, "blocks:new_block", "new_block", { block: { height: "bad" } }]);
    s0.onmessage?.({ data: "not json" });
    expect(seen).toEqual([179972]);

    expect(t.intervals[0]!.ms).toBe(30_000);
    t.intervals[0]!.fn();
    expect(s0.sent.at(-1)!.slice(2)).toEqual(["phoenix", "heartbeat", {}]);

    s0.close();
    expect(conn.status).toBe("closed");
    expect(t.timeouts.map((x) => x.ms)).toEqual([1_000]);
    t.timeouts[0]!.fn();
    sockets[1]!.close(); // fails before opening: back-off doubles
    expect(t.timeouts.map((x) => x.ms)).toEqual([1_000, 2_000]);

    conn.close();
    expect(status).toEqual(["connecting", "open", "closed", "connecting", "closed"]);
  });
});
