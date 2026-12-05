"use client";

import { useEffect } from "react";
import { cx } from "./cx";

export type ToastProps = {
  open: boolean;
  message: string;
  tone?: "neutral" | "success" | "error";
  onClose: () => void;
  /** Milliseconds before it closes itself. 0 keeps it until closed. Default 5000. */
  duration?: number;
};

/** A short message above the tab bar. It closes itself, or with the Close button. */
export function Toast({ open, message, tone = "neutral", onClose, duration = 5000 }: ToastProps) {
  useEffect(() => {
    if (!open || duration <= 0) return;
    const timer = window.setTimeout(onClose, duration);
    return () => window.clearTimeout(timer);
  }, [open, duration, onClose, message]);

  if (!open) return null;
  return (
    <div
      className={cx("bb-toast", tone !== "neutral" && `bb-toast--${tone}`)}
      role={tone === "error" ? "alert" : "status"}
    >
      <span>{message}</span>
      <button type="button" className="bb-btn bb-btn--quiet" onClick={onClose}>
        Close
      </button>
    </div>
  );
}
