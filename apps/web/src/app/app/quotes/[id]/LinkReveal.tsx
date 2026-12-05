"use client";

import { useRef, useState } from "react";
import { Button, Notice } from "@/ui";

/**
 * A new link, shown once, with a Copy button. Copies with the clipboard when
 * the phone allows it; otherwise selects the link so the maker can copy it by
 * hand. Says plainly that the link will not be shown again.
 */
export function LinkReveal({ url, expiresLabel }: { url: string; expiresLabel: string }) {
  const field = useRef<HTMLInputElement>(null);
  const [copied, setCopied] = useState<"yes" | "by-hand" | null>(null);

  function selectIt() {
    const el = field.current;
    if (!el) return;
    el.focus();
    el.select();
    el.setSelectionRange(0, el.value.length);
  }

  async function copy() {
    try {
      if (!navigator.clipboard?.writeText) throw new Error("no clipboard");
      await navigator.clipboard.writeText(url);
      setCopied("yes");
    } catch {
      selectIt();
      setCopied("by-hand");
    }
  }

  return (
    <div className="stack">
      <div className="bb-field">
        <label className="bb-label" htmlFor="new-link">
          The link for your customer
        </label>
        <span className="bb-ctl">
          <input
            id="new-link"
            ref={field}
            type="text"
            readOnly
            value={url}
            onFocus={selectIt}
            aria-describedby="new-link-help"
            spellCheck={false}
          />
        </span>
        <p className="bb-help" id="new-link-help">
          It works until {expiresLabel}.
        </p>
      </div>
      <Button onClick={() => void copy()}>Copy the link</Button>
      <p className="bb-help" role="status" aria-live="polite">
        {copied === "yes"
          ? "Copied. Paste it into a text or an email to your customer."
          : copied === "by-hand"
            ? "The link is selected. Press and hold it, then choose Copy."
            : ""}
      </p>
      <Notice tone="warning" title="Shown only once">
        Copy it now. For your customer&apos;s safety we do not keep the link, so we cannot show it
        again. If you lose it, make a new link.
      </Notice>
    </div>
  );
}
