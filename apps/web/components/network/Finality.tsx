"use client";
import { useHeights } from "@/hooks/useHeights";
import { useStats, useWindowBlocks } from "@/hooks/useNetwork";
import { useNow } from "@/lib/clock";
import type { Provenance } from "@/lib/evidence";
import { finalityView, type HeightRow } from "@/lib/finality";
import { formatDuration, formatHeight, formatInteger } from "@/lib/format";
import { describeError } from "@/lib/live/clients";
import { useLive } from "@/lib/live/store";
import { LAG_MIN_SAMPLES, lagSeries, median } from "@/lib/series";
import { EvidenceChip, Height, Prov, RelativeTime } from "../ui/primitives";
import { Field, Panel } from "../ui/layout";
import { DiagnosticNote, LoadingBlock, Unavailable } from "../ui/states";
import { Sparkline } from "../ui/Sparkline";
import { NetworkPage } from "./NetworkPage";

const source = (endpoint: string, fetchedMs: number): Provenance => ({ source: "RPC", endpoint, field: endpoint === "eth_blockNumber" ? "result" : "number", evidence: "observed", fetchedMs });

function HeightCard({ name, meaning, row, p, isHead = false }: { name: string; meaning: string; row: HeightRow; p: Provenance; isHead?: boolean }) {
  return (
    <section aria-label={name} className="min-w-0 rounded-[4px] border border-line p-4">
      <div className="flex items-center gap-2">
        <h3 className="label">{name}</h3>
        {(row.height == null || p.evidence === "unverified") && <EvidenceChip kind={row.height == null ? "unavailable" : "unverified"} compact={row.height == null} />}
      </div>
      <div className="mt-2 min-h-[34px]">
        {row.height != null ? (
          <Prov p={p}>
            <span className="display">{formatHeight(row.height)}</span>
          </Prov>
        ) : (
          <span className="text-[16px] text-muted">Unavailable</span>
        )}
      </div>
      {!isHead && row.behind != null && (
        <p className="text-[13px]">
          {row.behind === 0 ? "At the head" : `${formatInteger(row.behind)} block${row.behind === 1 ? "" : "s"} behind the head`}
        </p>
      )}
      <p className="mt-1 text-[12px] text-muted">{meaning}</p>
    </section>
  );
}

function Heights() {
  const q = useHeights();
  const now = useNow();
  const v = q.data ? finalityView(q.data, q.dataUpdatedAt, now || q.dataUpdatedAt) : null;
  const blocks = useWindowBlocks();
  const at = q.dataUpdatedAt;
  const retry = () => void q.refetch();
  if (!v || !q.data) return q.isError ? <Unavailable reason={describeError(q.error)} onRetry={retry} /> : <LoadingBlock lines={5} label="Loading heights" />;
  return (
    <div className="space-y-4 md:space-y-6">
      {(v.stale || q.isError) && (
        <Unavailable reason={`${q.isError ? describeError(q.error) : "No new reading"}. ${v.stale ? "The heights below are out of date" : "The heights below are from the last successful read"} (read ${v.ageS} s ago).`} onRetry={retry} />
      )}
      <Panel title={v.stale ? "Heights at the last reading" : "Heights"} chip={<EvidenceChip kind="observed" />} actions={<span className="text-[12px] text-muted">Read {v.ageS} s ago</span>} id="heights">
        <div className="grid gap-4 md:grid-cols-3">
          <HeightCard name="Head" isHead row={v.head} p={source("eth_blockNumber", at)} meaning="The newest block this RPC has. It can still be replaced." />
          <HeightCard name="Safe" row={v.safe} p={{ ...source("eth_getBlockByNumber(safe)", at), evidence: "unverified", note: "The height is as reported. What “safe” means on QMS is not confirmed." }} meaning="The RPC's “safe” tag. This explorer has not confirmed how QMS defines it." />
          <HeightCard name="Finalized" row={v.finalized} p={source("eth_getBlockByNumber(finalized)", at)} meaning="The RPC's “finalized” tag. This explorer treats blocks at or below it as final." />
        </div>
        <div className="mt-3 space-y-2 text-[12px] text-muted">
          <p>All three come from one RPC request, repeated every 10 seconds while this page is visible. The status bar can show a newer head.</p>
          {!v.stale && q.data.safe != null && q.data.safe === q.data.finalized && <p>Safe and finalized are the same height in this reading.</p>}
          {!v.ordered && <DiagnosticNote>These heights are not in the usual order (finalized, safe, head). The RPC may be answered by several nodes.</DiagnosticNote>}
        </div>
      </Panel>
      <Panel title="Blocks awaiting finality" chip={<EvidenceChip kind="calculated" />} id="awaiting">
        {v.awaitingCount == null ? (
          <p className="text-[13px] text-muted">Unavailable: this needs a current head and finalized height.</p>
        ) : v.awaitingCount === 0 ? (
          <p className="text-[13px] text-muted">None. The head is finalized in this reading.</p>
        ) : (
          <>
            <ul className="text-[13px]">
              {v.awaiting.map((h) => {
                const b = blocks.find((x) => x.height === h);
                return (
                  <li key={h} className="flex items-center gap-4 border-b border-line py-2 last:border-b-0">
                    <Height h={h} />
                    <span className="text-muted">{b?.timestamp ? <RelativeTime unix={b.timestamp} /> : "Time not loaded yet"}</span>
                  </li>
                );
              })}
            </ul>
            {v.awaitingCount > v.awaiting.length && <p className="mt-2 text-[12px] text-muted">{formatInteger(v.awaitingCount - v.awaiting.length)} older blocks are also waiting.</p>}
          </>
        )}
      </Panel>
      <Comparison rpcFinalized={v.stale ? null : (q.data.finalized ?? null)} />
    </div>
  );
}

