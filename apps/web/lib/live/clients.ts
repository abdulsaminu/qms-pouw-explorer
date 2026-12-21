"use client";
import { createBlockscoutClient, createQuboClient, createRpcClient, isQmsDataError } from "@qms-pouw/qms-data";
import { NETWORK } from "../network";
import { useLive, type SourceKey } from "./store";

/** One set of browser clients per tab, so the Blockscout token bucket is shared. */
export const rpc = createRpcClient(NETWORK);
export const blockscout = createBlockscoutClient(NETWORK);
export const qubo = createQuboClient(NETWORK);

/** Runs a call and records the source's health for the status strip. */
export async function tracked<T>(source: SourceKey, fn: () => Promise<T>): Promise<T> {
  try {
    const v = await fn();
    useLive.getState().ok(source);
    return v;
  } catch (e) {
    // A 404 is an answer, not an outage.
    if (!(isQmsDataError(e) && (e.kind === "not_found" || e.kind === "aborted"))) useLive.getState().fail(source, describeError(e));
    throw e;
  }
}

export function describeError(e: unknown): string {
  if (isQmsDataError(e)) {
    const src = e.source === "rpc" ? "RPC" : e.source === "qubo" ? "QUBO service" : "Blockscout";
    switch (e.kind) {
      case "network":
        return `${src} not responding`;
      case "rate_limited":
        return `${src} rate limit reached`;
      case "not_found":
        return "Not found";
      case "schema":
        return `${src} returned an unexpected response`;
      case "chain_mismatch":
        return "Network mismatch";
      case "http":
        return `${src} error ${e.extra.status ?? ""}`.trim();
      default:
        return `${src} error`;
    }
  }
  return e instanceof Error ? e.message : "Unknown error";
}
