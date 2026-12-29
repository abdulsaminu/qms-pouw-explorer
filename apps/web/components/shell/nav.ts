export interface NavItem {
  label: string;
  href: string;
  /** "g then <key>" shortcut */
  key?: string;
  glyph?: boolean;
}

/** Primary destinations (Phase 3, section 2). */
export const NAV: NavItem[] = [
  { label: "Overview", href: "/", key: "o" },
  { label: "QUBO Explorer", href: "/qubo", key: "q", glyph: true },
  { label: "Blocks", href: "/blocks", key: "b" },
  { label: "Rewards", href: "/network/rewards" },
  { label: "Finality", href: "/network/finality" },
];

export const isActive = (pathname: string, href: string) =>
  href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(`${href}/`) || (href === "/blocks" && pathname.startsWith("/block/"));
