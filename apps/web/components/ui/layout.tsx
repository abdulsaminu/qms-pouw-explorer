"use client";
import { Info, X } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { cx } from "./primitives";

export function Panel({
  title,
  chip,
  actions,
  children,
  className,
  id,
  as: As = "section",
}: {
  title?: ReactNode | undefined;
  chip?: ReactNode | undefined;
  actions?: ReactNode | undefined;
  children: ReactNode;
  className?: string | undefined;
  id?: string | undefined;
  as?: "section" | "div";
}) {
  const headingId = id ? `${id}-title` : undefined;
  return (
    <As className={cx("min-w-0 rounded-[6px] border border-line bg-surface p-4 lg:p-6", className)} aria-labelledby={title ? headingId : undefined} id={id}>
      {(title || actions) && (
        <div className="mb-4 flex min-h-6 items-center gap-2">
          {title && (
            <h2 id={headingId} className="text-[16px] leading-6 font-semibold">
              {title}
            </h2>
          )}
          {chip}
          <div className="ml-auto flex items-center gap-2">{actions}</div>
        </div>
      )}
      {children}
    </As>
  );
}

export function Button({
  children,
  variant = "secondary",
  disabled,
  onClick,
  title,
  className,
  type = "button",
  ...rest
}: {
  children: ReactNode;
  variant?: "primary" | "secondary" | "ghost";
  disabled?: boolean;
  onClick?: (() => void) | undefined;
  title?: string | undefined;
  className?: string | undefined;
  type?: "button" | "submit";
  "aria-describedby"?: string;
}) {
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      title={title}
      {...rest}
      className={cx(
        "inline-flex h-9 min-h-9 items-center justify-center gap-2 rounded-[4px] px-3 text-[14px] font-medium max-md:min-h-11",
        variant === "primary" && "bg-accent text-bg hover:opacity-90",
        variant === "secondary" && "border border-line-strong text-text hover:bg-raised",
        variant === "ghost" && "text-muted hover:text-text",
        "disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:bg-transparent",
        className,
      )}
    >
      {children}
    </button>
  );
}

/** Notice bar: surface-raised, info icon, one sentence and a link. Dismissible per session unless `fixed`. */
export function Notice({ children, id, fixed = false, tone = "info" }: { children: ReactNode; id: string; fixed?: boolean | undefined; tone?: "info" | "warn" | undefined }) {
  const key = `notice:${id}`;
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    try {
      if (!fixed && sessionStorage.getItem(key) === "1") setHidden(true);
    } catch {
      /* storage unavailable: keep showing */
    }
  }, [fixed, key]);
  if (hidden) return null;
  return (
    <div role={tone === "warn" ? "alert" : "status"} className={cx("flex items-center gap-3 rounded-[6px] border bg-raised px-4 py-2.5 text-[13px]", tone === "warn" ? "border-pending/60" : "border-line")}>
      <Info size={16} strokeWidth={1.5} className={tone === "warn" ? "text-pending-fg" : "text-muted"} aria-hidden />
      <div className="min-w-0 flex-1">{children}</div>
      {!fixed && (
        <button
          type="button"
          aria-label="Dismiss notice for this session"
          className="inline-flex h-7 w-7 items-center justify-center rounded-[4px] text-muted hover:text-text"
          onClick={() => {
            try {
              sessionStorage.setItem(key, "1");
            } catch {
              /* ignore */
            }
            setHidden(true);
          }}
        >
          <X size={14} strokeWidth={1.5} />
        </button>
      )}
    </div>
  );
}

/** Label/value row used in detail panels. */
export function Field({ label, children, chip }: { label: ReactNode; children: ReactNode; chip?: ReactNode | undefined }) {
  return (
    <div className="grid grid-cols-1 gap-1 border-b border-line py-2.5 last:border-b-0 sm:grid-cols-[200px_1fr] sm:gap-4">
      <dt className="label flex items-center gap-2">
        {label}
        {chip}
      </dt>
      <dd className="min-w-0 text-[14px]">{children}</dd>
    </div>
  );
}
