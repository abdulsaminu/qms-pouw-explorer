"use client";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import * as Tabs from "@radix-ui/react-tabs";
import { ChevronLeft, ChevronRight, ExternalLink } from "lucide-react";
import { useEffect, type ReactNode } from "react";
import { isQmsDataError, reconcileWithdrawals, type CrossCheck, type PoUWBlock, type Withdrawal } from "@qms-pouw/qms-data";
import { useBlockDetail, type BlockDetailData, type BlockInitial } from "@/hooks/useBlock";
import { describeError } from "@/lib/live/clients";
import { formatAmount, formatHeight, formatInteger, formatPercent, shortHash, utc } from "@/lib/format";
import { EXTERNAL_EXPLORER, externalAddress, externalTx } from "@/lib/network";
import { PLACEHOLDER_NOTE, type Provenance } from "@/lib/evidence";
import { Amount, CellGlyph, CopyButton, EvidenceChip, FinalityBadge, Hash, LifecycleSteps, Objective, PlaceholderBadge, Prov, RelativeTime, cx } from "../ui/primitives";
import { Field, Notice, Panel } from "../ui/layout";
import { DiagnosticNote, LoadingBlock, Mismatch, Pending, Skeleton, Unavailable, type MismatchItem } from "../ui/states";
import { VerificationStatus, VerifyPanel } from "../qubo/VerifyPanel";
import { SolutionMap } from "../ui/SolutionMap";

const TABS = [
  { id: "overview", label: "Overview" },
  { id: "mining", label: "Mining" },
  { id: "rewards", label: "Rewards & withdrawals" },
  { id: "transactions", label: "Transactions" },
] as const;
type TabId = (typeof TABS)[number]["id"];

const P = {
  rpc: (field: string, fetchedMs: number | null, endpoint = "eth_getBlockByNumber"): Provenance => ({ source: "RPC", endpoint, field, evidence: "protocol", fetchedMs }),
  bs: (field: string, fetchedMs: number | null, evidence: Provenance["evidence"] = "observed", note?: string): Provenance => ({ source: "Blockscout (QMS fork)", endpoint: "GET /api/v2/blocks/{n}", field, evidence, fetchedMs, ...(note ? { note } : {}) }),
  qubo: (field: string, fetchedMs: number | null): Provenance => ({ source: "QUBO service (via this explorer's proxy)", endpoint: "GET /v1/blocks/{h}/qubo", field, evidence: "observed", fetchedMs }),
};

const CHECK_LABEL: Record<CrossCheck["id"], string> = {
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

// ------------------------------------------------------------ header

function BlockHeaderBar({ height, d }: { height: number; d: BlockDetailData }) {
  const router = useRouter();
  const b = d.block;
  const nextAvailable = d.head == null || height < d.head;
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName))) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "ArrowLeft" && height > 0) router.push(`/block/${height - 1}${location.search}`);
      if (e.key === "ArrowRight" && nextAvailable) router.push(`/block/${height + 1}${location.search}`);
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [height, nextAvailable, router]);
  const navBtn = "inline-flex h-9 w-9 items-center justify-center rounded-[4px] border border-line-strong text-text hover:bg-raised hover:no-underline max-md:h-11 max-md:w-11";
  return (
    <div className="mb-4 md:mb-6">
      <nav aria-label="Breadcrumb" className="text-[12px] text-muted">
        <Link href="/blocks" className="underline underline-offset-2">Blocks</Link> <span aria-hidden>/</span> <span aria-current="page">{formatHeight(height)}</span>
      </nav>
      <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-2">
        <h1 className="text-[24px] leading-8 font-semibold">
          Block <span className="num text-[24px]">{formatHeight(height)}</span>
        </h1>
        {b ? <FinalityBadge finalized={b.finality === "finalized"} known={d.finalityKnown} /> : <Skeleton w={90} />}
        {b && <LifecycleSteps enriched={b.enriched} finalized={b.finality === "finalized"} compact />}
        <div className="ml-auto flex items-center gap-2">
          {height > 0 ? (
            <Link href={`/block/${height - 1}`} className={navBtn} aria-label={`Previous block, ${formatHeight(height - 1)}`} title="Previous block (←)">
              <ChevronLeft size={16} strokeWidth={1.5} />
            </Link>
          ) : null}
          {nextAvailable ? (
            <Link href={`/block/${height + 1}`} className={navBtn} aria-label={`Next block, ${formatHeight(height + 1)}`} title="Next block (→)">
              <ChevronRight size={16} strokeWidth={1.5} />
            </Link>
          ) : (
            <span className={cx(navBtn, "cursor-not-allowed opacity-40")} role="button" aria-disabled="true" aria-label="Next block not produced yet">
              <ChevronRight size={16} strokeWidth={1.5} />
            </span>
          )}
        </div>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-x-6 gap-y-1 text-[13px] text-muted">
        {b ? (
          <>
            <span className="flex min-w-0 items-center gap-2">
              <span className="label">Hash</span>
              <Hash value={b.hash} label="block hash" />
            </span>
            <span className="flex items-center gap-2">
              <span className="label">Time</span>
              <RelativeTime unix={b.timestamp} className="text-text" /> <span className="text-muted">{utc(b.timestamp)}</span>
            </span>
          </>
        ) : (
          <Skeleton w={320} />
        )}
      </div>
    </div>
  );
}

