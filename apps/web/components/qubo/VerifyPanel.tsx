"use client";
import { AlertTriangle, CheckCircle2, CircleHelp, RotateCw } from "lucide-react";
import type { ReactNode } from "react";
import type { RawQuboMeta } from "@qms-pouw/qms-data";
import { VERIFICATION_SCOPE, type CheckStatus, type VerificationResult } from "@qms-pouw/qubo-engine";
import { formatHeight, formatObjectiveFull } from "@/lib/format";
import { useLive } from "@/lib/live/store";
import { useVerification, useVerifications, type VerificationJob } from "@/lib/live/verifications";
import type { VerifyProgress } from "@/lib/verification";
import { CopyButton, EvidenceChip, cx } from "../ui/primitives";
import { Button } from "../ui/layout";

const mb = (n: number) => `${(n / 1e6).toFixed(1)} MB`;

const OUTCOME: Record<VerificationResult["outcome"], { label: string; tone: string; icon: typeof CheckCircle2 }> = {
  verified: { label: "Objective verified", tone: "text-verified-fg", icon: CheckCircle2 },
  mismatch: { label: "Objective mismatch", tone: "text-mismatch", icon: AlertTriangle },
  computed: { label: "Objective calculated, nothing reported to compare", tone: "text-text", icon: CircleHelp },
  could_not_verify: { label: "Could not verify", tone: "text-pending-fg", icon: CircleHelp },
};
const CHECK_WORD: Record<CheckStatus, string> = { pass: "Pass", fail: "Fail", not_available: "Unavailable" };

/** One-line state for places that show the reported objective. Only an in-browser recomputation may say "verified". */
export function VerificationStatus({ meta }: { meta: RawQuboMeta | null | undefined }) {
  const job = useVerification(meta);
  if (job?.status === "running") return <span className="text-[12px] text-muted">Verifying…</span>;
  if (job?.status !== "done") return <span className="text-[12px] text-muted">Not yet verified</span>;
  const o = OUTCOME[job.result.outcome];
  return (
    <span className={cx("inline-flex items-center gap-1 text-[12px]", o.tone)}>
      <o.icon size={14} strokeWidth={1.5} aria-hidden /> {o.label}
    </span>
  );
}

function Progress({ p }: { p: VerifyProgress }) {
  const pct = p.totalBytes ? Math.min(100, Math.floor((p.bytes / p.totalBytes) * 100)) : null;
  const text =
    p.phase === "connecting"
      ? "Confirming the network…"
      : p.phase === "calculating"
        ? "Recomputing the objective…"
        : `Downloading and reading the matrix: ${mb(p.bytes)}${p.totalBytes ? ` of ${mb(p.totalBytes)}` : ""}`;
  return (
    <div className="space-y-2">
      <p className="num text-[13px]">{text}</p>
      <div
        role="progressbar"
        aria-label="Verification progress"
        aria-valuetext={text}
        {...(pct != null ? { "aria-valuenow": pct, "aria-valuemin": 0, "aria-valuemax": 100 } : {})}
        className="h-1.5 w-full overflow-hidden rounded-full bg-line"
      >
        <div className="h-full bg-accent" style={{ width: `${pct ?? 0}%` }} />
      </div>
    </div>
  );
}

function Value({ label, chip, v }: { label: string; chip: ReactNode; v: bigint | null }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 border-b border-line py-2">
      <dt className="label flex w-44 items-center gap-2">
        {label} {chip}
      </dt>
      <dd className="num min-w-0 break-all text-[13px]">
        {v == null ? (
          <span className="text-muted">Unavailable</span>
        ) : (
          <span className="inline-flex items-center gap-1">
            {formatObjectiveFull(v)}
            <CopyButton value={v.toString()} label={label.toLowerCase()} />
          </span>
        )}
      </dd>
    </div>
  );
}

function Result({ job }: { job: Extract<VerificationJob, { status: "done" }> }) {
  const r = job.result;
  const o = OUTCOME[r.outcome];
  return (
    <div className="space-y-3">
      <p className={cx("flex items-center gap-2 text-[16px] font-medium", o.tone)}>
        <o.icon size={18} strokeWidth={1.5} aria-hidden /> {o.label}
      </p>
      {r.outcome === "could_not_verify" && <p className="text-[13px] text-muted">A check failed before the calculation, so the objective was not compared.</p>}
      {r.outcome === "mismatch" && <p className="text-[13px] text-muted">The recomputed objective differs from the value the QUBO service reports.</p>}
      <dl>
        <Value label="Reported" chip={<EvidenceChip kind="observed" compact />} v={r.reported} />
        <Value label="Recomputed" chip={<EvidenceChip kind="calculated" compact />} v={r.computed} />
        <Value label="Difference" chip={<EvidenceChip kind="calculated" compact />} v={r.difference} />
      </dl>
      <details className="text-[13px]" open={r.outcome === "could_not_verify"}>
        <summary className="cursor-pointer text-accent">Checks</summary>
        <ul className="mt-2">
          {r.checks.map((c) => (
            <li key={c.id} className="border-b border-line py-2 last:border-b-0">
              <div className="flex items-start gap-3">
                <span className="min-w-0 flex-1">{c.label}</span>
                <span className={c.status === "fail" ? "text-mismatch" : c.status === "pass" ? "text-text" : "text-muted"}>{CHECK_WORD[c.status]}</span>
              </div>
              <p className="break-words text-[12px] text-muted">{c.detail}</p>
            </li>
          ))}
        </ul>
        <p className="mt-2 text-[12px] text-muted">{mb(job.bytes)} downloaded. Calculated on this device.</p>
      </details>
      <p className="text-[12px] text-muted">{r.scope}</p>
    </div>
  );
}

/** The verification action and its result. The matrix is downloaded only when the user asks. */
export function VerifyPanel({ meta, onStart }: { meta: RawQuboMeta; onStart?: (() => void) | undefined }) {
  const job = useVerification(meta);
  const reset = useLive((s) => s.genesis === "reset");
  const { start, cancel } = useVerifications.getState();
  const begin = () => {
    onStart?.();
    void start(meta);
  };
  const live =
    job?.status === "running"
      ? "Verification started"
      : job?.status === "done"
        ? `Block ${formatHeight(job.height)}: ${OUTCOME[job.result.outcome].label}`
        : job?.status === "failed"
          ? `Verification did not finish. ${job.failure.message}`
          : "";
  return (
    <div data-verify={job?.status ?? "idle"}>
      <p className="sr-only" role="status">
        {live}
      </p>
      {reset ? (
        <p className="text-[13px] text-muted">Verification is unavailable: the network was restarted and this explorer is not configured for the new one.</p>
      ) : !job ? (
        <div className="space-y-2">
          <Button variant="primary" onClick={begin}>
            Verify in your browser
          </Button>
          <p className="text-[12px] text-muted">Downloads the full matrix, about 4.3 MB, and recomputes the objective on this device. {VERIFICATION_SCOPE}</p>
        </div>
      ) : job.status === "running" ? (
        <div className="space-y-3">
          <Progress p={job.progress} />
          <Button onClick={cancel}>Cancel</Button>
        </div>
      ) : job.status === "failed" ? (
        <div className="space-y-2">
          <p className="text-[14px] font-medium">Verification did not finish</p>
          <p className="text-[13px] text-muted">
            {job.failure.message} This says nothing about whether the reported objective is right.
          </p>
          <Button onClick={begin}>
            <RotateCw size={14} strokeWidth={1.5} aria-hidden /> Try again
          </Button>
        </div>
      ) : (
        <Result job={job} />
      )}
    </div>
  );
}
