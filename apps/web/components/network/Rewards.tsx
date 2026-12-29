"use client";
import { useQueries } from "@tanstack/react-query";
import { useMemo } from "react";
import { reconcileWithdrawals, type BlockHeader } from "@qms-pouw/qms-data";
import { useWindowBlocks } from "@/hooks/useNetwork";
import { useHealth } from "@/hooks/hydration";
import { useNow } from "@/lib/clock";
import { PLACEHOLDER_NOTE, type Provenance } from "@/lib/evidence";
import { formatAmount, formatDuration, formatHeight, formatInteger, formatPercent } from "@/lib/format";
import { rpc, tracked } from "@/lib/live/clients";
import { useLive } from "@/lib/live/store";
import { CADENCE } from "@/lib/network";
import { basisPoints, finalizedRewards, rewardTotals, type FinalizedReward } from "@/lib/rewards";
import { Amount, EvidenceChip, Height, PlaceholderBadge, Prov } from "../ui/primitives";
import { Field, Notice, Panel } from "../ui/layout";
import { LoadingBlock, Unavailable } from "../ui/states";
import { NetworkPage } from "./NetworkPage";

const MATCHED = 10;
/** The window refreshes with every new block (about 10 s); a minute without one is worth saying. */
const STALE_MS = 60_000;

const from = (field: string, fetchedMs: number | null): Provenance => ({
  source: "Blockscout (QMS fork)",
  endpoint: "GET /api/v2/blocks",
  field,
  evidence: "calculated",
  fetchedMs,
  note: "Added up here over the blocks named above.",
});

/** Block N+1 for each block N. Finalized blocks do not change, so each is read once. */
function useNextHeaders(list: readonly FinalizedReward[]) {
  return useQueries({
    queries: list.map(({ block }) => ({
      queryKey: ["rpc", "block", block.height + 1, "header"],
      queryFn: () => tracked("rpc", () => rpc.header(block.height + 1)),
      staleTime: Infinity,
    })),
  });
}

function WithdrawalMatch({ x, next, failed }: { x: FinalizedReward; next: BlockHeader | undefined; failed: boolean }) {
  if (failed) return <span className="text-muted">Unavailable</span>;
  if (!next) return <span className="text-muted">Checking…</span>;
  const r = reconcileWithdrawals({ height: x.block.height, rewards: x.rewards, feeRecipient: x.block.miner }, next.withdrawals);
  if (r.result === "match") return <span>Equal</span>;
  return <span className="text-pending-fg">Differs: {formatAmount(r.actual ?? 0n)} paid</span>;
}

