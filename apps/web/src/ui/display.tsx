import Link from "next/link";
import type { ReactNode } from "react";
import { cx } from "./cx";

export type CardProps = {
  title?: string;
  /** Dark wood look, for the one thing to read first. */
  dark?: boolean;
  /** Heading level for the title. Default 2. */
  headingLevel?: 2 | 3;
  className?: string;
  children: ReactNode;
};

/** A raised panel with an optional title. */
export function Card({ title, dark, headingLevel = 2, className, children }: CardProps) {
  const Heading = headingLevel === 2 ? "h2" : "h3";
  return (
    <section className={cx("bb-card", dark && "bb-card--dark", className)}>
      {title ? <Heading>{title}</Heading> : null}
      {children}
    </section>
  );
}

export type PageHeaderProps = {
  title: string;
  /** One calm line under the title. */
  subtitle?: string;
  /** Where "Back" goes. Leave out on a top-level screen. */
  backHref?: string;
  backLabel?: string;
  /** One action on the right, such as a Button. */
  action?: ReactNode;
};

/** The top of a screen: optional back link, the title (the page's only h1) and one action. */
export function PageHeader({
  title,
  subtitle,
  backHref,
  backLabel = "Back",
  action,
}: PageHeaderProps) {
  return (
    <header className="bb-header">
      {backHref ? (
        <div className="bb-header__top">
          <Link className="bb-header__back" href={backHref}>
            <span aria-hidden="true">&larr;</span> {backLabel}
          </Link>
        </div>
      ) : null}
      <div className="bb-header__title-row">
        <h1>{title}</h1>
        {action ? <div>{action}</div> : null}
      </div>
      {subtitle ? <p className="bb-header__sub">{subtitle}</p> : null}
    </header>
  );
}

export type BigNumberProps = {
  label: string;
  /** Already formatted text, such as "$1,240.00". Use "-" when there is no answer yet. */
  value: string;
  /** Small line under the number. */
  note?: string;
  tone?: "neutral" | "good" | "warn";
};

/** One large number with its label. The number uses tabular figures so digits line up. */
export function BigNumber({ label, value, note, tone = "neutral" }: BigNumberProps) {
  const empty = value === "-";
  return (
    <div className="bb-big">
      <span className="bb-big__label">{label}</span>
      <span
        className={cx(
          "bb-big__value",
          tone !== "neutral" && `bb-big__value--${tone}`,
          empty && "bb-big__value--empty",
        )}
      >
        {value}
      </span>
      {note ? <span className="bb-big__note">{note}</span> : null}
    </div>
  );
}

export type RowItem = { label: string; value: string };

export type RowsProps = { rows: RowItem[] };

/** A list of labels with their values on the right. */
export function Rows({ rows }: RowsProps) {
  return (
    <dl className="bb-rows">
      {rows.map((r) => (
        <div key={r.label}>
          <dt>{r.label}</dt>
          <dd>{r.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export type WorkingStep = { label: string; formula: string; value: string };

export type WorkingProps = {
  steps: WorkingStep[];
  /** Summary text. Default "How this was worked out". */
  title?: string;
  /** Start open. */
  defaultOpen?: boolean;
};

/** A closed-by-default disclosure that shows each step, its formula and its result. */
export function Working({ steps, title = "How this was worked out", defaultOpen }: WorkingProps) {
  return (
    <details className="bb-working" open={defaultOpen}>
      <summary>{title}</summary>
      <ol>
        {steps.map((s, i) => (
          <li key={`${i}-${s.label}`}>
            <span>{s.label}</span>
            <span className="bb-working__formula">{s.formula}</span>
            <span className="bb-working__value">{s.value}</span>
          </li>
        ))}
      </ol>
    </details>
  );
}

export type EmptyStateProps = {
  title: string;
  /** Plain words about what will be here. */
  children: ReactNode;
  /** An optional Button or ButtonLink. */
  action?: ReactNode;
};

/** What a screen shows when there is nothing to list yet. */
export function EmptyState({ title, children, action }: EmptyStateProps) {
  return (
    <div className="bb-empty">
      <svg className="bb-empty__icon" viewBox="0 0 56 56" fill="none" aria-hidden="true">
        <rect x="6" y="20" width="44" height="10" rx="3" fill="currentColor" opacity="0.25" />
        <rect x="6" y="20" width="44" height="10" rx="3" stroke="currentColor" strokeWidth="3" />
        <path d="M12 30v16M44 30v16" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
        <path
          d="M14 14v4M22 12v6M30 14v4M38 12v6"
          stroke="currentColor"
          strokeWidth="3"
          strokeLinecap="round"
        />
      </svg>
      <h2>{title}</h2>
      <p>{children}</p>
      {action}
    </div>
  );
}

export type NoticeTone = "info" | "success" | "warning" | "error";

export type NoticeProps = {
  tone?: NoticeTone;
  title?: string;
  children: ReactNode;
};

/** A short message in the page. Errors are announced at once, the rest politely. */
export function Notice({ tone = "info", title, children }: NoticeProps) {
  return (
    <div
      className={cx("bb-notice", `bb-notice--${tone}`)}
      role={tone === "error" ? "alert" : "status"}
    >
      {title ? <strong>{title}</strong> : null}
      <span>{children}</span>
    </div>
  );
}

export type StickyReadoutProps = {
  label: string;
  /** Already formatted text. */
  value: string;
};

/** A compact bar that stays at the top while you scroll, so one answer stays in sight. */
export function StickyReadout({ label, value }: StickyReadoutProps) {
  return (
    <div className="bb-readout" role="status">
      <span className="bb-readout__label">{label}</span>
      <span className="bb-readout__value">{value}</span>
    </div>
  );
}
