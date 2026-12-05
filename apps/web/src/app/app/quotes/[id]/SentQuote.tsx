"use client";

import { formatCents } from "@benchbook/engine";
import { useRouter } from "next/navigation";
import { useState } from "react";
import {
  Button,
  ButtonLink,
  ButtonRow,
  Card,
  ChangeSummary,
  Notice,
  Rows,
  StatusChip,
  type ChipTone,
} from "@/ui";
import { apiDelete, apiPost } from "@/lib/api-client";
import { formatDay, formatSavedAt } from "@/lib/format-time";
import { STATUS_LABEL, type QuoteDetail, type QuoteStatus } from "@/lib/quotes";
import {
  LINK_STATE_LABEL,
  type ClosedOutcome,
  type LinkView,
  type NewLink,
  type SentInfo,
} from "@/lib/sending";
import { LOST_OPTIONS, lostLabel, openedLine } from "@/lib/facts";
import { useIdempotencyKey } from "@/lib/use-idempotency-key";
import { FactPick } from "../../FactPick";
import { StartJobButton } from "../../jobs/StartJobButton";
import { LinkReveal } from "./LinkReveal";

const TONE: Record<QuoteStatus, ChipTone> = {
  draft: "neutral",
  sent: "info",
  approved: "good",
  declined: "danger",
  expired: "warn",
  cancelled: "neutral",
};

type Asking = "turn-off" | "change" | ClosedOutcome | null;

const ASK: Record<Exclude<Asking, null>, { question: string; yes: string; no: string }> = {
  "turn-off": {
    question:
      "Turn off every link to this quote? Anyone who opens one will be told it is not active. You can make a new link after.",
    yes: "Yes, turn off the links",
    no: "Keep the links",
  },
  change: {
    question:
      "Change this quote? We start a new version for you to edit, priced at your shop rate today. The links you sent stop working now, so your customer cannot approve the old version. Send the new version when it is ready.",
    yes: "Yes, start a new version",
    no: "Keep it as it is",
  },
  approved: {
    question:
      "Mark this quote approved? Do this when your customer said yes in person. No name is typed by them, so the record shows you marked it. The link keeps working, so they can still see it and pay the deposit.",
    yes: "Yes, mark it approved",
    no: "Not yet",
  },
  declined: {
    question: "Mark this quote declined? The links stop working.",
    yes: "Yes, they said no",
    no: "Not yet",
  },
  cancelled: {
    question: "Cancel this quote? The links stop working and it cannot be sent again.",
    yes: "Yes, cancel this quote",
    no: "Keep this quote",
  },
};

const OUTCOME_WORD: Record<ClosedOutcome, string> = {
  approved: "Marked approved",
  declined: "Marked declined",
  cancelled: "Cancelled",
};