// ------------------------------------------------------------ tab bodies

function checkLine(c: CrossCheck) {
  const res = c.result === "pass" ? "Agree" : c.result === "not_available" ? "Not available" : c.kind === "hard" ? "Mismatch" : "Differs";
  return (
    <li key={c.id} className="flex flex-wrap items-center gap-2 border-b border-line py-2 text-[13px] last:border-b-0">
      <span className="min-w-0 flex-1">{CHECK_LABEL[c.id]}</span>
      <span className="micro rounded-[4px] border border-line px-1.5 py-0.5 text-muted">{c.kind === "hard" ? "Hard check" : "Diagnostic"}</span>
      <span className={cx("w-24 text-right", c.result === "mismatch" && c.kind === "hard" ? "text-mismatch" : c.result === "pass" ? "text-text" : "text-muted")}>{res}</span>
    </li>
  );
}

function mismatchItems(b: PoUWBlock): MismatchItem[] {
  return b.checks
    .filter((c) => c.kind === "hard" && c.result === "mismatch")
    .map((c) => ({ label: CHECK_LABEL[c.id], ours: c.canonical ?? "—", theirs: c.other ?? "—", oursSource: "RPC (canonical)", theirsSource: OTHER_SOURCE[c.id] }));
}

function OverviewTab({ b, d }: { b: PoUWBlock; d: BlockDetailData }) {
  const gasPct = b.gasLimit > 0n ? Number((b.gasUsed * 10000n) / b.gasLimit) / 100 : 0;
  const diag = b.checks.filter((c) => c.kind === "diagnostic" && c.result === "mismatch");
  return (
    <div className="grid gap-4 md:gap-6 xl:grid-cols-12">
      <Panel title="Block" className="xl:col-span-7" as="div">
        <dl>
          <Field label="Height">
            <span className="num">{formatHeight(b.height)}</span>
          </Field>
          <Field label="Hash">
            <Hash value={b.hash} full label="block hash" />
          </Field>
          <Field label="Parent hash">
            <span className="inline-flex flex-wrap items-center gap-2">
              <Hash value={b.parentHash} label="parent hash" />
              {b.height > 0 && <Link href={`/block/${b.height - 1}`}>Block {formatHeight(b.height - 1)}</Link>}
            </span>
          </Field>
          <Field label="Timestamp">
            <Prov p={P.rpc("timestamp", d.fetched.rpc)}>
              <span className="num">{utc(b.timestamp)}</span>
            </Prov>{" "}
            <span className="text-muted">
              (<RelativeTime unix={b.timestamp} />)
            </span>
          </Field>
          <Field label="Finality" chip={<EvidenceChip kind="protocol" compact />}>
            <Prov p={{ ...P.rpc("finalized tag", d.fetched.finalized, "eth_getBlockByNumber(finalized)"), note: "A block is finalized when its height is at or below the RPC finalized tag." }}>
              <FinalityBadge finalized={b.finality === "finalized"} known={d.finalityKnown} />
            </Prov>
          </Field>
          <Field label="Fee recipient">
            <Hash value={b.feeRecipient} label="fee recipient" href={externalAddress(b.feeRecipient)} />
          </Field>
          <Field label="Transactions">
            <span className="num">{formatInteger(b.txCount)}</span>
          </Field>
          <Field label="Gas used">
            <span className="num">
              {formatInteger(b.gasUsed)} / {formatInteger(b.gasLimit)}
            </span>{" "}
            <span className="text-muted">({formatPercent(gasPct)})</span>
          </Field>
          <Field label="Base fee per gas">{b.baseFeePerGas != null ? <span className="num">{formatInteger(b.baseFeePerGas)} attoQMS</span> : <span className="text-muted">—</span>}</Field>
          <Field label="Withdrawals">
            <span className="num">{b.withdrawals.length}</span>
          </Field>
          <Field label="Parent beacon root">{b.parentBeaconBlockRoot ? <Hash value={b.parentBeaconBlockRoot} label="parent beacon block root" /> : <span className="text-muted">—</span>}</Field>
        </dl>
      </Panel>
      <div className="flex min-w-0 flex-col gap-4 md:gap-6 xl:col-span-5">
        {b.mismatch && <Mismatch title="Sources disagree about this block" items={mismatchItems(b)} />}
        <Panel title="Cross-checks" chip={<EvidenceChip kind="analysis" />} as="div">
          {b.checks.length === 0 ? (
            d.bsQ.isError && !d.indexing ? null : <p className="text-[13px] text-muted">Waiting for Blockscout.</p>
          ) : (
            <ul>{b.checks.map(checkLine)}</ul>
          )}
          {diag.length > 0 && (
            <div className="mt-3 space-y-1">
              {diag.map((c) => (
                <DiagnosticNote key={c.id}>
                  {CHECK_LABEL[c.id]}: {c.note ?? "values differ"}. Recorded as a diagnostic, not an error.
                </DiagnosticNote>
              ))}
            </div>
          )}
          {d.bsQ.isError && !d.indexing && <div className="mt-3"><Unavailable reason={describeError(d.bsQ.error)} onRetry={() => void d.bsQ.refetch()} compact /></div>}
          <p className="mt-3 text-[12px] text-muted">QUBO checks run when the Mining tab loads QUBO metadata.</p>
        </Panel>
      </div>
    </div>
  );
}

