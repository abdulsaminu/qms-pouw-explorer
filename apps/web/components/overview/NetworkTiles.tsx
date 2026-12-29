"use client";
import Link from "next/link";
import type { ReactNode } from "react";
import { useDepth, useFinalized, useWindowBlocks } from "@/hooks/useNetwork";
import { useLive } from "@/lib/live/store";
import { useNow } from "@/lib/clock";
import { formatAmount, formatDuration, formatHeight, formatInteger } from "@/lib/format";
import { LAG_MIN_SAMPLES, allocationSeries, difficultySeries, lagSeries, median, windowCaption, windowInfo } from "@/lib/series";
import type { Evidence } from "@/lib/evidence";
import { CADENCE } from "@/lib/network";
import { EvidenceChip, PlaceholderBadge, cx } from "../ui/primitives";
import { LoadingBlock } from "../ui/states";
import { Sparkline } from "../ui/Sparkline";

function Tile({ label, chip, badge, figure, children, caption, className, href }: { label: string; chip: Evidence; badge?: ReactNode; figure: ReactNode; children?: ReactNode; caption: ReactNode; className?: string; href?: string }) {
  return (
    <section aria-label={label} className={cx("min-w-0 rounded-[6px] border border-line bg-surface p-4", className)}>
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="label">{label}</h3>
        <EvidenceChip kind={chip} compact />
        {badge}
        {href && (
          <Link href={href} className="ml-auto text-[12px]" aria-label={`More about ${label.toLowerCase()}`}>
            More
          </Link>
        )}
      </div>
      <div className="mt-2 min-h-[34px]">{figure}</div>
      <div className="mt-2">{children}</div>
      <p className="micro mt-1 text-muted">{caption}</p>
    </section>
  );
}

const qms = (exact: string) => `${formatAmount(BigInt(exact))} QMS`;

/** Difficulty, reward allocation (paid out vs burnt) and finality lag over the recent window. */
export function NetworkTiles() {
  const blocks = useWindowBlocks(CADENCE.windowSize);
  const lags = useLive((s) => s.lags);
  const last = useLive((s) => s.lastSyncMs);
  const backfillDone = useLive((s) => s.backfillDone);
  const fin = useFinalized().data;
  const now = useNow();
  const w = windowInfo(blocks);
  const age = last && now ? Math.max(0, Math.round((now - last) / 1000)) : null;
  const caption = windowCaption(w, age) + (backfillDone || !w.count ? "" : " · loading history");

  const diff = difficultySeries(blocks);
  const latestDiff = blocks.find((b) => b.difficulty != null)?.difficulty ?? null;
  const firstDiff = diff.find((p) => p.y != null);
  const alloc = allocationSeries(blocks);
  const lagPts = lagSeries(lags);
  const lagMedian = median(lags.map((l) => l.lagMs));
  const depth = useDepth().value;

  const empty = blocks.length === 0;
  return (
    <div className="col-span-4 flex snap-x snap-mandatory gap-4 overflow-x-auto pb-1 md:col-span-8 md:grid md:grid-cols-3 md:overflow-visible xl:col-span-4 xl:grid-cols-1" aria-label="Network tiles" role="region">
      <Tile
        className="w-[85%] shrink-0 snap-start md:w-auto"
        label="Difficulty"
        chip="observed"
        figure={latestDiff != null ? <span className="display">{formatInteger(latestDiff)}</span> : empty ? <LoadingBlock lines={1} /> : <span className="text-muted">Pending</span>}
        caption={caption}
      >
        {!empty && (
          <Sparkline
            series={[{ name: "Difficulty", points: diff, color: "var(--accent)", format: (e) => formatInteger(BigInt(e)) }]}
            summary={
              firstDiff && latestDiff != null
                ? `Difficulty moved from ${formatInteger(BigInt(firstDiff.exact!))} to ${formatInteger(latestDiff)} over the last ${w.count} blocks`
                : "Difficulty: waiting for enriched blocks"
            }
            tableCaption="Difficulty per block"
          />
        )}
      </Tile>

      <Tile
        className="w-[85%] shrink-0 snap-start md:w-auto"
        label="Reward allocation"
        href="/network/rewards"
        chip="calculated"
        badge={<PlaceholderBadge />}
        figure={
          empty ? (
            <LoadingBlock lines={1} />
          ) : (
            <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-[13px]">
              <span>
                <span className="mr-1.5 inline-block h-0.5 w-3 align-middle" style={{ background: "color-mix(in srgb, var(--fg) 70%, transparent)" }} aria-hidden />
                Paid out <span className="num">{formatAmount(alloc.totalPaid)}</span>
              </span>
              <span>
                <span className="mr-1.5 inline-block h-0.5 w-3 align-middle" style={{ background: "color-mix(in srgb, var(--q-pos) 60%, transparent)" }} aria-hidden />
                Burnt <span className="num">{formatAmount(alloc.totalBurnt)}</span>
              </span>
              <span className="text-[12px] text-muted">QMS, cumulative</span>
            </div>
          )
        }
        caption={caption}
      >
        {!empty && (
          <Sparkline
            series={[
              { name: "Paid out", points: alloc.paid, color: "color-mix(in srgb, var(--fg) 70%, transparent)", format: qms },
              { name: "Burnt allocation", points: alloc.burnt, color: "color-mix(in srgb, var(--q-pos) 60%, transparent)", format: qms },
            ]}
            summary={`Over the last ${w.count} blocks, ${formatAmount(alloc.totalPaid)} QMS paid out and ${formatAmount(alloc.totalBurnt)} QMS of allocation burnt (testnet placeholder amounts)`}
            tableCaption="Cumulative paid-out and burnt allocation"
          />
        )}
      </Tile>

      <Tile
        className="w-[85%] shrink-0 snap-start md:w-auto"
        label="Finality lag"
        href="/network/finality"
        chip="calculated"
        figure={
          lags.length >= LAG_MIN_SAMPLES && lagMedian != null ? (
            <span className="flex items-baseline gap-2">
              <span className="display">{formatDuration(lagMedian)}</span>
              <span className="text-[12px] text-muted">median</span>
            </span>
          ) : (
            <span className="flex items-baseline gap-2">
              <span className="text-[16px] text-muted">Measuring…</span>
              <span className="text-[12px] text-muted">
                {lags.length} of {LAG_MIN_SAMPLES} blocks
              </span>
            </span>
          )
        }
        caption={`${lags.length} block${lags.length === 1 ? "" : "s"} seen finalizing in this tab · ±10 s resolution${depth != null ? ` · unfinalized depth ${depth}` : ""}${fin != null ? ` · finalized ${formatHeight(fin)}` : ""}`}
      >
        {lagPts.length >= 2 ? (
          <Sparkline
            series={[{ name: "Lag", points: lagPts, color: "var(--accent)", format: (e) => e }]}
            summary={`Median finality lag ${lagMedian != null ? formatDuration(lagMedian) : "not yet measured"} over ${lags.length} blocks observed in this tab`}
            tableCaption="Finality lag per block, measured in this tab"
          />
        ) : (
          <p className="text-[12px] text-muted">Lag is measured live: block time to the moment this tab sees the block finalized.</p>
        )}
      </Tile>
    </div>
  );
}
