"use client";
import { useState } from "react";
import Link from "next/link";
import { useFinalized } from "@/hooks/useNetwork";
import { useQuboMeta } from "@/hooks/useQubo";
import { useVerifications } from "@/lib/live/verifications";
import { describeError } from "@/lib/live/clients";
import { formatHeight, formatInteger } from "@/lib/format";
import { CellGlyph, EvidenceChip, FinalityBadge, Hash, Height, Objective, Prov } from "../ui/primitives";
import { Panel } from "../ui/layout";
import { LoadingBlock, Skeleton, Unavailable } from "../ui/states";
import { VerificationStatus, VerifyPanel } from "../qubo/VerifyPanel";
import { SolutionMap } from "../ui/SolutionMap";

/**
 * "Latest useful work": the QUBO problem and reported solution of the latest
 * finalized block. Metadata only; the 4.3 MB instance is never fetched
 * automatically (Phase 2: user action only). The panel follows the latest
 * finalized block until a verification starts, then stays on that block.
 */
export function Hero() {
  const fin = useFinalized();
  const [pinned, setPinned] = useState<number | null>(null);
  const latest = fin.data ?? null;
  const h = pinned ?? latest;
  const meta = useQuboMeta(h, { finalized: true });
  const s = meta.data?.summary;

  return (
    <Panel id="latest-work" title="Latest useful work" chip={<EvidenceChip kind="observed" />} className="col-span-4 md:col-span-8 xl:col-span-8 xl:min-h-[360px]" actions={h != null ? <FinalityBadge finalized /> : null}>
      {fin.isError && !h ? (
        <Unavailable reason={describeError(fin.error)} onRetry={() => void fin.refetch()} />
      ) : (
        <div className="grid gap-6 md:grid-cols-[240px_1fr]">
          {/* Matrix thumbnail: deferred with the heatmap renderer (see Step 4 report, deviation D2). */}
          <div className="flex flex-col gap-2">
            <div
              className="relative flex w-full flex-col max-md:h-28 max-md:flex-row max-md:gap-4 max-md:text-left md:aspect-square md:max-w-[240px] items-center justify-center gap-3 rounded-[2px] border border-dashed border-line-strong p-4 text-center"
              aria-label="Matrix preview not loaded"
              role="img"
            >
              <CellGlyph size={36} />
              <p className="text-[12px] text-muted">
                1,024 × 1,024 coefficient matrix.
                <br />
                Matrix preview arrives with the QUBO Explorer stage.
              </p>
            </div>
            {s ? (
              <div className="text-[12px] text-muted">
                Instance <Hash value={s.instanceHash} label="instance hash" />
              </div>
            ) : null}
          </div>

          <div className="flex min-w-0 flex-col gap-5">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <span className="label">Block</span>
              {h != null ? <Height h={h} glyph className="text-[16px]" /> : <Skeleton w={80} />}
            </div>

            {meta.isPending && h != null ? (
              <LoadingBlock lines={4} label="Loading QUBO metadata" />
            ) : meta.isError ? (
              <Unavailable reason={describeError(meta.error)} onRetry={() => void meta.refetch()} />
            ) : s ? (
              <div className="flex flex-wrap gap-6">
                <figure className="flex flex-col gap-2">
                  <SolutionMap bits={s.solution} size={128} label={`Reported solution for block ${formatHeight(h!)}: ${s.onesCount} of ${s.solutionLength} variables set to 1`} />
                  <figcaption className="text-[12px] text-muted">
                    Solution map · <span className="num">{formatInteger(s.onesCount)}</span> ones of <span className="num">{formatInteger(s.solutionLength)}</span>
                  </figcaption>
                </figure>
                <div className="flex min-w-[200px] flex-1 flex-col gap-2">
                  <span className="label">Reported objective</span>
                  <Prov p={{ source: "QUBO service (via this explorer's proxy)", endpoint: "GET /v1/blocks/{h}/qubo", field: "objective_value", evidence: "observed", fetchedMs: meta.data?.fetchedMs ?? null }}>
                    <Objective value={s.objectiveValue} form="short" className="display max-sm:text-[22px] max-sm:leading-7" />
                  </Prov>
                  <Objective value={s.objectiveValue} form="full" copy className="text-[13px] text-muted" />
                  <div className="mt-1">
                    <VerificationStatus meta={meta.data?.raw} />
                  </div>
                </div>
              </div>
            ) : null}

            {meta.data && h != null ? (
              <div className="mt-auto space-y-3">
                <VerifyPanel key={h} meta={meta.data.raw} onStart={() => setPinned(h)} />
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[13px]">
                  <Link href={`/block/${h}?tab=mining`}>Problem and mining details</Link>
                  {pinned != null && latest != null && latest > pinned && (
                    <button
                      type="button"
                      className="text-accent hover:underline"
                      onClick={() => {
                        if (useVerifications.getState().jobs[pinned]?.status === "running") useVerifications.getState().cancel();
                        setPinned(null);
                      }}
                    >
                      Show the latest block instead
                    </button>
                  )}
                </div>
              </div>
            ) : null}
          </div>
        </div>
      )}
    </Panel>
  );
}

export function WhatIsThis() {
  const items = [
    ["The problem", "Each block carries a QUBO problem: 1,024 binary variables and a matrix of integer coefficients."],
    ["The solution", "The miner publishes a 1,024-bit answer and the objective value it scores."],
    ["Verification", "“Verified” means this explorer recomputed that objective in your browser and it matched the reported value. It does not verify the mining lottery or consensus."],
  ] as const;
  return (
    <Panel id="what" title="What is this?" className="col-span-4 md:col-span-8 xl:col-span-4">
      <ol className="space-y-4">
        {items.map(([t, d], i) => (
          <li key={t} className="flex gap-3">
            <span className="num flex h-6 w-6 shrink-0 items-center justify-center rounded-[4px] border border-line text-muted">{i + 1}</span>
            <div>
              <div className="font-medium">{t}</div>
              <p className="text-[13px] text-muted">{d}</p>
            </div>
          </li>
        ))}
      </ol>
      <p className="mt-4 text-[13px] text-muted">How QUBO mining works: Learn page arrives in a later stage.</p>
    </Panel>
  );
}