/** A sent quote: its state, its links, and what the maker can do with it now. */
export function SentQuote({
  detail,
  info,
  timeZone,
}: {
  detail: QuoteDetail;
  info: SentInfo;
  timeZone: string;
}) {
  const router = useRouter();
  const linkKey = useIdempotencyKey();
  const versionKey = useIdempotencyKey();
  const [links, setLinks] = useState<LinkView[]>(info.links);
  const [newLink, setNewLink] = useState<NewLink | null>(null);
  const [asking, setAsking] = useState<Asking>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string>();
  const [notice, setNotice] = useState<string>();
  // Why they said no: optional, "" when nothing is chosen.
  const [lostReason, setLostReason] = useState("");

  const status = detail.status;
  const live = links.filter((l) => l.state === "live").length;
  const canLink = status === "sent" || status === "approved";
  // A quote with a job changes only through the job's change actions.
  const canChange = (status === "sent" || status === "declined") && !info.hasJob;
  const canSettle = status === "sent";
  const canDecline = canSettle && !info.hasJob;
  const canCancel = ["sent", "approved", "declined"].includes(status) && !info.hasJob;

  async function makeLink() {
    setBusy("link");
    setProblem(undefined);
    setNotice(undefined);
    const body = {};
    const res = await apiPost<{ link: NewLink; links: LinkView[] }>(
      `/api/v1/quotes/${detail.id}/links`,
      body,
      { idempotencyKey: linkKey.keyFor(body) },
    );
    setBusy(null);
    if (!res.ok) return setProblem(res.error.message);
    linkKey.done();
    setLinks(res.data.links);
    setNewLink(res.data.link);
  }

  async function turnOff() {
    setBusy("turn-off");
    setProblem(undefined);
    const res = await apiDelete<{ turnedOff: number; links: LinkView[] }>(
      `/api/v1/quotes/${detail.id}/links`,
    );
    setBusy(null);
    setAsking(null);
    if (!res.ok) return setProblem(res.error.message);
    setLinks(res.data.links);
    setNewLink(null);
    setNotice(
      res.data.turnedOff === 1
        ? "1 link is turned off."
        : `${res.data.turnedOff} links are turned off.`,
    );
  }

  async function change() {
    setBusy("change");
    setProblem(undefined);
    const body = {};
    const res = await apiPost(`/api/v1/quotes/${detail.id}/versions`, body, {
      idempotencyKey: versionKey.keyFor(body),
    });
    if (!res.ok) {
      setBusy(null);
      setAsking(null);
      return setProblem(res.error.message);
    }
    versionKey.done();
    router.refresh();
  }

  async function settle(outcome: ClosedOutcome) {
    setBusy(outcome);
    setProblem(undefined);
    const res = await apiPost(`/api/v1/quotes/${detail.id}/close`, {
      outcome,
      ...(outcome === "declined" && lostReason !== "" ? { lostReason } : {}),
    });
    if (!res.ok) {
      setBusy(null);
      setAsking(null);
      return setProblem(res.error.message);
    }
    router.refresh();
    setBusy(null);
    setAsking(null);
  }

  function confirmStep(what: Exclude<Asking, null>, act: () => void) {
    const ask = ASK[what];
    return (
      <div className="stack">
        <Notice tone="warning">{ask.question}</Notice>
        {what === "declined" ? (
          <FactPick
            legend="Why did they say no?"
            name="lostReason"
            options={LOST_OPTIONS}
            value={lostReason}
            onChange={setLostReason}
            disabled={busy !== null}
          />
        ) : null}
        <ButtonRow>
          <Button
            variant={what === "cancelled" || what === "turn-off" ? "danger" : "primary"}
            loading={busy === what}
            onClick={act}
          >
            {ask.yes}
          </Button>
          <Button variant="secondary" onClick={() => setAsking(null)}>
            {ask.no}
          </Button>
        </ButtonRow>
      </div>
    );
  }

  const result = detail.version.result;

  return (
    <>
      {problem ? <Notice tone="error">{problem}</Notice> : null}
      {notice ? <Notice tone="success">{notice}</Notice> : null}

      <Card title={detail.title}>
        <div className="stack">
          <div>
            <StatusChip tone={TONE[status]}>{STATUS_LABEL[status]}</StatusChip>
          </div>
          <Rows
            rows={[
              ...(info.sentAt
                ? [{ label: "Sent", value: formatSavedAt(info.sentAt, timeZone) }]
                : []),
              { label: "Price", value: formatCents(result.priceCents) },
              { label: "Deposit", value: formatCents(result.depositCents ?? 0) },
              { label: "Version", value: String(detail.version.versionNo) },
              ...(detail.customer ? [{ label: "Customer", value: detail.customer.name }] : []),
            ]}
          />
          <p className="bb-help">This version was sent, so it can no longer be changed.</p>
          <ButtonLink variant="secondary" href={`/app/quotes/${detail.id}/preview`}>
            See what your customer sees
          </ButtonLink>
        </div>
      </Card>

      {detail.change ? (
        <ChangeSummary
          title="A change to the job"
          reason={detail.change.reason}
          earlierTotalCents={detail.change.earlierTotalCents}
          newTotalCents={result.priceCents}
        />
      ) : null}

      {info.hasJob && info.jobId && status !== "approved" ? (
        <Card title="The job">
          <div className="stack">
            <p className="bb-help">
              A job was started from this quote. It keeps the version it has until your customer
              approves this change. To stop the change, drop it on the job&apos;s page.
            </p>
            <ButtonLink variant="secondary" href={`/app/jobs/${info.jobId}`}>
              Open the job
            </ButtonLink>
          </div>
        </Card>
      ) : null}

      {status === "approved" ? (
        <Card title="Approved">
          {info.approval ? (
            <p>
              Approved by <strong className="bb-break">{info.approval.typedName}</strong> on{" "}
              {formatSavedAt(info.approval.approvedAt, timeZone)}, version {info.approval.versionNo}
              . They typed their name to approve.
            </p>
          ) : info.closedByHand ? (
            <p>
              Marked approved by {info.closedByHand.by ?? "someone in your shop"} on{" "}
              {formatSavedAt(info.closedByHand.at, timeZone)}. Your customer said yes in person, so
              no name was typed.
            </p>
          ) : (
            <p>This quote is approved.</p>
          )}
          {!info.hasJob ? (
            <div className="stack">
              <p className="bb-help">It is ready to start as a job.</p>
              <StartJobButton quoteId={detail.id} />
            </div>
          ) : info.jobId ? (
            <ButtonLink variant="secondary" href={`/app/jobs/${info.jobId}`}>
              Open the job
            </ButtonLink>
          ) : null}
        </Card>
      ) : null}

      {(status === "declined" || status === "cancelled") && info.closedByHand ? (
        <Card title={OUTCOME_WORD[info.closedByHand.outcome]}>
          <p>
            {OUTCOME_WORD[info.closedByHand.outcome]} by{" "}
            {info.closedByHand.by ?? "someone in your shop"} on{" "}
            {formatSavedAt(info.closedByHand.at, timeZone)}.
          </p>
          {status === "declined" && lostLabel(detail.lostReason) ? (
            <p>
              Why they said no: <strong>{lostLabel(detail.lostReason)}</strong>
            </p>
          ) : null}
        </Card>
      ) : null}

      {status === "declined" && !info.closedByHand && lostLabel(detail.lostReason) ? (
        <Card title="Declined">
          <p>
            Why they said no: <strong>{lostLabel(detail.lostReason)}</strong>
          </p>
        </Card>
      ) : null}

      <Card title="Links">
        <div className="stack">
          {links.length === 0 ? (
            <p className="bb-help">No links yet.</p>
          ) : (
            <ul className="bb-items" aria-label="Links to this quote">
              {links.map((l, i) => (
                <li key={`${l.createdAt}-${i}`}>
                  <div className="bb-item__head">
                    <strong>Made {formatSavedAt(l.createdAt, timeZone)}</strong>
                    <StatusChip tone={l.state === "live" ? "good" : "neutral"}>
                      {LINK_STATE_LABEL[l.state]}
                    </StatusChip>
                  </div>
                  <span className="bb-item__detail">
                    {l.state === "turned_off" && l.revokedAt
                      ? `Turned off ${formatSavedAt(l.revokedAt, timeZone)}`
                      : l.state === "expired"
                        ? `Ended ${formatDay(l.expiresAt, timeZone)}`
                        : `Works until ${formatDay(l.expiresAt, timeZone)}`}
                    , version {l.versionNo}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {detail.opened ? <p>{openedLine(detail.opened, timeZone)}</p> : null}
          <p className="bb-help">
            For your customer&apos;s safety we never keep a link itself, so an old link cannot be
            shown again. Make a new one when you need it.
          </p>
          {newLink?.url ? (
            <LinkReveal url={newLink.url} expiresLabel={formatDay(newLink.expiresAt, timeZone)} />
          ) : null}
          {newLink && !newLink.url ? (
            <Notice tone="info">
              That link was already made and shown once. Make another if you need it.
            </Notice>
          ) : null}
          {asking === "turn-off" ? (
            confirmStep("turn-off", () => void turnOff())
          ) : (
            <ButtonRow>
              {canLink ? (
                <Button
                  variant="secondary"
                  loading={busy === "link"}
                  onClick={() => void makeLink()}
                >
                  Make a new link
                </Button>
              ) : null}
              {live > 0 ? (
                <Button variant="secondary" onClick={() => setAsking("turn-off")}>
                  Turn off links
                </Button>
              ) : null}
            </ButtonRow>
          )}
        </div>
      </Card>

      {canChange ? (
        <Card title="Change this quote">
          {asking === "change" ? (
            confirmStep("change", () => void change())
          ) : (
            <div className="stack">
              <p className="bb-help">
                A sent quote never changes. To change it, start a new version from this one.
              </p>
              <Button variant="secondary" onClick={() => setAsking("change")}>
                Change this quote
              </Button>
            </div>
          )}
        </Card>
      ) : null}

      {canSettle || canCancel ? (
        <Card title="Settle it yourself">
          {asking === "approved" || asking === "declined" || asking === "cancelled" ? (
            confirmStep(asking, () => void settle(asking))
          ) : (
            <div className="stack">
              <p className="bb-help">If your customer answered you in person or on the phone.</p>
              {canSettle ? (
                <>
                  <Button variant="secondary" onClick={() => setAsking("approved")}>
                    They said yes in person
                  </Button>
                  {canDecline ? (
                    <Button variant="secondary" onClick={() => setAsking("declined")}>
                      They said no
                    </Button>
                  ) : null}
                </>
              ) : null}
              {canCancel ? (
                <Button variant="secondary" onClick={() => setAsking("cancelled")}>
                  Cancel this quote
                </Button>
              ) : null}
            </div>
          )}
        </Card>
      ) : null}
    </>
  );
}
