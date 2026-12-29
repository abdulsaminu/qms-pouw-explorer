import type { CrossCheck, PoUWBlock } from "@qms-pouw/qms-data";
import type { MismatchItem } from "../ui/states";

export const CHECK_LABEL: Record<CrossCheck["id"], string> = {
  hash_blockscout: "Block hash: RPC vs Blockscout",
  timestamp_blockscout: "Timestamp: RPC vs Blockscout",
  hash_qubo: "Block hash: RPC vs QUBO service",
  height_qubo: "Height: RPC vs QUBO service",
  parent_beacon_root_qubo: "Parent beacon root: RPC vs QUBO service",
  burnt_fees: "Burnt fees: base fee × gas used vs Blockscout",
  finality_blockscout: "Finality: RPC finalized tag vs Blockscout",
};
const OTHER_SOURCE: Record<CrossCheck["id"], string> = {
  hash_blockscout: "Blockscout",
  timestamp_blockscout: "Blockscout",
  hash_qubo: "QUBO service",
  height_qubo: "QUBO service",
  parent_beacon_root_qubo: "QUBO service",
  burnt_fees: "Blockscout",
  finality_blockscout: "Blockscout",
};

/** Hard checks that disagree, as both values with their sources. */
export function mismatchItems(b: PoUWBlock): MismatchItem[] {
  return b.checks
    .filter((c) => c.kind === "hard" && c.result === "mismatch")
    .map((c) => ({ label: CHECK_LABEL[c.id], ours: c.canonical ?? "—", theirs: c.other ?? "—", oursSource: "RPC (canonical)", theirsSource: OTHER_SOURCE[c.id] }));
}
