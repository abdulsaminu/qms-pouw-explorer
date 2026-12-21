import type { Metadata } from "next";
import { Suspense } from "react";
import { BlocksList } from "@/components/blocks/BlocksList";
import { LoadingBlock } from "@/components/ui/states";

export const metadata: Metadata = { title: "Blocks" };

export default function BlocksPage() {
  return (
    <Suspense fallback={<LoadingBlock lines={8} label="Loading blocks" />}>
      <BlocksList />
    </Suspense>
  );
}
