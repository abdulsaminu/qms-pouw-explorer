"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { ChevronDown, Moon, Search, Sun, LayoutGrid, Rows3, Activity, Coins, Home } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useDepth, useFinalized, useHead, useLatestDifficulty, useStats } from "@/hooks/useNetwork";
import { DEPTH_NOTE, DEPTH_STALE_NOTE, type Depth } from "@/lib/depth";
import { useLive, type SourceHealth, type SourceKey } from "@/lib/live/store";
import { formatDuration, formatHeight, formatInteger, utc } from "@/lib/format";
import { NETWORK_CHIP, STANDIN } from "@/lib/network";
import { EVIDENCE } from "@/lib/evidence";
import { CellGlyph, cx } from "../ui/primitives";
import { Notice } from "../ui/layout";
import { Tip } from "../ui/Tooltip";
import { SearchPalette, usePalette } from "./SearchPalette";
import { useHealth } from "@/hooks/hydration";
import { LATER_STAGE, NAV, isActive } from "./nav";

// ------------------------------------------------------------ wordmark + chips

function Wordmark({ short = false }: { short?: boolean }) {
  return (
    <Link href="/" className="flex items-center gap-2 text-text hover:no-underline">
      <CellGlyph size={18} />
      <span className="whitespace-nowrap text-[15px] font-semibold">{short ? "PoUW Explorer" : "QMS PoUW Explorer"}</span>
      {!short && <span className="micro rounded-[4px] border border-line px-1.5 py-0.5 text-muted">Independent</span>}
    </Link>
  );
}

function NetworkChip({ short = false }: { short?: boolean }) {
  return (
    <span className="micro inline-flex h-6 items-center whitespace-nowrap rounded-[4px] border border-line px-2 text-muted" title="QMS Testnet 2, chain id 19480">
      {short ? NETWORK_CHIP.short : NETWORK_CHIP.long}
    </span>
  );
}

// ------------------------------------------------------------ theme

export const THEME_SCRIPT = `try{var t=localStorage.getItem("theme");if(t==="light"||t==="dark")document.documentElement.dataset.theme=t}catch(e){}`;

function ThemeToggle() {
  const [theme, setTheme] = useState<"dark" | "light">("dark");
  useEffect(() => setTheme(document.documentElement.dataset.theme === "light" ? "light" : "dark"), []);
  const next = theme === "dark" ? "light" : "dark";
  return (
    <button
      type="button"
      onClick={() => {
        document.documentElement.dataset.theme = next;
        try {
          localStorage.setItem("theme", next);
        } catch {
          /* ignore */
        }
        setTheme(next);
      }}
      className="inline-flex h-9 w-9 items-center justify-center rounded-[4px] text-muted hover:bg-raised hover:text-text"
      aria-label={`Switch to ${next} theme`}
    >
      {theme === "dark" ? <Sun size={16} strokeWidth={1.5} /> : <Moon size={16} strokeWidth={1.5} />}
    </button>
  );
}

// ------------------------------------------------------------ nav

function NavLink({ item, pathname, className }: { item: (typeof NAV)[number]; pathname: string; className?: string }) {
  const active = isActive(pathname, item.href);
  const content = (
    <>
      {item.glyph && <CellGlyph size={12} />}
      {item.label}
    </>
  );
  if (!item.available)
    return (
      <Tip content={LATER_STAGE} side="bottom">
        <span tabIndex={0} role="link" aria-disabled="true" aria-label={`${item.label}, ${LATER_STAGE.toLowerCase()}`} className={cx("inline-flex h-14 cursor-not-allowed items-center gap-1.5 whitespace-nowrap px-2.5 text-[14px] text-faint", className)}>
          {content}
        </span>
      </Tip>
    );
  return (
    <Link
      href={item.href}
      aria-current={active ? "page" : undefined}
      className={cx(
        "relative inline-flex h-14 items-center gap-1.5 whitespace-nowrap px-2.5 text-[14px] hover:text-text hover:no-underline",
        active ? "text-text after:absolute after:inset-x-2.5 after:bottom-0 after:h-0.5 after:bg-accent" : "text-muted",
        className,
      )}
    >
      {content}
    </Link>
  );
}

