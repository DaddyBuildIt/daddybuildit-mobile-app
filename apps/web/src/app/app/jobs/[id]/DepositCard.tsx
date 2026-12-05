"use client";

import { formatCents } from "@benchbook/engine";
import { useState } from "react";
import { Button, Card, Notice, TextInput } from "@/ui";
import { apiPost } from "@/lib/api-client";
import { formatDay } from "@/lib/format-time";
import type { JobDetail } from "@/lib/jobs";
import type { JobEnv } from "./env";

/**
 * The deposit. Benchbook never takes the money: the customer pays the maker's
 * own payment link, and the maker marks it here once it arrives.
 */
export function DepositCard({ env }: { env: JobEnv }) {
  const { job, timeZone, setJob } = env;
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [copied, setCopied] = useState<"yes" | "no" | null>(null);

  async function mark(received: boolean) {
    setBusy(true);
    setProblem(undefined);
    const res = await apiPost<{ job: JobDetail }>(`/api/v1/jobs/${job.id}/deposit`, {
      received,
      ...(received && note.trim() ? { note: note.trim() } : {}),
    });
    setBusy(false);
    if (!res.ok) return setProblem(res.error.message);
    setJob(res.data.job);
    setNote("");
  }

  async function copy() {
    try {
      if (!navigator.clipboard?.writeText || !job.paymentLink) throw new Error("no clipboard");
      await navigator.clipboard.writeText(job.paymentLink);
      setCopied("yes");
    } catch {
      setCopied("no");
    }
  }

  if (job.depositCents <= 0) {
    return (
      <Card title="Deposit">
        <p>No deposit was asked for on this job.</p>
      </Card>
    );
  }
  const closed = job.status === "closed";

  return (
    <Card title={`Deposit ${formatCents(job.depositCents)}`}>
      <div className="stack">
        {problem ? <Notice tone="error">{problem}</Notice> : null}
        {job.depositReceivedAt ? (
          <>
            <p>
              Received on {formatDay(job.depositReceivedAt, timeZone)}.
              {job.depositNote ? ` Note: ${job.depositNote}` : ""}
            </p>
            {!closed ? (
              <div>
                <Button variant="secondary" loading={busy} onClick={() => void mark(false)}>
                  Undo
                </Button>
              </div>
            ) : null}
          </>
        ) : (
          <>
            <p>Not received yet.</p>
            {!closed ? (
              <>
                <TextInput
                  label="A note (optional)"
                  id="deposit-note"
                  maxLength={500}
                  value={note}
                  onValueChange={setNote}
                />
                <Button loading={busy} onClick={() => void mark(true)}>
                  Mark as received
                </Button>
              </>
            ) : null}
          </>
        )}
        {job.paymentLink ? (
          <div className="stack">
            <p className="bb-copyfield">
              Your payment link: <strong className="bb-break">{job.paymentLink}</strong>
            </p>
            <div>
              <Button variant="secondary" onClick={() => void copy()}>
                Copy the payment link
              </Button>
            </div>
            <p className="bb-help" role="status" aria-live="polite">
              {copied === "yes"
                ? "Copied. Paste it into a text or an email to your customer."
                : copied === "no"
                  ? "Your phone would not copy it. Press and hold the link above, then choose Copy."
                  : ""}
            </p>
          </div>
        ) : (
          <p className="bb-help">
            You can keep a payment link in Sending quotes, under More, and it shows here to copy.
          </p>
        )}
        <p className="bb-help">
          Benchbook never takes the money. Your customer pays you through your own link. You mark it
          here when it arrives.
        </p>
      </div>
    </Card>
  );
}
