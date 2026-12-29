import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { BlockDetail } from "@/components/blocks/BlockDetail";
import { LoadingBlock } from "@/components/ui/states";
import { formatHeight, parseHeight } from "@/lib/format";
import { prefetchBlock, resolveTag } from "@/lib/serverBlock";

type Params = { params: Promise<{ height: string }> };

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { height } = await params;
  const h = parseHeight(height);
  return { title: h != null ? `Block ${formatHeight(h)}` : "Block" };
}

/**
 * Block detail. Finalized blocks are server-rendered from a cached prefetch
 * (they cannot change); other blocks render client-side and update live.
 * "/block/latest" and "/block/finalized" resolve to a height.
 */
export default async function BlockPage({ params }: Params) {
  const { height } = await params;
  if (height === "latest" || height === "finalized") {
    const h = await resolveTag(height);
    if (h != null) redirect(`/block/${h}`);
  }
  const h = parseHeight(height);
  if (h == null) notFound();
  const initial = await prefetchBlock(h);
  return (
    <Suspense fallback={<LoadingBlock lines={8} label="Loading block" />}>
      <BlockDetail height={h} initial={initial} />
    </Suspense>
  );
}
