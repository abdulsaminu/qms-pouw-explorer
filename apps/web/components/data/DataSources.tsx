"use client";
import type { ReactNode } from "react";
import { useHealth } from "@/hooks/hydration";
import { useHydrated } from "@/lib/clock";
import type { Evidence } from "@/lib/evidence";
import { utc } from "@/lib/format";
import { useLive, type SourceKey } from "@/lib/live/store";
import { NETWORK } from "@/lib/network";
import { EvidenceChip, Hash } from "../ui/primitives";
import { Field, Panel } from "../ui/layout";

const SOURCES: { key: SourceKey; name: string; address: string; used: string; often: string }[] = [
  {
    key: "rpc",
    name: "RPC",
    address: NETWORK.rpcUrl,
    used: "Head, safe and finalized heights, block headers, withdrawals, and the genesis check.",
    often: "Finalized height every 10 seconds. Block pages read it when opened.",
  },
  {
    key: "blockscout",
    name: "Blockscout",
    address: NETWORK.blockscoutApiUrl,
    used: "Difficulty, nonce, reward shares, fees, recent blocks and average block time. A WebSocket announces new blocks where it is available.",
    often: "Network figures every 30 seconds. Up to 500 recent blocks are loaded once, then new ones are added.",
  },
  {
    key: "qubo",
    name: "QUBO service",
    address: `${NETWORK.quboProxyBase} on this site`,
    used: "The problem's published facts, the reported solution and objective, and the coefficient matrix.",
    often: "Only for the blocks you look at. A matrix is downloaded only when you ask for it.",
  },
];

const LABELS: { kind: Evidence; text: string }[] = [
  { kind: "observed", text: "A source reported this value and it is shown as reported. That does not make it a documented QMS rule." },
  { kind: "calculated", text: "This explorer worked the value out from reported data, for example a recomputed objective, a reward total or a distance between heights." },
  { kind: "unavailable", text: "No source reports the value, or the source did not answer. Nothing is estimated in its place." },
  { kind: "unverified", text: "The value is shown as reported, but this explorer has not checked it or confirmed what it means. Examples are the nonce, the instance hash and the “safe” height." },
];

function SourceTable() {
  const health = useHealth();
  return (
    <div className="relative overflow-x-auto" tabIndex={0} role="region" aria-label="Data sources">
      <table className="w-full min-w-[820px] text-[13px]">
        <caption className="sr-only">Each data source, what it is used for, how often it is read and whether it is responding to this tab.</caption>
        <thead>
          <tr className="h-8 border-b border-line">
            {["Source", "Used for", "How often", "Status in this tab"].map((h) => (
              <th key={h} scope="col" className="label px-3 text-left">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {SOURCES.map((s) => {
            const h = health[s.key];
            return (
              <tr key={s.key} className="border-b border-line align-top last:border-b-0">
                <th scope="row" className="px-3 py-3 text-left font-medium">
                  {s.name}
                  <span className="mt-1 block font-mono text-[12px] font-normal break-all text-muted">{s.address}</span>
                </th>
                <td className="max-w-[320px] px-3 py-3 text-muted">{s.used}</td>
                <td className="max-w-[260px] px-3 py-3 text-muted">{s.often}</td>
                <td className="px-3 py-3" data-status={s.key}>
                  {h.status === "ok" ? "Responding" : h.status === "down" ? "Unavailable" : s.key === "qubo" ? "Not used yet" : "Checking"}
                  {h.lastOkMs != null && <span className="block text-[12px] text-muted">last success {utc(Math.floor(h.lastOkMs / 1000))}</span>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

const Points = ({ items }: { items: ReactNode[] }) => (
  <ul className="list-disc space-y-2 pl-5 text-[14px]">
    {items.map((x, i) => (
      <li key={i}>{x}</li>
    ))}
  </ul>
);

export function DataSources() {
  const reset = useLive((s) => s.genesis === "reset");
  const hydrated = useHydrated();
  return (
    <>
      <div className="mb-4 max-w-[760px] md:mb-6">
        <h1 className="text-[24px] leading-8 font-semibold">Data sources</h1>
        <p className="mt-1 text-[14px] text-muted">Where every figure comes from, what this explorer checks, and what it does not.</p>
      </div>
      <div className="space-y-4 md:space-y-6">
        <Panel title="Sources" id="sources">
          <SourceTable />
          <p className="mt-3 text-[12px] text-muted">
            Your browser reads RPC and Blockscout directly. The QUBO service does not allow that, so this site fetches its data for you and passes the matrix on unchanged. This explorer only reads: it has no accounts, wallets or database.
          </p>
        </Panel>
        <Panel title="Evidence labels" id="labels">
          <dl className="space-y-3">
            {LABELS.map((l) => (
              <div key={l.kind} className="grid gap-1 sm:grid-cols-[140px_1fr]">
                <dt>
                  <EvidenceChip kind={l.kind} />
                </dt>
                <dd className="text-[14px]">{l.text}</dd>
              </div>
            ))}
          </dl>
        </Panel>
        <div className="grid gap-4 md:gap-6 xl:grid-cols-2">
          <Panel title="What “Objective verified” means" id="verified">
            <Points
              items={[
                "Your browser downloaded the published matrix and recomputed the objective of the reported solution with exact integers. The result equals the reported value.",
                "It does not verify the mining lottery, the winning nonce, the solver-state hash, the instance hash or consensus.",
                "It does not show that the solution is the best possible one.",
              ]}
            />
          </Panel>
          <Panel title="Known limits" id="limits">
            <Points
              items={[
                "Net issuance is not shown, because the sources do not report total new supply.",
                "Rewards cover up to 500 recent blocks, not the whole chain.",
                "QMS data services limit how many requests one address can make. When that happens, figures are marked unavailable or out of date.",
                "Finality lag is measured only while a tab is open.",
              ]}
            />
          </Panel>
        </div>
        <Panel title="Network" id="network">
          <dl>
            <Field label="Name">{NETWORK.name}</Field>
            <Field label="Chain ID">
              <span className="num">{NETWORK.chainId}</span>
            </Field>
            <Field label="Expected genesis">
              <Hash value={NETWORK.genesisHash} label="genesis hash" />
            </Field>
            <Field label="Genesis check">{hydrated && reset ? "Different: the network was restarted, so its data is not shown" : "Compared with RPC when the site opens, then every 10 minutes"}</Field>
          </dl>
        </Panel>
      </div>
    </>
  );
}
