"use client";

import { formatCents } from "@benchbook/engine";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
  Button,
  ButtonLink,
  ButtonRow,
  Card,
  Notice,
  priceDifferenceText,
  Rows,
  StatusChip,
  TextArea,
  type ChipTone,
} from "@/ui";
import { apiPost } from "@/lib/api-client";
import {
  CHANGE_STATE_LABEL,
  MAX_CHANGE_REASON,
  openChange,
  type ChangeOrderView,
  type ChangeState,
} from "@/lib/change-orders";
import { formatDay } from "@/lib/format-time";
import type { JobDetail } from "@/lib/jobs";
import { useIdempotencyKey } from "@/lib/use-idempotency-key";
import type { JobEnv } from "./env";

const TONE: Record<ChangeState, ChipTone> = {
  draft: "neutral",
  sent: "info",
  approved: "good",
  dropped: "neutral",
};

function priceRows(c: ChangeOrderView) {
  return [
    { label: "Price before", value: formatCents(c.earlierTotalCents) },
    { label: "New price", value: formatCents(c.newTotalCents) },
    { label: "Difference", value: priceDifferenceText(c.earlierTotalCents, c.newTotalCents) },
  ];
}

/**
 * "Change this job": the customer asked for more (or less) after saying yes.
 * The maker says why, edits the new version on the quote's page and sends it
 * as usual. The job keeps being measured against the version it has until the
 * customer approves the change; time and expenses go on as before. One change
 * at a time; a change that is waiting can be dropped.
 */
export function ChangeCard({ env }: { env: JobEnv }) {
  const { job, setJob, workable, timeZone } = env;
  const router = useRouter();
  const startKey = useIdempotencyKey();
  const dropKey = useIdempotencyKey();
  const [reason, setReason] = useState("");
  const [reasonProblem, setReasonProblem] = useState<string>();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState<"start" | "drop" | null>(null);
  const [problem, setProblem] = useState<string>();
  const [notice, setNotice] = useState<string>();
  // Focus has to land somewhere sensible when the button that had it goes away.
  const top = useRef<HTMLDivElement>(null);
  const focusDrop = useRef(false);
  const focusTop = useRef(false);
  useEffect(() => {
    if (asking) document.getElementById("change-keep")?.focus();
    else if (focusDrop.current) document.getElementById("change-drop")?.focus();
    focusDrop.current = false;
  }, [asking]);
  useEffect(() => {
    if (notice && focusTop.current) top.current?.focus();
    focusTop.current = false;
  }, [notice]);

  const open = openChange(job.changeOrders);
  const past = job.changeOrders.filter((c) => c !== open);
  if (!workable && job.changeOrders.length === 0) return null;

  async function start() {
    setProblem(undefined);
    setReasonProblem(undefined);
    setNotice(undefined);
    if (reason.trim() === "") {
      setReasonProblem("Say what changed, in a few words.");
      return;
    }
    setBusy("start");
    const body = { reason };
    const res = await apiPost<{ job: JobDetail; quoteId: string }>(
      `/api/v1/jobs/${job.id}/change-orders`,
      body,
      { idempotencyKey: startKey.keyFor({ job: job.id, ...body }) },
    );
    if (!res.ok) {
      setBusy(null);
      if (res.error.code === "invalid" && res.error.fields?.reason) {
        return setReasonProblem(res.error.fields.reason);
      }
      return setProblem(res.error.message);
    }
    startKey.done();
    setJob(res.data.job);
    router.push(`/app/quotes/${res.data.quoteId}`);
  }

  async function drop(change: ChangeOrderView) {
    setBusy("drop");
    setProblem(undefined);
    const res = await apiPost<{ job: JobDetail }>(
      `/api/v1/jobs/${job.id}/change-orders/${change.id}/drop`,
      {},
      { idempotencyKey: dropKey.keyFor({ change: change.id }) },
    );
    setBusy(null);
    setAsking(false);
    if (!res.ok) return setProblem(res.error.message);
    dropKey.done();
    setJob(res.data.job);
    setReason("");
    focusTop.current = true;
    setNotice("The change is dropped. The job keeps the version it has.");
  }

  return (
    <Card title="Change this job">
      <div className="stack">
        {problem ? <Notice tone="error">{problem}</Notice> : null}
        {notice ? (
          <div ref={top} tabIndex={-1}>
            <Notice tone="success">{notice}</Notice>
          </div>
        ) : null}

        {open ? (
          <div className="stack" role="group" aria-label="The change waiting">
            <div>
              <StatusChip tone={TONE[open.state]}>{CHANGE_STATE_LABEL[open.state]}</StatusChip>
            </div>
            <p className="bb-break">{open.reason}</p>
            <Rows rows={priceRows(open)} />
            <p className="bb-help">
              {open.state === "draft"
                ? `Version ${open.versionNo} of the quote holds the change. Change it, then send it to your customer.`
                : `Your customer has version ${open.versionNo} to approve. Until they do, the job is measured against version ${job.versionNo}.`}
            </p>
            {asking ? (
              <div className="stack">
                <Notice tone="warning">
                  {open.state === "draft"
                    ? "Drop this change? It is deleted, and the job keeps the version it has."
                    : "Drop this change? Its link stops working, so your customer can no longer approve it. The job keeps the version it has."}
                </Notice>
                <ButtonRow>
                  <Button
                    variant="danger"
                    loading={busy === "drop"}
                    onClick={() => void drop(open)}
                  >
                    Yes, drop this change
                  </Button>
                  <Button
                    variant="secondary"
                    id="change-keep"
                    onClick={() => {
                      focusDrop.current = true;
                      setAsking(false);
                    }}
                  >
                    Keep it
                  </Button>
                </ButtonRow>
              </div>
            ) : (
              <ButtonRow>
                <ButtonLink href={`/app/quotes/${job.quoteId}`}>
                  {open.state === "draft" ? "Change and send it" : "See the change"}
                </ButtonLink>
                <Button variant="secondary" id="change-drop" onClick={() => setAsking(true)}>
                  Drop this change
                </Button>
              </ButtonRow>
            )}
          </div>
        ) : workable ? (
          <div className="stack">
            <p className="bb-help">
              Your customer asked for something new? Start a change. You price it as a new version
              of the quote and send it to them. The job keeps the version it has until they approve.
            </p>
            <TextArea
              label="What changed?"
              help="Your customer sees this."
              name="reason"
              value={reason}
              maxLength={MAX_CHANGE_REASON}
              onValueChange={setReason}
              error={reasonProblem}
            />
            <div className="bb-actions">
              <Button loading={busy === "start"} onClick={() => void start()}>
                Start a change
              </Button>
            </div>
          </div>
        ) : null}

        {past.length > 0 ? (
          <ul className="bb-items" aria-label="Earlier changes">
            {past.map((c) => (
              <li key={c.id}>
                <div className="bb-item__head">
                  <strong>Version {c.versionNo}</strong>
                  <StatusChip tone={TONE[c.state]}>{CHANGE_STATE_LABEL[c.state]}</StatusChip>
                </div>
                <span className="bb-item__detail bb-break">{c.reason}</span>
                <span className="bb-item__detail">
                  {priceDifferenceText(c.earlierTotalCents, c.newTotalCents)}.
                  {c.decidedAt
                    ? ` ${CHANGE_STATE_LABEL[c.state]} ${formatDay(c.decidedAt, timeZone)}.`
                    : ""}
                </span>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </Card>
  );
}
