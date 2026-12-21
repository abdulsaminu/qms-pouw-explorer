"use client";
import * as T from "@radix-ui/react-tooltip";
import type { ReactNode } from "react";

export function TooltipProvider({ children }: { children: ReactNode }) {
  return (
    <T.Provider delayDuration={250} skipDelayDuration={200}>
      {children}
    </T.Provider>
  );
}

/**
 * Hover/focus tooltip. The trigger must be focusable so keyboard users get
 * the same information; `asChild` keeps the child's own semantics.
 */
export function Tip({ content, children, side = "top" }: { content: ReactNode; children: ReactNode; side?: "top" | "bottom" | "left" | "right" }) {
  return (
    <T.Root>
      <T.Trigger asChild>{children}</T.Trigger>
      <T.Portal>
        <T.Content
          side={side}
          sideOffset={6}
          collisionPadding={8}
          className="z-50 max-w-[320px] rounded-[4px] border border-line-strong bg-raised px-3 py-2 text-[12px] leading-[16px] text-text"
          style={{ boxShadow: "var(--popover-shadow)" }}
        >
          {content}
        </T.Content>
      </T.Portal>
    </T.Root>
  );
}
