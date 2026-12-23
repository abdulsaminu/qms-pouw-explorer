"use client";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useFinalized, useWindowBlocks } from "@/hooks/useNetwork";
import { serverView, useHealth } from "@/hooks/hydration";
import { useHydrated } from "@/lib/clock";
import { blockscout, describeError, tracked } from "@/lib/live/clients";
import { toListBlock, useLive, type ListBlock } from "@/lib/live/store";
import { formatHeight, shortHash } from "@/lib/format";
import { Button, Panel } from "../ui/layout";
import { EvidenceChip, FinalityBadge, Height, LifecycleSteps, PlaceholderBadge, RelativeTime, cx } from "../ui/primitives";
import { LoadingBlock, Unavailable } from "../ui/states";
import { DifficultyCell, GasCell, IndexingNote, NewBlocksPill, ReplacedTag, RewardCell, useEntering, useFrozenRows } from "./BlockRows";

const PAGE = 50;

/** Older pages come straight from Blockscout; the newest page is the live window. */
function useOlderPage(cursor: number | null) {
  const fin = useFinalized().data ?? null;
  const hydrated = useHydrated();
  const raw = useQuery({
    queryKey: ["blockscout", "blocks", cursor],
    enabled: cursor != null,
    queryFn: ({ signal }) => tracked("blockscout", () => blockscout.blocks({ cursor: cursor!, signal })),
    staleTime: 30_000,
  });
  const q = serverView(raw, hydrated);
  const rows: ListBlock[] = (q.data?.items ?? []).map((raw) =>
    toListBlock({ raw, firstSeenMs: Date.now(), seenUnfinalized: false, replacedHash: null, replacedAtMs: null, fromCache: false }, fin),
  );
  return { q, rows, next: q.data?.next ?? null };
}

function JumpToHeight() {
  const router = useRouter();
  const [v, setV] = useState("");
  const n = Number(v.replace(/,/g, ""));
  const valid = v.trim() !== "" && Number.isSafeInteger(n) && n >= 0;
  return (
    <form
      className="flex items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) router.push(`/block/${n}`);
      }}
    >
      <label htmlFor="jump" className="label whitespace-nowrap">
        Jump to height
      </label>
      <input
        id="jump"
        inputMode="numeric"
        value={v}
        onChange={(e) => setV(e.target.value)}
        placeholder="179949"
        aria-invalid={v !== "" && !valid}
        className="num h-9 w-32 rounded-[4px] border border-line-strong bg-surface px-2 outline-none max-md:h-11"
      />
      <Button type="submit" disabled={!valid}>
        Go
      </Button>
    </form>
  );
}

