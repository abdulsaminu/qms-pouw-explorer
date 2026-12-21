"use client";
import * as T from "@radix-ui/react-tooltip";
import * as P from "@radix-ui/react-popover";
import { X } from "lucide-react";
import { cloneElement, isValidElement, useSyncExternalStore, type ReactElement, type ReactNode } from "react";

export function TooltipProvider({ children }: { children: ReactNode }) {
  return (
    <T.Provider delayDuration={250} skipDelayDuration={200}>
      {children}
    </T.Provider>
  );
}

/**
 * True on devices whose primary input cannot hover (phones, most tablets).
 * False during server rendering and hydration, so markup matches.
 */
const TOUCH_QUERY = "(hover: none) and (pointer: coarse)";
function subscribe(cb: () => void) {
  if (typeof matchMedia === "undefined") return () => {};
  const m = matchMedia(TOUCH_QUERY);
  m.addEventListener("change", cb);
  return () => m.removeEventListener("change", cb);
}
export function useTouch(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => typeof matchMedia !== "undefined" && matchMedia(TOUCH_QUERY).matches,
    () => false,
  );
}

const CONTENT = "z-50 max-w-[320px] rounded-[4px] border border-line-strong bg-raised px-3 py-2 text-[12px] leading-[16px] text-text";

/**
 * Hover/focus tooltip on pointer devices; tap-to-open popover on touch
 * devices (Step 4 review, D10), so provenance (endpoint, field, retrieval
 * time, evidence class) is reachable without hover. The trigger must be
 * focusable; `asChild` keeps the child's own semantics.
 */
export function Tip({ content, children, side = "top" }: { content: ReactNode; children: ReactNode; side?: "top" | "bottom" | "left" | "right" | undefined }) {
  const touch = useTouch();
  if (touch) {
    const trigger = isValidElement(children) ? cloneElement(children as ReactElement<Record<string, unknown>>, { role: (children.props as { role?: string }).role ?? "button" }) : children;
    return (
      <P.Root>
        <P.Trigger asChild>{trigger}</P.Trigger>
        <P.Portal>
          <P.Content side={side} sideOffset={6} collisionPadding={8} className={`${CONTENT} pr-9`} style={{ boxShadow: "var(--popover-shadow)" }} data-testid="tap-popover">
            {content}
            <P.Close aria-label="Close" className="absolute right-1 top-1 inline-flex h-7 w-7 items-center justify-center rounded-[4px] text-muted hover:text-text">
              <X size={14} strokeWidth={1.5} />
            </P.Close>
          </P.Content>
        </P.Portal>
      </P.Root>
    );
  }
  return (
    <T.Root>
      <T.Trigger asChild>{children}</T.Trigger>
      <T.Portal>
        <T.Content side={side} sideOffset={6} collisionPadding={8} className={CONTENT} style={{ boxShadow: "var(--popover-shadow)" }}>
          {content}
        </T.Content>
      </T.Portal>
    </T.Root>
  );
}
