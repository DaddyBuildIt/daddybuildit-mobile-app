"use client";

import { useState } from "react";
import { Button, ButtonLink, Card, Notice } from "@/ui";
import { apiPost } from "@/lib/api-client";
import { formatDay } from "@/lib/format-time";
import type { NewLink } from "@/lib/sending";
import { useIdempotencyKey } from "@/lib/use-idempotency-key";
import { LinkReveal } from "../LinkReveal";

/**
 * Step two of sending, under the preview: send this exact version and get
 * the link to copy. The fingerprint of what is previewed goes with the call,
 * so the server sends nothing if the quote changed in the meantime.
 */
export function SendPanel({
  quoteId,
  fingerprint,
  timeZone,
}: {
  quoteId: string;
  fingerprint: string;
  timeZone: string;
}) {
  const key = useIdempotencyKey();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [link, setLink] = useState<NewLink | null>(null);

  async function send() {
    setBusy(true);
    setProblem(undefined);
    const body = { fingerprint };
    const res = await apiPost<{ link: NewLink }>(`/api/v1/quotes/${quoteId}/send`, body, {
      idempotencyKey: key.keyFor(body),
    });
    setBusy(false);
    if (!res.ok) {
      setProblem(res.error.message);
      return;
    }
    key.done();
    setLink(res.data.link);
  }

  if (link) {
    return (
      <Card title="Sent">
        <div className="stack">
          {link.url ? (
            <LinkReveal url={link.url} expiresLabel={formatDay(link.expiresAt, timeZone)} />
          ) : (
            <Notice tone="info">
              This quote was sent. The link was already shown once, so we cannot show it again. Make
              a new link on the quote.
            </Notice>
          )}
          <ButtonLink variant="secondary" href={`/app/quotes/${quoteId}`}>
            Done, back to the quote
          </ButtonLink>
        </div>
      </Card>
    );
  }

  return (
    <Card title="Send this quote">
      <div className="stack">
        <p>
          When you send it, this version is locked, and you get a private link to send your customer
          by text or email, however you like. They can approve it by typing their name.
        </p>
        {problem ? <Notice tone="error">{problem}</Notice> : null}
        <Button block loading={busy} onClick={() => void send()}>
          Send and make the link
        </Button>
        <ButtonLink variant="secondary" href={`/app/quotes/${quoteId}`}>
          Back to the quote
        </ButtonLink>
      </div>
    </Card>
  );
}