function Comparison({ rpcFinalized }: { rpcFinalized: number | null }) {
  const stats = useStats();
  const now = useNow();
  const age = stats.dataUpdatedAt && now ? now - stats.dataUpdatedAt : 0;
  const fresh = stats.data != null && age <= 75_000; // two missed 30 s polls
  const bs = fresh ? stats.data!.finalized_block_number : null;
  return (
    <Panel title="Finalized height by source" chip={<EvidenceChip kind="observed" />} id="sources">
      <dl>
        <Field label="RPC">{rpcFinalized != null ? <span className="num">{formatHeight(rpcFinalized)}</span> : <span className="text-muted">Unavailable</span>}</Field>
        <Field label="Blockscout">
          {bs != null ? (
            <>
              <span className="num">{formatHeight(bs)}</span> <span className="text-[12px] text-muted">read {formatDuration(age)} ago</span>
            </>
          ) : stats.isPending ? (
            <span className="text-muted">Loading…</span>
          ) : (
            <span className="text-muted">Unavailable{stats.isError ? `: ${describeError(stats.error)}` : ""}</span>
          )}
        </Field>
        <Field label="Difference" chip={<EvidenceChip kind="calculated" compact />}>{rpcFinalized != null && bs != null ? <span className="num">{formatInteger(rpcFinalized - bs)}</span> : <span className="text-muted">Unavailable</span>}</Field>
      </dl>
      <p className="mt-3 text-[12px] text-muted">The two are read at different times, every 10 and 30 seconds, so a difference of a few blocks is expected. This explorer uses the RPC height.</p>
    </Panel>
  );
}

function Lag() {
  const lags = useLive((s) => s.lags);
  const mid = median(lags.map((l) => l.lagMs));
  const points = lagSeries(lags);
  return (
    <Panel title="Finality lag, measured in this tab" chip={<EvidenceChip kind="calculated" />} id="lag">
      {lags.length >= LAG_MIN_SAMPLES && mid != null ? (
        <p>
          <span className="display">{formatDuration(mid)}</span> <span className="text-[13px] text-muted">median of {lags.length} blocks</span>
        </p>
      ) : (
        <p className="text-[14px] text-muted">
          Measuring: {lags.length} of {LAG_MIN_SAMPLES} blocks seen finalizing.
        </p>
      )}
      {points.length >= 2 && mid != null && (
        <div className="mt-3">
          <Sparkline series={[{ name: "Lag", points, color: "var(--accent)", format: (e) => e }]} summary={`Median finality lag ${formatDuration(mid)} over ${lags.length} blocks observed in this tab`} tableCaption="Finality lag per block, measured in this tab" />
        </div>
      )}
      <p className="mt-3 text-[12px] text-muted">From a block&apos;s timestamp until this tab sees it finalized. The finalized height is read every 10 seconds, so each value can be up to about 10 seconds too long. Nothing is measured while the tab is closed or hidden.</p>
    </Panel>
  );
}

export function Finality() {
  return (
    <NetworkPage title="Finality" intro="How far the network has confirmed its blocks, as reported by RPC.">
      <div className="space-y-4 md:space-y-6">
        <Heights />
        <Lag />
      </div>
    </NetworkPage>
  );
}
