"use client";
import Link from "next/link";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { isQmsDataError } from "@qms-pouw/qms-data";
import { useBlockDetail } from "@/hooks/useBlock";
import { describeError } from "@/lib/live/clients";
import { useMatrix, useVerification, useVerifications } from "@/lib/live/verifications";
import { formatHeight } from "@/lib/format";
import { mismatchItems } from "../blocks/checks";
import { EvidenceChip, FinalityBadge, Hash } from "../ui/primitives";
import { Button, Panel } from "../ui/layout";
import { LoadingBlock, Mismatch, Skeleton, Unavailable } from "../ui/states";
import { CoefficientWindow } from "./CoefficientWindow";
import { ProblemFacts } from "./ProblemFacts";
import { VerificationStatus, VerifyPanel } from "./VerifyPanel";

export function QuboDetail({ height }: { height: number }) {
  const d = useBlockDetail(height, null, { qubo: true });
  const b = d.block;
  const meta = d.meta.data;
  const job = useVerification(meta?.raw);
  const matrix = useMatrix(meta?.raw);
  const error = d.rpcQ.isError ? d.rpcQ : d.meta.isError ? d.meta : null;
  const missing = error != null && isQmsDataError(error.error) && error.error.kind === "not_found";
  const nextAvailable = d.head == null || height < d.head;
  const navBtn = "inline-flex h-9 w-9 items-center justify-center rounded-[4px] border border-line-strong text-text hover:bg-raised hover:no-underline max-md:h-11 max-md:w-11";
  return (
    <>
      <div className="mb-4 md:mb-6">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <h1 className="text-[24px] leading-8 font-semibold">
            QUBO problem, block <span className="num text-[24px]">{formatHeight(height)}</span>
          </h1>
          {b ? <FinalityBadge finalized={b.finality === "finalized"} known={d.finalityKnown} /> : error ? null : <Skeleton w={90} />}
          <div className="ml-auto flex items-center gap-2">
            {height > 1 && (
              <Link href={`/qubo/${height - 1}`} className={navBtn} aria-label={`Previous problem, block ${formatHeight(height - 1)}`}>
                <ChevronLeft size={16} strokeWidth={1.5} />
              </Link>
            )}
            {nextAvailable && (
              <Link href={`/qubo/${height + 1}`} className={navBtn} aria-label={`Next problem, block ${formatHeight(height + 1)}`}>
                <ChevronRight size={16} strokeWidth={1.5} />
              </Link>
            )}
          </div>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-x-6 gap-y-1 text-[13px] text-muted">
          <Link href={`/block/${height}`}>Block details</Link>
          {b && (
            <span className="flex min-w-0 items-center gap-2">
              <span className="label">Block hash</span>
              <Hash value={b.hash} label="block hash" />
            </span>
          )}
        </div>
      </div>
      {missing ? (
        <Panel as="div">
          <p className="text-[14px]">
            {d.rpcQ.isError ? `Block ${formatHeight(height)} has not been produced yet.` : `The QUBO service has no problem for block ${formatHeight(height)}.`}
          </p>
          <p className="mt-2 text-[13px]">
            <a href="/qubo">Go to the latest finalized problem</a>
          </p>
        </Panel>
      ) : error ? (
        <Unavailable reason={describeError(error.error)} onRetry={() => void error.refetch()} />
      ) : !b || !meta ? (
        <LoadingBlock lines={8} label="Loading QUBO problem" />
      ) : (
        <div className="space-y-4 md:space-y-6">
          {b.mismatch && <Mismatch title="Sources disagree about this block" items={mismatchItems(b)} />}
          <div className="grid gap-4 md:gap-6 xl:grid-cols-12">
            <Panel title="Problem and reported solution" chip={<EvidenceChip kind="observed" />} className="xl:col-span-7" id="problem">
              <ProblemFacts q={meta.summary} fetchedMs={meta.fetchedMs} verification={<VerificationStatus meta={meta.raw} />} />
            </Panel>
            <Panel title="Objective verification" className="xl:col-span-5" id="verification">
              <VerifyPanel meta={meta.raw} />
            </Panel>
          </div>
          <Panel title="Coefficients" {...(matrix ? { chip: <EvidenceChip kind="observed" /> } : {})} id="coefficients">
            {matrix ? (
              <CoefficientWindow instance={matrix} solution={meta.raw.solution} />
            ) : job?.status === "done" && job.result.outcome !== "could_not_verify" ? (
              <div className="space-y-2">
                <p className="text-[13px] text-muted">The browser keeps one matrix at a time, and it now holds another block's.</p>
                <Button onClick={() => void useVerifications.getState().start(meta.raw)}>Download again and verify</Button>
              </div>
            ) : (
              <p className="text-[13px] text-muted">
                {job?.status === "running"
                  ? "Waiting for the matrix download."
                  : job?.status === "done"
                    ? "Not shown: the downloaded file failed a check, so it may not be this block's matrix."
                    : "The coefficients are in the matrix file. Verify the objective above to download it."}
              </p>
            )}
          </Panel>
        </div>
      )}
    </>
  );
}