function MiningTab({ b, d }: { b: PoUWBlock; d: BlockDetailData }) {
  const q = b.qubo;
  return (
    <div className="grid gap-4 md:gap-6 xl:grid-cols-12">
      <Panel title="Mining" chip={<EvidenceChip kind="observed" />} className="xl:col-span-5" as="div">
        {!b.enriched ? (
          d.bsQ.isError && !d.indexing ? (
            <Unavailable reason={describeError(d.bsQ.error)} onRetry={() => void d.bsQ.refetch()} />
          ) : (
            <Pending sinceMs={b.timestamp * 1000} onCheck={() => void d.bsQ.refetch()} />
          )
        ) : (
          <dl>
            <Field label="Difficulty">
              <Prov p={P.bs("difficulty", d.fetched.blockscout)}>
                <span className="num">{formatInteger(b.mining!.difficulty)}</span>
              </Prov>
            </Field>
            <Field label="Nonce" chip={<EvidenceChip kind="unconfirmed" compact />}>
              <Prov p={P.bs("nonce", d.fetched.blockscout, "unconfirmed", "Winning nonce value as reported. Its meaning within the PoUW search is not established from QMS documentation.")}>
                <span className="num">{formatInteger(b.mining!.nonceValue)}</span>
              </Prov>
            </Field>
            <Field label="Miner (fee recipient)">
              <Hash value={b.feeRecipient} label="miner" href={externalAddress(b.feeRecipient)} />
            </Field>
          </dl>
        )}
      </Panel>
      <Panel
        title="QUBO problem"
        chip={<EvidenceChip kind="observed" />}
        className="xl:col-span-7"
        as="div"
        actions={
          <span className="inline-flex items-center gap-1.5 text-[13px] text-muted" aria-disabled="true" title="Available with the QUBO Explorer stage">
            <CellGlyph size={12} /> Open problem (later stage)
          </span>
        }
      >
        {d.meta.isPending ? (
          <LoadingBlock lines={5} label="Loading QUBO metadata" />
        ) : d.meta.isError ? (
          <Unavailable reason={isQmsDataError(d.meta.error) && d.meta.error.kind === "not_found" ? "No QUBO data for this block" : describeError(d.meta.error)} onRetry={() => void d.meta.refetch()} />
        ) : q ? (
          <div className="grid gap-6 md:grid-cols-[auto_1fr]">
            <figure className="flex flex-col gap-2">
              <SolutionMap bits={q.solution} size={224} label={`Reported solution: ${q.onesCount} of ${q.solutionLength} variables set to 1`} />
              <figcaption className="text-[12px] text-muted">
                Solution map, 32 × 32 · <span className="num">{formatInteger(q.onesCount)}</span> ones · <span className="num">{formatInteger(q.solutionLength - q.onesCount)}</span> zeros
              </figcaption>
            </figure>
            <dl className="min-w-0">
              <Field label="Reported objective">
                <Prov p={P.qubo("objective_value", d.fetched.qubo)}>
                  <Objective value={q.objectiveValue} form="full" />
                </Prov>
                <span className="ml-1 inline-block align-middle">
                  <CopyButton value={q.objectiveValue.toString()} label="objective value" />
                </span>
              </Field>
              <Field label="Verification">
                <VerificationStatus meta={d.meta.data?.raw} />
              </Field>
              <Field label="Problem size">
                <span className="num">
                  {formatInteger(q.problemSize)} × {formatInteger(q.problemSize)}
                </span>
              </Field>
              <Field label="Instance hash">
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
        ) : null}
      </Panel>
      {d.meta.data && q ? (
        <Panel title="Objective verification" className="xl:col-span-12" as="div">
          <div className="max-w-[760px]">
            <VerifyPanel meta={d.meta.data.raw} />
          </div>
        </Panel>
      ) : null}
    </div>
  );
}

