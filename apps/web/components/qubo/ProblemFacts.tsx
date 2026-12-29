"use client";
import type { QuboSummary } from "@qms-pouw/qms-data";
import type { ReactNode } from "react";
import type { Provenance } from "@/lib/evidence";
import { formatInteger } from "@/lib/format";
import { CopyButton, EvidenceChip, Hash, Objective, Prov } from "../ui/primitives";
import { Field } from "../ui/layout";
import { SolutionMap } from "../ui/SolutionMap";

export const quboSource = (field: string, fetchedMs: number | null): Provenance => ({
  source: "QUBO service (via this explorer's proxy)",
  endpoint: "GET /v1/blocks/{h}/qubo",
  field,
  evidence: "observed",
  fetchedMs,
});

/** The reported solution and the published facts of one QUBO problem. */
export function ProblemFacts({ q, fetchedMs, verification }: { q: QuboSummary; fetchedMs: number | null; verification: ReactNode }) {
  return (
    <div className="grid gap-6 md:grid-cols-[auto_1fr]">
      <figure className="flex flex-col gap-2">
        <SolutionMap bits={q.solution} size={224} label={`Reported solution: ${q.onesCount} of ${q.solutionLength} variables set to 1`} />
        <figcaption className="text-[12px] text-muted">
          Solution map, 32 × 32 · <span className="num">{formatInteger(q.onesCount)}</span> ones · <span className="num">{formatInteger(q.solutionLength - q.onesCount)}</span> zeros
        </figcaption>
      </figure>
      <dl className="min-w-0">
        <Field label="Reported objective">
          <Prov p={quboSource("objective_value", fetchedMs)}>
            <Objective value={q.objectiveValue} form="full" />
          </Prov>
          <span className="ml-1 inline-block align-middle">
            <CopyButton value={q.objectiveValue.toString()} label="objective value" />
          </span>
        </Field>
        <Field label="Verification">{verification}</Field>
        <Field label="Problem size">
          <span className="num">
            {formatInteger(q.problemSize)} × {formatInteger(q.problemSize)}
          </span>
        </Field>
        <Field label="Instance hash" chip={<EvidenceChip kind="unverified" compact />}>
          <Hash value={q.instanceHash} label="instance hash" />
        </Field>
        <Field label="Beacon slot">
          <span className="num">{formatInteger(q.beaconSlot)}</span>
        </Field>
        <Field label="Beacon block root">
          <Hash value={q.beaconBlockRoot} label="beacon block root" />
        </Field>
      </dl>
    </div>
  );
}