function MoreMenu({ pathname }: { pathname: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);
  const rest = NAV.slice(2);
  const activeInRest = rest.some((i) => isActive(pathname, i.href));
  return (
    <div ref={ref} className="relative xl:hidden">
      <button type="button" aria-expanded={open} aria-haspopup="true" onClick={() => setOpen(!open)} className={cx("inline-flex h-14 items-center gap-1 px-2.5 text-[14px]", activeInRest ? "text-text" : "text-muted hover:text-text")}>
        More <ChevronDown size={14} strokeWidth={1.5} aria-hidden />
      </button>
      {open && (
        <div className="absolute left-0 top-full z-40 w-52 rounded-[6px] border border-line-strong bg-surface py-1" style={{ boxShadow: "var(--popover-shadow)" }}>
          {rest.map((i) =>
            i.available ? (
              <Link key={i.href} href={i.href} onClick={() => setOpen(false)} aria-current={isActive(pathname, i.href) ? "page" : undefined} className="block px-3 py-2 text-[14px] text-text hover:bg-raised hover:no-underline">
                {i.label}
              </Link>
            ) : (
              <span key={i.href} aria-disabled="true" className="flex items-center justify-between px-3 py-2 text-[14px] text-faint">
                {i.label}
                <span className="micro">Later stage</span>
              </span>
            ),
          )}
        </div>
      )}
    </div>
  );
}

function TopBar() {
  const pathname = usePathname();
  const open = usePalette((s) => s.setOpen);
  return (
    <header className="sticky top-0 z-30 hidden h-14 border-b border-line bg-bg/95 backdrop-blur lg:block">
      <div className="mx-auto flex h-14 max-w-[1424px] items-center gap-4 px-6 xl:px-8">
        <Wordmark />
        <nav aria-label="Primary" className="flex items-center">
          {NAV.slice(0, 2).map((i) => (
            <NavLink key={i.href} item={i} pathname={pathname} />
          ))}
          {NAV.slice(2).map((i) => (
            <NavLink key={i.href} item={i} pathname={pathname} className="hidden xl:inline-flex" />
          ))}
          <MoreMenu pathname={pathname} />
        </nav>
        <button type="button" onClick={() => open(true)} aria-label="Search" className="ml-auto inline-flex h-9 w-9 items-center justify-center rounded-[4px] text-muted hover:bg-raised hover:text-text xl:hidden">
          <Search size={16} strokeWidth={1.5} aria-hidden />
        </button>
        <button type="button" onClick={() => open(true)} className="ml-auto hidden h-9 w-full max-w-[280px] items-center gap-2 rounded-[4px] border border-line bg-surface px-3 text-[13px] text-muted hover:border-line-strong xl:inline-flex">
          <Search size={14} strokeWidth={1.5} aria-hidden />
          <span className="flex-1 truncate text-left">Search height, hash, address</span>
          <span className="sr-only">(Control K)</span>
          <kbd className="micro rounded-[4px] border border-line px-1.5 text-muted">⌘K</kbd>
        </button>
        <span className="hidden xl:inline-flex">
          <NetworkChip />
        </span>
        <span className="xl:hidden">
          <NetworkChip short />
        </span>
        <ThemeToggle />
      </div>
    </header>
  );
}

// ------------------------------------------------------------ status

const SOURCES: { key: SourceKey; label: string }[] = [
  { key: "rpc", label: "RPC" },
  { key: "blockscout", label: "Blockscout" },
  { key: "qubo", label: "QUBO" },
];

const ROLE_TEXT = {
  leader: "Network polling: this tab (shared with your other open tabs)",
  follower: "Network polling: shared from another open tab",
  solo: "Network polling: this tab",
} as const;