export function Rewards() {
  const blocks = useWindowBlocks(CADENCE.windowSize);
  const health = useHealth().blockscout;
  const lastSync = useLive((s) => s.lastSyncMs);
  const backfillDone = useLive((s) => s.backfillDone);
  const now = useNow();
  const list = useMemo(() => finalizedRewards(blocks, CADENCE.windowSize), [blocks]);
  const t = useMemo(() => rewardTotals(list), [list]);
  // Block N+1 must be finalized too, or its withdrawals could still change.
  const recent = useMemo(() => list.filter((x) => blocks.some((b) => b.finalized && b.height === x.block.height + 1)).slice(0, MATCHED), [list, blocks]);
  const next = useNextHeaders(recent);
  const age = lastSync && now ? now - lastSync : null;
  const retry = () => useLive.getState().requestRefresh();

  const shares = t
    ? [
        { label: "New block reward", v: t.newBlock, field: "reward_breakdown.miner" },
        { label: "Proof reward", v: t.proof, field: "reward_breakdown.finalization_proof" },
        { label: "Finalization reward", v: t.finalization, field: "reward_breakdown.finalization" },
        { label: "Burnt reward", v: t.burnt, field: "reward_breakdown.burnt", note: "not paid out" },
      ]
    : [];

  return (
    <NetworkPage title="Rewards" intro="How block rewards were shared out over recent finalized blocks. This is reward distribution, not net issuance.">
      <div className="space-y-4 md:space-y-6">
        <Notice id="placeholder-rewards">{PLACEHOLDER_NOTE}</Notice>
        {health.status === "down" ? (
          <Unavailable reason={`${health.lastError ?? "Blockscout not responding"}${t ? ". The figures below are from the last successful read." : ""}`} onRetry={retry} />
        ) : t && age != null && age > STALE_MS ? (
          <Unavailable reason={`No update for ${formatDuration(age)}. The figures below may be out of date.`} onRetry={retry} />
        ) : null}
        {!t ? (
          health.status === "down" ? null : (
            <LoadingBlock lines={8} label="Loading rewards" />
          )
        ) : (
          <>
            <p className="text-[13px] text-muted" data-period>
              {formatInteger(t.count)} finalized blocks, {formatHeight(t.from)} to {formatHeight(t.to)}.
              {t.missing > 0 && ` ${formatInteger(t.missing)} more in this range ${t.missing === 1 ? "has" : "have"} no reward data here and ${t.missing === 1 ? "is" : "are"} not counted.`}
              {!backfillDone && " Older blocks are still loading."}
            </p>
            <div className="grid gap-4 md:gap-6 xl:grid-cols-12">
              <Panel title="Reward distribution" chip={<EvidenceChip kind="calculated" />} actions={<PlaceholderBadge />} className="xl:col-span-7" id="distribution">
                <dl>
                  {shares.map((s) => (
                    <Field key={s.label} label={s.label}>
                      <Prov p={from(s.field, lastSync)}>
                        <Amount atto={s.v} />
                      </Prov>
                      <span className="ml-2 text-[12px] text-muted">
                        {formatPercent(basisPoints(s.v, t.gross) / 100)}
                        {s.note ? `, ${s.note}` : ""}
                      </span>
                    </Field>
                  ))}
                  <Field label="Total paid out">
                    <Amount atto={t.paidOut} />
                  </Field>
                  <Field label="Total allocated">
                    <Amount atto={t.gross} /> <span className="ml-2 text-[12px] text-muted">paid out plus burnt reward</span>
                  </Field>
                </dl>
              </Panel>
              <Panel title="Fees and net issuance" actions={<PlaceholderBadge />} className="xl:col-span-5" id="issuance">
                <dl>
                  <Field label="Burnt fees (base fee)" chip={<EvidenceChip kind="calculated" compact />}>
                    {t.burntFees != null ? <Amount atto={t.burntFees} /> : <span className="text-muted">Unavailable</span>}
                  </Field>
                  <Field label="Priority fees (tips)" chip={<EvidenceChip kind="calculated" compact />}>
                    {t.priorityFees != null ? <Amount atto={t.priorityFees} /> : <span className="text-muted">Unavailable</span>}
                  </Field>
                  <Field label="Net issuance" chip={<EvidenceChip kind="unavailable" compact />}>
                    <span className="text-muted">Unavailable</span>
                  </Field>
                </dl>
                <p className="mt-3 text-[12px] text-muted">
                  Net issuance is all new supply minus burnt fees over the same blocks. These sources report how each block&apos;s reward is shared out, not total new supply, so it is not calculated here. Fees cover the same blocks as the rewards.
                </p>
              </Panel>
            </div>
            <Panel title="Latest finalized blocks" chip={<EvidenceChip kind="observed" />} actions={<PlaceholderBadge />} id="recent-rewards">
              <div className="relative overflow-x-auto" tabIndex={0} role="region" aria-label="Rewards by block">
                <table className="w-full min-w-[820px] text-[13px]">
                  <caption className="sr-only">Reward shares in QMS for the latest finalized blocks, and whether the withdrawals in the next block equal them.</caption>
                  <thead>
                    <tr className="h-8 border-b border-line">
                      <th scope="col" className="label px-3 text-left">Height</th>
                      <th scope="col" className="label px-3 text-right">New block</th>
                      <th scope="col" className="label px-3 text-right">Proof</th>
                      <th scope="col" className="label px-3 text-right">Finalization</th>
                      <th scope="col" className="label px-3 text-right">Paid out</th>
                      <th scope="col" className="label px-3 text-right">Burnt</th>
                      <th scope="col" className="label px-3 text-left">Next-block withdrawals</th>
                    </tr>
                  </thead>
                  <tbody>
                    {recent.map((x, i) => (
                      <tr key={x.block.height} className="h-10 border-b border-line last:border-b-0">
                        <td className="px-3">
                          <Height h={x.block.height} />
                        </td>
                        {[x.rewards.newBlockReward, x.rewards.proofReward, x.rewards.finalizationReward, x.rewards.paidOut, x.rewards.burntReward].map((v, k) => (
                          <td key={k} className="px-3 text-right">
                            <Amount atto={v} unit={false} />
                          </td>
                        ))}
                        <td className="px-3">
                          <WithdrawalMatch x={x} next={next[i]?.data} failed={!!next[i]?.isError} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="mt-3 text-[12px] text-muted">
                Paid out and the last column are calculated by this explorer; the rest is as reported. “Equal” means the withdrawals RPC reports in the next block, to the same fee recipient, add up to the new block and proof rewards Blockscout reports. This pattern was observed on Testnet 2. It is not a documented rule.
              </p>
            </Panel>
          </>
        )}
      </div>
    </NetworkPage>
  );
}