export function BlocksList() {
  const params = useSearchParams();
  const cursorParam = params.get("cursor");
  const cursor = cursorParam && /^\d+$/.test(cursorParam) ? Number(cursorParam) : null;
  const live = useWindowBlocks(PAGE, { holes: true });
  const older = useOlderPage(cursor);
  const health = useHealth().blockscout;
  const frozen = useFrozenRows(live);
  const rows = cursor == null ? frozen.shown : older.rows;
  const entering = useEntering(cursor == null ? frozen.shown : []);
  const loading = cursor == null ? live.length === 0 && health.status !== "down" : older.q.isPending;
  const error = cursor == null ? (live.length === 0 && health.status === "down" ? (health.lastError ?? "Blockscout not responding") : null) : older.q.isError ? describeError(older.q.error) : null;
  const bottom = rows.length ? rows[rows.length - 1]!.height : null;
  const top = rows.length ? rows[0]!.height : null;
  const nextCursor = cursor == null ? bottom : older.next;
  const check = () => useLive.getState().requestRefresh();

  return (
    <>
      <div className="mb-4 flex flex-wrap items-end gap-4 md:mb-6">
        <div>
          <nav aria-label="Breadcrumb" className="text-[12px] text-muted">
            Blocks
          </nav>
          <h1 className="text-[24px] leading-8 font-semibold">Blocks</h1>
        </div>
        <div className="ml-auto">
          <JumpToHeight />
        </div>
      </div>
      <Panel
        id="blocks"
        title={cursor == null ? "Latest blocks" : `Blocks below ${formatHeight(cursor)}`}
        chip={<EvidenceChip kind="observed" />}
        actions={<span className="hidden text-[12px] text-muted md:inline">{cursor == null ? "Updating live" : "Snapshot"}</span>}
      >
        {error ? (
          <Unavailable reason={error} onRetry={cursor == null ? check : () => void older.q.refetch()} />
        ) : loading ? (
          <LoadingBlock lines={8} label="Loading blocks" />
        ) : (
          <div className="relative -mx-4 lg:-mx-6" onPointerEnter={cursor == null ? frozen.hold : undefined} onPointerLeave={cursor == null ? frozen.release : undefined}>
            {cursor == null && <NewBlocksPill n={frozen.queued} onClick={frozen.release} />}
            {/* Desktop and tablet: dense table */}
            <div className="hidden overflow-x-auto md:block lg:overflow-visible">
              <table className="w-full min-w-[880px] text-[14px]">
                <caption className="sr-only">Blocks, newest first. Reward is the gross reward allocation in QMS, a testnet placeholder.</caption>
                <thead className="z-10 bg-surface lg:sticky lg:top-[92px]">
                  <tr className="h-8 border-b border-line">
                    <th scope="col" className="label px-3 text-left">Height</th>
                    <th scope="col" className="label px-3 text-left">Age</th>
                    <th scope="col" className="label px-3 text-left">Miner</th>
                    <th scope="col" className="label px-3 text-right">Txs</th>
                    <th scope="col" className="label px-3 text-right">Gas used</th>
                    <th scope="col" className="label px-3 text-right">Difficulty</th>
                    <th scope="col" className="label px-3 text-right">
                      <span className="inline-flex items-center gap-1.5">
                        Reward <PlaceholderBadge />
                      </span>
                    </th>
                    <th scope="col" className="label px-3 text-left">Finality</th>
                    <th scope="col" className="label hidden px-3 text-left lg:table-cell">Lifecycle</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((b) =>
                    b.indexing ? (
                      <tr key={b.height} className={cx("h-10 border-b border-line", entering.has(b.height) && "row-enter")} data-indexing="true">
                        <td className="px-3">
                          <Height h={b.height} glyph />
                        </td>
                        <td className="px-3" colSpan={7}>
                          <IndexingNote />
                        </td>
                        <td className="hidden px-3 lg:table-cell" />
                      </tr>
                    ) : (
                    <tr key={b.height} className={cx("h-10 border-b border-line hover:bg-raised", entering.has(b.height) && "row-enter")}>
                      <td className="px-3">
                        <span className="inline-flex items-center gap-2">
                          <Height h={b.height} glyph />
                          <ReplacedTag b={b} />
                        </span>
                      </td>
                      <td className="px-3 text-muted">
                        <RelativeTime unix={b.timestamp} />
                      </td>
                      <td className="px-3">
                        <span className="num whitespace-nowrap text-muted" title={b.miner}>
                          {shortHash(b.miner)}
                        </span>
                      </td>
                      <td className="num px-3 text-right">{b.txCount}</td>
                      <td className="px-3 text-right">
                        <GasCell b={b} />
                      </td>
                      <td className="px-3 text-right">
                        <DifficultyCell b={b} onCheck={check} />
                      </td>
                      <td className="px-3 text-right">
                        <RewardCell b={b} />
                      </td>
                      <td className="px-3">
                        <FinalityBadge finalized={b.finalized} known={b.finalityKnown} />
                      </td>
                      <td className="hidden px-3 lg:table-cell">
                        <LifecycleSteps enriched={b.enriched} finalized={b.finalized} compact />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {/* Mobile: two-line rows */}
            <ul className="md:hidden" aria-label="Blocks, newest first">
              {rows.map((b) =>
                b.indexing ? (
                  <li key={b.height} className="flex items-center gap-3 border-b border-line px-4 py-2.5" data-indexing="true">
                    <Height h={b.height} glyph className="font-medium" />
                    <span className="ml-auto">
                      <IndexingNote />
                    </span>
                  </li>
                ) : (
                <li key={b.height} className={cx("border-b border-line px-4 py-2.5", entering.has(b.height) && "row-enter")}>
                  <div className="flex items-center gap-2">
                    <Height h={b.height} glyph className="font-medium" />
                    <ReplacedTag b={b} />
                    <span className="ml-auto text-[12px] text-muted">
                      <RelativeTime unix={b.timestamp} />
                    </span>
                  </div>
                  <div className="mt-1 flex items-center gap-3 text-[12px] text-muted">
                    <span className="num" title={b.miner}>
                      {shortHash(b.miner)}
                    </span>
                    <span>
                      <span className="num">{b.txCount}</span> txs
                    </span>
                    <span className="ml-auto">
                      {b.enriched ? <FinalityBadge finalized={b.finalized} known={b.finalityKnown} /> : <DifficultyCell b={b} onCheck={check} />}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}
        <nav aria-label="Pagination" className="mt-4 flex flex-wrap items-center gap-3">
          {cursor != null && (
            <>
              <Link href="/blocks" className="text-[14px]">
                Newest
              </Link>
              {top != null && (
                <Link href={`/blocks?cursor=${top + PAGE + 1}`} className="text-[14px]">
                  Newer
                </Link>
              )}
            </>
          )}
          {top != null && bottom != null && (
            <span className="text-[12px] text-muted">
              Heights {formatHeight(bottom)}–{formatHeight(top)}
            </span>
          )}
          {nextCursor != null && nextCursor > 1 && (
            <Link href={`/blocks?cursor=${nextCursor}`} className="ml-auto text-[14px]">
              Older
            </Link>
          )}
        </nav>
      </Panel>
    </>
  );
}
