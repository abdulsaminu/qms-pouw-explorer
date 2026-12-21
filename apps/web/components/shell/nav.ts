export interface NavItem {
  label: string;
  href: string;
  available: boolean;
  /** "g then <key>" shortcut */
  key?: string;
  glyph?: boolean;
}

/** Primary destinations (Phase 3, section 2). Only Overview and Blocks are built in Step 4. */
export const NAV: NavItem[] = [
  { label: "Overview", href: "/", available: true, key: "o" },
  { label: "QUBO Explorer", href: "/qubo", available: false, key: "q", glyph: true },
  { label: "Blocks", href: "/blocks", available: true, key: "b" },
  { label: "Mining", href: "/network/mining", available: false },
  { label: "Rewards", href: "/network/rewards", available: false },
  { label: "Finality", href: "/network/finality", available: false },
];

export const LATER_STAGE = "Available in a later stage";

export const isActive = (pathname: string, href: string) =>
  href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(`${href}/`) || (href === "/blocks" && pathname.startsWith("/block/"));
