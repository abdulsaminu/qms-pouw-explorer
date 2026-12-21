import { Hero, WhatIsThis } from "@/components/overview/Hero";
import { LiveStream } from "@/components/overview/LiveStream";
import { NetworkTiles } from "@/components/overview/NetworkTiles";

/** Overview: useful work first, then the live block stream and network tiles (Phase 3). */
export default function OverviewPage() {
  return (
    <>
      <div className="mb-4 md:mb-6">
        <h1 className="text-[24px] leading-8 font-semibold">Overview</h1>
        <p className="text-[13px] text-muted">Proof-of-Useful-Work on QMS Testnet 2: the problems miners solve, block by block.</p>
      </div>
      <div className="grid grid-cols-4 gap-4 md:grid-cols-8 md:gap-6 xl:grid-cols-12">
        <Hero />
        <WhatIsThis />
        <LiveStream />
        <NetworkTiles />
      </div>
    </>
  );
}
