import Link from "next/link";
import type { ReactNode } from "react";
import { PERIODS, PERIOD_LABELS, type Period } from "@/lib/numbers";
import { cx } from "@/ui";
import s from "./numbers.module.css";

/** The period switch: three links, so it works with no script and keeps the page address. */
export function PeriodSwitch({ period }: { period: Period }) {
  return (
    <nav aria-label="Time period">
      <ul className={s.periods}>
        {PERIODS.map((p) => (
          <li key={p} className={s.periodItem}>
            <Link
              className={s.period}
              href={p === "90d" ? "/app/more/numbers" : `/app/more/numbers?period=${p}`}
              aria-current={p === period ? "page" : undefined}
            >
              {PERIOD_LABELS[p]}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

export type FigureProps = { label: string; value: string; note?: string };

/** One number, its name, and one plain line about it. */
export function Figure({ label, value, note }: FigureProps) {
  return (
    <li className={s.figure}>
      <span className={s.label}>{label}</span>
      <span className={s.value}>{value}</span>
      {note ? <span className={s.note}>{note}</span> : null}
    </li>
  );
}

export function Figures({ label, children }: { label: string; children: ReactNode }) {
  return (
    <ul className={s.figures} aria-label={label}>
      {children}
    </ul>
  );
}

/**
 * A bar drawn only for the eye: the figure is always written next to it.
 * Drawn as a small picture whose width is an attribute, not a style: the
 * page's content policy refuses style attributes (docs/DECISIONS.md).
 */
export function Bar({
  percent,
  kind = "good",
}: {
  percent: number;
  kind?: "good" | "loss" | "quoted";
}) {
  return (
    <svg className={s.track} aria-hidden="true" focusable="false">
      <rect
        className={cx(s.fill, kind === "loss" && s.fillLoss, kind === "quoted" && s.fillQuoted)}
        width={`${percent}%`}
        height="100%"
        rx="6"
      />
    </svg>
  );
}