/** Reconciliation strip: four shares of block N (left), withdrawals in N+1 (right); equal amounts joined. */
function ReconciliationStrip({ b, next, nextState }: { b: PoUWBlock; next: Withdrawal[] | null; nextState: ReactNode }) {
  const r = b.rewards!;
  const left = [
    { label: "New block reward", v: r.newBlockReward },
    { label: "Proof reward", v: r.proofReward },
    { label: "Finalization reward", v: r.finalizationReward },
    { label: "Burnt reward (not paid out)", v: r.burntReward },
  ];
  const right = (next ?? []).filter((w) => w.address === b.feeRecipient);
  const others = (next ?? []).filter((w) => w.address !== b.feeRecipient);
  // Pair each paid-out share with one withdrawal of the same amount.
  const used = new Set<number>();
  const pairs: [number, number][] = [];
  left.forEach((l, i) => {
    if (i === 3 || l.v === 0n) return;
    const j = right.findIndex((w, k) => !used.has(k) && w.amount === l.v);
    if (j >= 0) {
      used.add(j);
      pairs.push([i, j]);
    }
  });
  const rec = reconcileWithdrawals(b, next);
  const ROW = 44;
  const rows = Math.max(left.length, right.length, 1);
  return (
    <div>
      <div className="grid grid-cols-[1fr_48px_1fr] gap-0 md:grid-cols-[1fr_96px_1fr]">
        <div>
          <div className="label mb-2">Block {formatHeight(b.height)} · shares</div>
          {left.map((l) => (
            <div key={l.label} className="flex items-center justify-between gap-2 border-b border-line text-[13px]" style={{ height: ROW }}>
              <span className={cx(l.label.startsWith("Burnt") && "text-muted")}>{l.label}</span>
              <Amount atto={l.v} unit={false} />
            </div>
          ))}
        </div>
        <svg aria-hidden className="mt-6 w-full" style={{ height: rows * ROW }} viewBox={`0 0 100 ${rows * ROW}`} preserveAspectRatio="none">
          {pairs.map(([i, j]) => (
            <line key={`${i}-${j}`} x1={0} y1={i * ROW + ROW / 2} x2={100} y2={j * ROW + ROW / 2} stroke="var(--accent)" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
          ))}
        </svg>
        <div>
          <div className="label mb-2">Block {formatHeight(b.height + 1)} · withdrawals</div>
          {next == null ? (
            <div className="text-[13px]">{nextState}</div>
          ) : right.length === 0 ? (
            <p className="text-[13px] text-muted">No withdrawals to this block&apos;s fee recipient.</p>
          ) : (
            right.map((w) => (
              <div key={w.index} className="flex items-center justify-between gap-2 border-b border-line text-[13px]" style={{ height: ROW }}>
                <span className="num text-muted">#{w.index}</span>
                <Amount atto={w.amount} unit={false} />
              </div>
            ))
          )}
        </div>
      </div>
      <div className="mt-4 space-y-2">
        {rec.result === "match" && (
          <p className="flex flex-wrap items-center gap-2 text-[13px] text-muted">
            <EvidenceChip kind="observed" />
            Withdrawals in block {formatHeight(b.height + 1)} equal the new block and proof shares of block {formatHeight(b.height)} ({formatAmount(rec.expected!)} QMS).
          </p>
        )}
        {rec.result === "differs" && (
          <DiagnosticNote>
            Expected {formatAmount(rec.expected!)} QMS in block {formatHeight(b.height + 1)} withdrawals, found {formatAmount(rec.actual!)} QMS. This is observed testnet behaviour, not a protocol rule, so it is recorded as a diagnostic.
          </DiagnosticNote>
        )}
        {others.length > 0 && (
          <p className="text-[12px] text-muted">
            {others.length} other withdrawal{others.length === 1 ? "" : "s"} in block {formatHeight(b.height + 1)} go to other addresses.
          </p>
        )}
      </div>
    </div>
  );
}

