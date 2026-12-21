import type { NetworkConfig } from "../config.js";

/** Minimal WebSocket surface used here (browser WebSocket and Node 22's global both fit). */
export interface SocketLike {
  readyState: number;
  onopen: ((ev: unknown) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  send(data: string): void;
  close(code?: number): void;
}
export type SocketFactory = (url: string) => SocketLike;

export type SocketStatus = "connecting" | "open" | "closed";

export interface NewBlockSignal {
  height: number;
  hash: string | null;
}

export interface BlockSocketOptions {
  /** Called for each pushed block. The payload is treated as unenriched: fetch the block to read it. */
  onNewBlock: (b: NewBlockSignal) => void;
  onStatus?: (s: SocketStatus) => void;
  socketFactory?: SocketFactory;
  /** Default 30 s (Phoenix default). */
  heartbeatMs?: number;
  /** Reconnect back-off: 1 s, doubling, capped at 30 s. */
  minBackoffMs?: number;
  maxBackoffMs?: number;
  timers?: {
    setTimeout: (fn: () => void, ms: number) => unknown;
    clearTimeout: (h: unknown) => void;
    setInterval: (fn: () => void, ms: number) => unknown;
    clearInterval: (h: unknown) => void;
  };
}

const TOPIC = "blocks:new_block";

/**
 * Push trigger from Blockscout's Phoenix channel (serializer v2: frames are
 * [join_ref, ref, topic, event, payload]). Only a trigger: pushed blocks
 * arrive before PoUW enrichment. If the socket is down, callers fall back to
 * polling; `status` says which applies.
 */
export function connectBlockSocket(cfg: NetworkConfig, o: BlockSocketOptions) {
  const factory: SocketFactory = o.socketFactory ?? ((u) => new WebSocket(u) as unknown as SocketLike);
  const t = o.timers ?? {
    setTimeout: (f: () => void, ms: number) => setTimeout(f, ms),
    clearTimeout: (h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>),
    setInterval: (f: () => void, ms: number) => setInterval(f, ms),
    clearInterval: (h: unknown) => clearInterval(h as ReturnType<typeof setInterval>),
  };
  const minB = o.minBackoffMs ?? 1_000;
  const maxB = o.maxBackoffMs ?? 30_000;
  let ws: SocketLike | null = null;
  let ref = 0;
  let joinRef = "";
  let backoff = minB;
  let heartbeat: unknown = null;
  let reconnect: unknown = null;
  let stopped = false;
  let status: SocketStatus = "closed";

  const setStatus = (s: SocketStatus) => {
    if (s !== status) {
      status = s;
      o.onStatus?.(s);
    }
  };
  const send = (topic: string, event: string, payload: unknown, jr: string | null = null) => {
    ws?.send(JSON.stringify([jr, String(++ref), topic, event, payload]));
  };

  function open() {
    if (stopped) return;
    setStatus("connecting");
    let sock: SocketLike;
    try {
      sock = factory(cfg.blockscoutSocketUrl);
    } catch {
      return schedule();
    }
    ws = sock;
    sock.onopen = () => {
      joinRef = String(ref + 1);
      send(TOPIC, "phx_join", {}, joinRef);
      heartbeat = t.setInterval(() => send("phoenix", "heartbeat", {}), o.heartbeatMs ?? 30_000);
    };
    sock.onmessage = (ev) => {
      let frame: unknown;
      try {
        frame = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      if (!Array.isArray(frame) || frame.length < 5) return;
      const [, , topic, event, payload] = frame as [unknown, unknown, string, string, Record<string, unknown>];
      if (topic === TOPIC && event === "phx_reply" && (payload as { status?: string }).status === "ok") {
        backoff = minB;
        setStatus("open");
      } else if (topic === TOPIC && event === "new_block") {
        const blk = (payload?.block ?? {}) as { height?: unknown; hash?: unknown };
        const height = Number(blk.height);
        if (Number.isSafeInteger(height) && height >= 0) o.onNewBlock({ height, hash: typeof blk.hash === "string" ? blk.hash.toLowerCase() : null });
      } else if (topic === TOPIC && (event === "phx_error" || event === "phx_close")) {
        sock.close();
      }
    };
    sock.onerror = () => {};
    sock.onclose = () => {
      if (heartbeat != null) t.clearInterval(heartbeat);
      heartbeat = null;
      ws = null;
      setStatus("closed");
      schedule();
    };
  }

  function schedule() {
    if (stopped || reconnect != null) return;
    const wait = backoff;
    backoff = Math.min(maxB, backoff * 2);
    reconnect = t.setTimeout(() => {
      reconnect = null;
      open();
    }, wait);
  }

  open();
  return {
    get status() {
      return status;
    },
    close() {
      stopped = true;
      if (reconnect != null) t.clearTimeout(reconnect);
      if (heartbeat != null) t.clearInterval(heartbeat);
      ws?.close(1000);
      setStatus("closed");
    },
  };
}
