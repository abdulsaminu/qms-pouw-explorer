"use client";
import Link from "next/link";
import { useWindowBlocks } from "@/hooks/useNetwork";
import { useHealth } from "@/hooks/hydration";
import { useLive } from "@/lib/live/store";
import { describeError } from "@/lib/live/clients";
import { Panel } from "../ui/layout";
import { EvidenceChip } from "../ui/primitives";
import { LoadingBlock, Unavailable } from "../ui/states";
import { NewBlocksPill, StreamRow, useEntering, useFrozenRows } from "../blocks/BlockRows";

/** Last 12 blocks (6 on mobile, by CSS), newest first, updating live. */
export function LiveStream() {
  const rows = useWindowBlocks(12, { holes: true });
  const health = useHealth().blockscout;
  const { shown, queued, hold, release } = useFrozenRows(rows);
  const entering = useEntering(shown);
  const checkAgain = () => useLive.getState().requestRefresh();

  return (
    <Panel
      id="stream"
      title="Live blocks"
      chip={<EvidenceChip kind="observed" />}
      className="col-span-4 md:col-span-8 xl:col-span-8"
      actions={
        <Link href="/blocks" className="text-[13px]">
          All blocks
        </Link>
      }
    >
      {shown.length === 0 ? (
        health.status === "down" ? (
          <Unavailable reason={health.lastError ?? "Blockscout not responding"} />
        ) : (
          <LoadingBlock lines={6} label="Loading recent blocks" />
        )
      ) : (
        <div className="relative -mx-4 lg:-mx-6" onPointerEnter={hold} onPointerLeave={release} onFocusCapture={hold} onBlurCapture={release}>
          <NewBlocksPill n={queued} onClick={release} />
          {health.status === "down" && (
            <div className="mx-4 mb-3 lg:mx-6">
              <Unavailable reason={`${health.lastError ?? "Blockscout not responding"}. Showing the last data received.`} compact />
            </div>
          )}
          <table className="w-full text-[14px]">
            <caption className="sr-only">Latest blocks, newest first</caption>
            <thead>
              <tr className="h-8 border-b border-line">
                <th scope="col" className="label px-3 text-left">Height</th>
                <th scope="col" className="label px-3 text-left">Age</th>
                <th scope="col" className="label hidden px-3 text-left md:table-cell">Miner</th>
                <th scope="col" className="label hidden px-3 text-right md:table-cell">Txs</th>
                <th scope="col" className="label px-3 text-right">Difficulty</th>
                <th scope="col" className="label hidden px-3 text-left sm:table-cell">Lifecycle</th>
              </tr>
            </thead>
            <tbody className="[&>tr:nth-child(n+7)]:max-md:hidden">
              {shown.map((b) => (
                <StreamRow key={b.height} b={b} entering={entering.has(b.height)} onCheck={checkAgain} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}
