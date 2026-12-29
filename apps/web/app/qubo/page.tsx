import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Panel } from "@/components/ui/layout";
import { resolveTag } from "@/lib/serverBlock";

export const metadata: Metadata = { title: "QUBO Explorer" };
export const dynamic = "force-dynamic";

/** Opens the QUBO problem of the latest finalized block. */
export default async function QuboIndexPage() {
  const h = await resolveTag("finalized");
  if (h != null) redirect(`/qubo/${h}`);
  return (
    <Panel title="QUBO Explorer" id="qubo-index">
      <p className="text-[14px]">The latest finalized block is unavailable: RPC did not respond.</p>
      <p className="mt-2 text-[13px]">
        {/* A plain link: this page must be asked again, not shown from the router's cache. */}
        <a href="/qubo">Try again</a> or choose a block from <Link href="/blocks">Blocks</Link>.
      </p>
    </Panel>
  );
}
