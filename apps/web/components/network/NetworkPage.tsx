"use client";
import type { ReactNode } from "react";
import { useHydrated } from "@/lib/clock";
import { useLive } from "@/lib/live/store";
import { Panel } from "../ui/layout";

/** Heading and reset protection shared by the network pages: after a testnet restart they show no data at all. */
export function NetworkPage({ title, intro, children }: { title: string; intro: ReactNode; children: ReactNode }) {
  const reset = useLive((s) => s.genesis === "reset");
  const hydrated = useHydrated();
  return (
    <>
      <div className="mb-4 max-w-[760px] md:mb-6">
        <h1 className="text-[24px] leading-8 font-semibold">{title}</h1>
        <p className="mt-1 text-[14px] text-muted">{intro}</p>
      </div>
      {hydrated && reset ? (
        <Panel as="div">
          <p className="text-[14px]">Unavailable: the network was restarted, and this explorer is not configured for the new one.</p>
        </Panel>
      ) : (
        children
      )}
    </>
  );
}