function HealthDot({ k, label, h }: { k: SourceKey; label: string; h: SourceHealth }) {
  const role = useLive((s) => s.role);
  const color = h.status === "ok" ? "bg-text" : h.status === "down" ? "bg-unavailable" : "bg-line-strong";
  const state = h.status === "ok" ? "responding" : h.status === "down" ? "unavailable" : k === "qubo" ? "not used yet on this page" : "checking";
  return (
    <Tip
      content={
        <div className="space-y-0.5">
          <div className="font-medium">
            {label}: {state}
          </div>
          {h.lastOkMs && <div className="text-muted">last success {utc(Math.floor(h.lastOkMs / 1000))}</div>}
          {h.status === "down" && h.lastError && <div className="text-muted">{h.lastError}</div>}
          <div className="text-muted">{ROLE_TEXT[role]}</div>
          <div className="text-muted">The full source table arrives with the About &amp; data page.</div>
        </div>
      }
    >
      <span tabIndex={0} role="img" className="inline-flex items-center gap-1" aria-label={`${label} ${state}`}>
        <span aria-hidden className={cx("inline-block h-2 w-2 rounded-full", color, h.status === "down" && "ring-1 ring-unavailable")} />
        <span className="micro text-muted">{label}</span>
      </span>
    </Tip>
  );
}

function useStatus() {
  const head = useHead();
  const fin = useFinalized();
  const stats = useStats();
  const difficulty = useLatestDifficulty();
  const health = useHealth();
  const depth = useDepth();
  return { head: head.data, finalized: fin.data, avgMs: stats.data?.average_block_time ?? null, difficulty, health, depth };
}

function Fig({ label, value }: { label: string; value: ReactNode }) {
  return (
    <span className="inline-flex items-baseline gap-1.5 whitespace-nowrap">
      <span className="micro uppercase tracking-[0.04em] text-muted">{label}</span>
      <span className="num text-text">{value ?? <span className="text-muted">—</span>}</span>
    </span>
  );
}

function DepthValue({ d }: { d: Depth }) {
  if (d.value != null)
    return (
      <Tip content={DEPTH_NOTE}>
        <span tabIndex={0}>{d.value}</span>
      </Tip>
    );
  if (d.reason === "loading") return <span className="text-muted">—</span>;
  return (
    <Tip content={DEPTH_STALE_NOTE}>
      <span tabIndex={0} className="text-muted" aria-label={`Unknown. ${DEPTH_STALE_NOTE}`}>
        —
      </span>
    </Tip>
  );
}

function StatusStrip() {
  const s = useStatus();
  return (
    <div className="sticky top-14 z-20 hidden h-9 border-b border-line bg-surface lg:block" role="region" aria-label="Network status">
      <div className="mx-auto flex h-9 max-w-[1424px] items-center gap-5 overflow-hidden px-6 xl:px-8" aria-live="off">
        <Fig label="Head" value={s.head != null ? <Link href={`/block/${s.head}`}>{formatHeight(s.head)}</Link> : null} />
        <Fig label="Finalized" value={s.finalized != null ? <Link href={`/block/${s.finalized}`}>{formatHeight(s.finalized)}</Link> : null} />
        <Fig label="Unfinalized depth" value={<DepthValue d={s.depth} />} />
        <Fig label="Avg block time" value={s.avgMs != null ? formatDuration(s.avgMs) : null} />
        <span className="hidden lg:inline-flex">
          <Fig label="Difficulty" value={s.difficulty != null ? formatInteger(s.difficulty) : null} />
        </span>
        <span className="ml-auto flex items-center gap-3">
          {SOURCES.map((x) => (
            <HealthDot key={x.key} k={x.key} label={x.label} h={s.health[x.key]} />
          ))}
        </span>
      </div>
    </div>
  );
}

// ------------------------------------------------------------ mobile

function MobileHeader() {
  const open = usePalette((s) => s.setOpen);
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    let last = window.scrollY;
    const on = () => {
      const y = window.scrollY;
      setHidden(y > last && y > 80);
      last = y;
    };
    window.addEventListener("scroll", on, { passive: true });
    return () => window.removeEventListener("scroll", on);
  }, []);
  return (
    <header className={cx("sticky top-0 z-30 h-[84px] transition-transform duration-200 lg:hidden", hidden && "-translate-y-[52px]")}>
      <div className="flex h-[52px] items-center gap-2 border-b border-line bg-bg px-4">
        <Wordmark short />
        <span className="micro rounded-[4px] border border-line px-1 text-muted">Independent</span>
        <span className="ml-auto">
          <NetworkChip short />
        </span>
        <button type="button" onClick={() => open(true)} aria-label="Search" className="inline-flex h-11 w-11 items-center justify-center text-muted">
          <Search size={18} strokeWidth={1.5} />
        </button>
      </div>
      <MobileTicker />
    </header>
  );
}

