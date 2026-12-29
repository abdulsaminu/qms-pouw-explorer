/**
 * Evidence labels: how this explorer knows what it shows. There are exactly
 * four. None of them says that a value is a QMS protocol rule.
 */
export type Evidence = "observed" | "calculated" | "unavailable" | "unverified";

export const EVIDENCE: Record<Evidence, { glyph: string; word: string; full: string }> = {
  observed: { glyph: "◇", word: "Observed", full: "Observed: reported by a QMS data source; shown as reported" },
  calculated: { glyph: "ƒ", word: "Calculated", full: "Calculated: worked out by this explorer from reported data" },
  unavailable: { glyph: "–", word: "Unavailable", full: "Unavailable: no source reports it, or the source did not answer" },
  unverified: { glyph: "?", word: "Unverified", full: "Unverified: shown as reported; this explorer has not checked it or confirmed what it means" },
};

export interface Provenance {
  /** e.g. "Blockscout", "RPC", "QUBO service (via proxy)", "This explorer" */
  source: string;
  /** e.g. "GET /api/v2/blocks/{n}" */
  endpoint: string;
  field: string;
  evidence: Evidence;
  fetchedMs?: number | null;
  note?: string;
}

export const PLACEHOLDER_NOTE = "Testnet 2 reward values are placeholder testing parameters and carry no monetary value.";
export const PENDING_NOTE = "QMS adds mining data 5–50 s after a block appears.";
