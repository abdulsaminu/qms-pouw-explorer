/**
 * Evidence classes (Phase 3, section 1). Every claim that is not a protocol
 * rule carries one, so a reader can tell a QMS rule from an observation or
 * from this explorer's own analysis.
 */
export type Evidence = "protocol" | "observed" | "analysis" | "unconfirmed";

export const EVIDENCE: Record<Evidence, { glyph: string; word: string; full: string }> = {
  protocol: { glyph: "◆", word: "Protocol", full: "Protocol rule: documented by QMS or enforced by the chain" },
  observed: { glyph: "◇", word: "Observed", full: "Observed: reported by a QMS data source; not a documented rule" },
  analysis: { glyph: "ƒ", word: "Analysis", full: "Explorer analysis: calculated by this explorer from reported data" },
  unconfirmed: { glyph: "?", word: "Unconfirmed", full: "Unconfirmed: meaning not established from QMS documentation" },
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