function MobileTicker() {
  const s = useStatus();
  const [open, setOpen] = useState(false);
  const worst = SOURCES.some((x) => s.health[x.key].status === "down") ? "down" : SOURCES.every((x) => x.key === "qubo" || s.health[x.key].status === "ok") ? "ok" : "unknown";
  return (
    <div className="relative border-b border-line bg-surface">
      <button type="button" aria-expanded={open} aria-controls="status-sheet" onClick={() => setOpen(!open)} className="flex h-8 w-full items-center gap-4 px-4">
        <span className="sr-only">Network status: </span>
        <Fig label="Head" value={s.head != null ? formatHeight(s.head) : null} />
        <Fig label="Finalized" value={s.finalized != null ? formatHeight(s.finalized) : null} />
        <span aria-hidden className={cx("ml-auto inline-block h-2 w-2 rounded-full", worst === "ok" ? "bg-text" : worst === "down" ? "bg-unavailable" : "bg-line-strong")} />
        <ChevronDown size={14} strokeWidth={1.5} className={cx("text-muted transition-transform", open && "rotate-180")} aria-hidden />
        <span className="sr-only">, show details</span>
      </button>
      {open && (
        <div id="status-sheet" className="absolute inset-x-0 top-8 z-40 grid grid-cols-2 gap-3 border-b border-line bg-surface px-4 py-3">
          <Fig label="Depth" value={<DepthValue d={s.depth} />} />
          <Fig label="Avg block" value={s.avgMs != null ? formatDuration(s.avgMs) : null} />
          <Fig label="Difficulty" value={s.difficulty != null ? formatInteger(s.difficulty) : null} />
          <span />
          {SOURCES.map((x) => (
            <span key={x.key} className="flex items-center gap-2 text-[12px]">
              <span aria-hidden className={cx("inline-block h-2 w-2 rounded-full", s.health[x.key].status === "ok" ? "bg-text" : s.health[x.key].status === "down" ? "bg-unavailable" : "bg-line-strong")} />
              {x.label}: {s.health[x.key].status === "ok" ? "responding" : s.health[x.key].status === "down" ? "unavailable" : "not checked yet"}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

function MobileTabBar() {
  const pathname = usePathname();
  const open = usePalette((s) => s.setOpen);
  const item = "flex h-16 flex-1 flex-col items-center justify-center gap-1 text-[11px]";
  return (
    <nav aria-label="Primary" className="fixed inset-x-0 bottom-0 z-30 flex border-t border-line bg-bg pb-[env(safe-area-inset-bottom)] lg:hidden">
      <Link href="/" aria-current={pathname === "/" ? "page" : undefined} className={cx(item, pathname === "/" ? "text-text" : "text-muted", "hover:no-underline")}>
        <Home size={20} strokeWidth={1.5} aria-hidden />
        Overview
      </Link>
      <Link href="/qubo" aria-current={isActive(pathname, "/qubo") ? "page" : undefined} className={cx(item, isActive(pathname, "/qubo") ? "text-text" : "text-muted", "hover:no-underline")}>
        <CellGlyph size={18} />
        QUBO
      </Link>
      <Link href="/blocks" aria-current={isActive(pathname, "/blocks") ? "page" : undefined} className={cx(item, isActive(pathname, "/blocks") ? "text-text" : "text-muted", "hover:no-underline")}>
        <Rows3 size={20} strokeWidth={1.5} aria-hidden />
        Blocks
      </Link>
      <Link href="/network/rewards" aria-current={isActive(pathname, "/network/rewards") ? "page" : undefined} className={cx(item, isActive(pathname, "/network/rewards") ? "text-text" : "text-muted", "hover:no-underline")}>
        <Coins size={20} strokeWidth={1.5} aria-hidden />
        Rewards
      </Link>
      <Link href="/network/finality" aria-current={isActive(pathname, "/network/finality") ? "page" : undefined} className={cx(item, isActive(pathname, "/network/finality") ? "text-text" : "text-muted", "hover:no-underline")}>
        <Activity size={20} strokeWidth={1.5} aria-hidden />
        Finality
      </Link>
      <button type="button" onClick={() => open(true)} className={cx(item, "text-muted")}>
        <Search size={20} strokeWidth={1.5} aria-hidden />
        Search
      </button>
    </nav>
  );
}

// ------------------------------------------------------------ footer

function Footer() {
  const [legend, setLegend] = useState(false);
  return (
    <footer className="mt-12 border-t border-line pb-24 lg:pb-0">
      <div className="mx-auto max-w-[1424px] px-4 py-6 md:px-6 xl:px-8">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-[13px] text-muted">
          <span className="text-muted" title={LATER_STAGE}>
            About &amp; data <span className="micro">(later stage)</span>
          </span>
          <button type="button" className="text-muted hover:text-text" aria-expanded={legend} aria-controls="evidence-legend" onClick={() => setLegend(!legend)}>
            Evidence classes
          </button>
          <span className="text-text">Independent project, not affiliated with QMS Network</span>
          <span className="text-muted" title="The repository is not public yet">
            GitHub <span className="micro">(not yet public)</span>
          </span>
          <span>Reward amounts are Testnet 2 placeholders</span>
        </div>
        {legend && (
          <dl id="evidence-legend" className="mt-4 grid gap-2 text-[13px] sm:grid-cols-2">
            {Object.values(EVIDENCE).map((e) => (
              <div key={e.word} className="flex gap-2">
                <dt className="w-5 text-center" aria-hidden>
                  {e.glyph}
                </dt>
                <dd className="text-muted">{e.full}</dd>
              </div>
            ))}
          </dl>
        )}
      </div>
    </footer>
  );
}

// ------------------------------------------------------------ global behaviour

function Shortcuts() {
  const router = useRouter();
  const open = usePalette((s) => s.setOpen);
  useEffect(() => {
    let g = 0;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const typing = !!t && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName));
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        open(true);
        return;
      }
      if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "g") {
        g = Date.now();
        return;
      }
      if (Date.now() - g < 1000) {
        g = 0;
        const item = NAV.find((n) => n.key === e.key && n.available);
        if (item) router.push(item.href);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [router, open]);
  return null;
}

function ResumedToast() {
  const at = useLive((s) => s.resumedAtMs);
  useEffect(() => {
    if (!at) return;
    const t = setTimeout(() => useLive.getState().setResumed(null), 3000);
    return () => clearTimeout(t);
  }, [at]);
  if (!at) return null;
  return (
    <div role="status" className="fixed bottom-20 left-1/2 z-50 -translate-x-1/2 rounded-[6px] border border-line-strong bg-raised px-4 py-2 text-[13px] lg:bottom-6" style={{ boxShadow: "var(--popover-shadow)" }}>
      Updated just now
    </div>
  );
}

function GlobalNotices() {
  const genesis = useLive((s) => s.genesis);
  const detail = useLive((s) => s.genesisDetail);
  return (
    <div className="mb-4 space-y-2 empty:hidden">
      {STANDIN && (
        <Notice id="standin" fixed>
          <strong className="font-medium">Synthetic data.</strong> This build is connected to the local development stand-in, not to QMS Testnet 2. Heights, hashes, rewards and timings are generated.
        </Notice>
      )}
      {genesis === "reset" && (
        <Notice id="reset" fixed tone="warn">
          <strong className="font-medium">Network restarted.</strong> The RPC reports a different genesis than this explorer is configured for, so stored data is ignored. {detail}
        </Notice>
      )}
    </div>
  );
}

export function Shell({ children }: { children: ReactNode }) {
  return (
    <>
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[60] focus:rounded-[4px] focus:bg-accent focus:px-3 focus:py-2 focus:text-bg">
        Skip to content
      </a>
      <TopBar />
      <StatusStrip />
      <MobileHeader />
      <main id="main" className="mx-auto max-w-[1424px] px-4 pt-4 md:px-6 md:pt-6 xl:px-8">
        <GlobalNotices />
        {children}
      </main>
      <Footer />
      <MobileTabBar />
      <SearchPalette />
      <Shortcuts />
      <ResumedToast />
    </>
  );
}