function RewardsTab({ b, d }: { b: PoUWBlock; d: BlockDetailData }) {
  if (!b.enriched || !b.rewards)
    return (
      <Panel title="Rewards & withdrawals" as="div">
        {d.bsQ.isError && !d.indexing ? <Unavailable reason={describeError(d.bsQ.error)} onRetry={() => void d.bsQ.refetch()} /> : <Pending sinceMs={b.timestamp * 1000} onCheck={() => void d.bsQ.refetch()} />}
      </Panel>
    );
  const r = b.rewards;
  const nextState = d.nextQ.isError ? (
    <Unavailable reason={describeError(d.nextQ.error)} onRetry={() => void d.nextQ.refetch()} compact />
  ) : d.head != null && b.height + 1 > d.head ? (
    <span className="text-muted">Block {formatHeight(b.height + 1)} has not been produced yet.</span>
  ) : (
    <LoadingBlock lines={2} />
  );
  return (
    <div className="space-y-4 md:space-y-6">
      <Notice id="placeholder-rewards">{PLACEHOLDER_NOTE}</Notice>
      <div className="grid gap-4 md:gap-6 xl:grid-cols-12">
        <Panel title="Reward allocation" chip={<EvidenceChip kind="observed" />} actions={<PlaceholderBadge />} className="xl:col-span-5" as="div">
          <dl>
            <Field label="New block reward">
              <Prov p={P.bs("reward_breakdown.miner", d.fetched.blockscout)}>
                <Amount atto={r.newBlockReward} />
              </Prov>
            </Field>
            <Field label="Proof reward">
              <Prov p={P.bs("reward_breakdown.finalization_proof", d.fetched.blockscout)}>
                <Amount atto={r.proofReward} />
              </Prov>
              {!r.proofIncluded && <span className="ml-2 text-[12px] text-muted">no proof in this block</span>}
            </Field>
            <Field label="Finalization reward">
              <Prov p={P.bs("reward_breakdown.finalization", d.fetched.blockscout)}>
                <Amount atto={r.finalizationReward} />
              </Prov>
            </Field>
            <Field label="Burnt reward">
              <Prov p={P.bs("reward_breakdown.burnt", d.fetched.blockscout)}>
                <Amount atto={r.burntReward} />
              </Prov>
              <span className="ml-2 text-[12px] text-muted">not paid out</span>
            </Field>
            <Field label="Gross reward allocation" chip={<EvidenceChip kind="analysis" compact />}>
              <Amount atto={r.grossAllocation} />
            </Field>
            <Field label="Paid-out allocation" chip={<EvidenceChip kind="analysis" compact />}>
              <Amount atto={r.paidOut} /> <span className="ml-1 text-[12px] text-muted">net new issuance</span>
            </Field>
          </dl>
          <h3 className="label mt-6 mb-1">Transaction fees</h3>
          <dl>
            <Field label="Burnt fees (base fee)">{r.burntFees != null ? <Amount atto={r.burntFees} /> : <span className="text-muted">—</span>}</Field>
            <Field label="Priority fees (tips)">{r.priorityFees != null ? <Amount atto={r.priorityFees} /> : <span className="text-muted">—</span>}</Field>
          </dl>
        </Panel>
        <Panel title="Reconciliation" chip={<EvidenceChip kind="observed" />} className="xl:col-span-7" as="div">
          <ReconciliationStrip b={b} next={d.nextQ.data?.withdrawals ?? null} nextState={nextState} />
        </Panel>
      </div>
    </div>
  );
}

