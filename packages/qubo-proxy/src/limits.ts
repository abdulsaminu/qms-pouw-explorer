export type Now = () => number;

/** Synchronous token bucket on an injectable clock. */
export class Bucket {
  private tokens: number;
  private last: number;
  constructor(
    private readonly ratePerMs: number,
    private readonly burst: number,
    private readonly now: Now,
  ) {
    this.tokens = burst;
    this.last = now();
  }
  private refill() {
    const t = this.now();
    this.tokens = Math.min(this.burst, this.tokens + (t - this.last) * this.ratePerMs);
    this.last = t;
  }
  /** Takes a token if one is available. */
  tryTake(): boolean {
    this.refill();
    if (this.tokens >= 1) {
      this.tokens -= 1;
      return true;
    }
    return false;
  }
  /** Milliseconds until the next token. */
  msUntilToken(): number {
    this.refill();
    return this.tokens >= 1 ? 0 : Math.ceil((1 - this.tokens) / this.ratePerMs);
  }
}

/** Bounded LRU map (Map keeps insertion order). */
export class Lru<K, V> {
  private m = new Map<K, V>();
  constructor(private readonly max: number) {}
  get(k: K): V | undefined {
    const v = this.m.get(k);
    if (v !== undefined) {
      this.m.delete(k);
      this.m.set(k, v);
    }
    return v;
  }
  set(k: K, v: V): void {
    this.m.delete(k);
    this.m.set(k, v);
    while (this.m.size > this.max) this.m.delete(this.m.keys().next().value as K);
  }
  get size(): number {
    return this.m.size;
  }
}

/** Per-client token buckets, least recently seen clients dropped beyond `max`. */
export class ClientLimiter {
  private readonly buckets: Lru<string, Bucket>;
  constructor(
    private readonly perMinute: number,
    private readonly burst: number,
    max: number,
    private readonly now: Now,
  ) {
    this.buckets = new Lru(max);
  }
  /** Returns 0 when allowed, otherwise the milliseconds to wait. */
  check(client: string): number {
    let b = this.buckets.get(client);
    if (!b) {
      b = new Bucket(this.perMinute / 60_000, this.burst, this.now);
      this.buckets.set(client, b);
    }
    return b.tryTake() ? 0 : Math.max(1, b.msUntilToken());
  }
  get tracked(): number {
    return this.buckets.size;
  }
}

export class QueueFullError extends Error {
  override readonly name = "QueueFullError";
}

/**
 * Counting semaphore with a bounded FIFO queue and a per-waiter deadline.
 * `acquire` resolves to a release function (idempotent).
 */
export class Semaphore {
  private active = 0;
  private waiters: { resolve: (r: () => void) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }[] = [];

  constructor(
    readonly limit: number,
    readonly maxQueue: number,
  ) {}

  get inUse(): number {
    return this.active;
  }
  get queued(): number {
    return this.waiters.length;
  }

  acquire(waitMs: number, signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) return Promise.reject(new DOMException("aborted", "AbortError"));
    if (this.active < this.limit) {
      this.active++;
      return Promise.resolve(this.releaser());
    }
    if (this.waiters.length >= this.maxQueue) return Promise.reject(new QueueFullError("queue full"));
    return new Promise((resolve, reject) => {
      const w = {
        resolve,
        reject,
        timer: setTimeout(() => {
          this.drop(w);
          reject(new QueueFullError("timed out waiting for a slot"));
        }, waitMs),
      };
      signal?.addEventListener(
        "abort",
        () => {
          if (this.drop(w)) reject(new DOMException("aborted", "AbortError"));
        },
        { once: true },
      );
      this.waiters.push(w);
    });
  }

  private drop(w: (typeof this.waiters)[number]): boolean {
    const i = this.waiters.indexOf(w);
    if (i < 0) return false;
    this.waiters.splice(i, 1);
    clearTimeout(w.timer);
    return true;
  }

  private releaser(): () => void {
    let done = false;
    return () => {
      if (done) return;
      done = true;
      const next = this.waiters.shift();
      if (next) {
        clearTimeout(next.timer);
        next.resolve(this.releaser()); // slot handed over; active unchanged
      } else this.active--;
    };
  }
}
