/**
 * Typed errors. Every failure names its source and endpoint so the UI can
 * show "Unavailable" with the right source, and monitoring can record it.
 */
export type DataSource = "rpc" | "blockscout" | "blockscout-socket" | "qubo";

export type QmsDataErrorKind =
  | "network" // no response (offline, DNS, CORS, timeout)
  | "http" // a non-success status other than the cases below
  | "rate_limited" // 429; retryAfterMs says when to try again
  | "not_found" // 404, or an RPC null result for a requested block
  | "schema" // response did not match the expected shape
  | "rpc" // JSON-RPC error object
  | "chain_mismatch" // wrong chain id or genesis hash
  | "aborted";

export class QmsDataError extends Error {
  override readonly name = "QmsDataError";
  constructor(
    readonly kind: QmsDataErrorKind,
    readonly source: DataSource,
    readonly endpoint: string,
    message: string,
    readonly extra: {
      status?: number;
      retryAfterMs?: number;
      rpcCode?: number;
      issues?: readonly { path: string; message: string }[];
      expected?: string;
      actual?: string;
      cause?: unknown;
    } = {},
  ) {
    super(message);
  }

  /** Whether trying again later can help. */
  get retryable(): boolean {
    return this.kind === "network" || this.kind === "rate_limited" || (this.kind === "http" && (this.extra.status ?? 0) >= 500);
  }
}

export const isQmsDataError = (e: unknown): e is QmsDataError => e instanceof QmsDataError;

/** A response carried fields the schema does not know. Reported, never fatal. */
export interface DriftReport {
  source: DataSource;
  endpoint: string;
  /** Dotted paths, e.g. "body.new_field" or "items[].new_field". */
  unknownKeys: string[];
}
export type DriftHandler = (r: DriftReport) => void;