function TransactionsTab({ b, d }: { b: PoUWBlock; d: BlockDetailData }) {
  const txs = d.raw && Array.isArray(d.raw.transactions) ? d.raw.transactions : [];
  const list = txs.filter((t): t is Exclude<(typeof txs)[number], string> => typeof t !== "string").slice(0, 50);
  return (
    <Panel
      title="Transactions"
      as="div"
      actions={
        <a href={`${EXTERNAL_EXPLORER}/block/${b.height}`} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 text-[13px]">
          All on testnet.qmsscan.io <ExternalLink size={12} strokeWidth={1.5} aria-hidden />
        </a>
      }
    >
      {b.txCount === 0 ? (
        <p className="text-[13px] text-muted">This block has no transactions.</p>
      ) : (
        <>
          <p className="mb-3 text-[12px] text-muted">
            {b.txCount > 50 ? `First 50 of ${formatInteger(b.txCount)}` : `${b.txCount} transaction${b.txCount === 1 ? "" : "s"}`}. Details open on testnet.qmsscan.io.
          </p>
          <div className="-mx-4 overflow-x-auto lg:-mx-6">
            <table className="w-full min-w-[640px] text-[14px]">
              <caption className="sr-only">Transactions in block {formatHeight(b.height)}</caption>
              <thead>
                <tr className="h-8 border-b border-line">
                  <th scope="col" className="label px-3 text-left">#</th>
                  <th scope="col" className="label px-3 text-left">Hash</th>
                  <th scope="col" className="label px-3 text-left">From</th>
                  <th scope="col" className="label px-3 text-left">To</th>
                  <th scope="col" className="label px-3 text-right">Value (QMS)</th>
                </tr>
              </thead>
              <tbody>
                {list.map((t, i) => (
                  <tr key={t.hash} className="h-10 border-b border-line last:border-b-0 hover:bg-raised">
                    <td className="num px-3 text-muted">{i}</td>
                    <td className="px-3">
                      <a href={externalTx(t.hash)} target="_blank" rel="noreferrer noopener" className="num inline-flex items-center gap-1" title={t.hash}>
                        {shortHash(t.hash)} <ExternalLink size={12} strokeWidth={1.5} aria-label="(opens testnet.qmsscan.io)" />
                      </a>
                    </td>
                    <td className="px-3">
                      <span className="num text-muted" title={t.from}>
                        {shortHash(t.from)}
                      </span>
                    </td>
                    <td className="px-3">
                      {t.to ? (
                        <span className="num text-muted" title={t.to}>
                          {shortHash(t.to)}
                        </span>
                      ) : (
                        <span className="text-muted">Contract creation</span>
                      )}
                    </td>
                    <td className="px-3 text-right">
                      <Amount atto={BigInt(t.value)} unit={false} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </Panel>
  );
}

// ------------------------------------------------------------ page

export function BlockDetail({ height, initial }: { height: number; initial?: BlockInitial | null }) {
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const tabParam = sp.get("tab");
  const tab: TabId = TABS.some((t) => t.id === tabParam) ? (tabParam as TabId) : "overview";
  const d = useBlockDetail(height, initial, { qubo: tab === "mining", next: tab === "rewards" });
  const b = d.block;

  const notFound = d.rpcQ.isError && isQmsDataError(d.rpcQ.error) && d.rpcQ.error.kind === "not_found";

  return (
    <>
      <BlockHeaderBar height={height} d={d} />
      {notFound ? (
        <Panel as="div">
          <p className="text-[14px]">
            Block {formatHeight(height)} has not been produced yet{d.head != null ? `; the head is ${formatHeight(d.head)}` : ""}.
          </p>
          {d.head != null && (
            <p className="mt-2 text-[13px]">
              <Link href={`/block/${d.head}`}>Go to the latest block</Link>
            </p>
          )}
        </Panel>
      ) : d.rpcQ.isError ? (
        <Unavailable reason={describeError(d.rpcQ.error)} onRetry={() => void d.rpcQ.refetch()} />
      ) : (
        <Tabs.Root
          value={tab}
          onValueChange={(v) => {
            const q = new URLSearchParams(sp.toString());
            if (v === "overview") q.delete("tab");
            else q.set("tab", v);
            router.replace(`${pathname}${q.size ? `?${q}` : ""}`, { scroll: false });
          }}
          activationMode="manual"
        >
          <Tabs.List aria-label="Block sections" className="mb-4 flex overflow-x-auto border-b border-line max-md:gap-1 max-md:border-b-0 md:mb-6">
            {TABS.map((t) => (
              <Tabs.Trigger
                key={t.id}
                value={t.id}
                className={cx(
                  "relative h-10 shrink-0 whitespace-nowrap px-3 text-[14px] text-muted hover:text-text",
                  "data-[state=active]:text-text md:data-[state=active]:after:absolute md:data-[state=active]:after:inset-x-3 md:data-[state=active]:after:bottom-[-1px] md:data-[state=active]:after:h-0.5 md:data-[state=active]:after:bg-accent",
                  "max-md:h-11 max-md:rounded-[4px] max-md:border max-md:border-line max-md:data-[state=active]:border-line-strong max-md:data-[state=active]:bg-raised",
                )}
              >
                {t.label}
              </Tabs.Trigger>
            ))}
          </Tabs.List>
          {!b ? (
            <LoadingBlock lines={8} label="Loading block" />
          ) : (
            <>
              <Tabs.Content value="overview">
                <OverviewTab b={b} d={d} />
              </Tabs.Content>
              <Tabs.Content value="mining">
                <MiningTab b={b} d={d} />
              </Tabs.Content>
              <Tabs.Content value="rewards">
                <RewardsTab b={b} d={d} />
              </Tabs.Content>
              <Tabs.Content value="transactions">
                <TransactionsTab b={b} d={d} />
              </Tabs.Content>
            </>
          )}
        </Tabs.Root>
      )}
    </>
  );
}
