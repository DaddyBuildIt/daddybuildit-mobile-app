import type { ReactNode } from "react";
import { cx } from "./cx";

export type ChipTone = "neutral" | "info" | "good" | "warn" | "danger";

export type StatusChipProps = {
  /** The colour. It never carries the meaning alone: the words do. */
  tone?: ChipTone;
  children: ReactNode;
};

/** A small label for a state, such as Draft or Approved. */
export function StatusChip({ tone = "neutral", children }: StatusChipProps) {
  return <span className={cx("bb-chip", `bb-chip--${tone}`)}>{children}</span>;
}
