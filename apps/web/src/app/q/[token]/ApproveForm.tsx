"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button, Notice, TextInput } from "@/ui";
import { apiPost } from "@/lib/api-client";
import { formatWithZone } from "@/lib/format-time";

type Done = { kind: "approved"; when: string; already: boolean };

/**
 * The only client code on the customer's page: type a name, tap Approve.
 * Sends the link's token, the fingerprint of the quote on screen and the
 * name. What comes back is shown in plain words; nothing is logged. The
 * time of approval is shown in the shop's time zone, as the rest of the page.
 */
export function ApproveForm({
  token,
  fingerprint,
  wording,
  recordedNote,
  timeZone,
  what = "quote",
}: {
  token: string;
  fingerprint: string;
  wording: string;
  recordedNote: string;
  timeZone: string;
  /** "change" for a change to a job the customer already approved. */
  what?: "quote" | "change";
}) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [nameProblem, setNameProblem] = useState<string>();
  const [problem, setProblem] = useState<string>();
  const [done, setDone] = useState<Done | null>(null);
  // The form goes away once approved, so the answer takes focus.
  const answer = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (done) answer.current?.focus();
  }, [done]);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setProblem(undefined);
    setNameProblem(undefined);
    if (name.trim() === "") {
      setNameProblem("Type your name to approve.");
      return;
    }
    setBusy(true);
    const res = await apiPost<{ status: "approved" | "already_approved"; approvedAt: string }>(
      "/api/v1/public/quotes/approve",
      { token, fingerprint, typedName: name },
    );
    setBusy(false);
    if (res.ok) {
      setDone({
        kind: "approved",
        when: formatWithZone(res.data.approvedAt, timeZone),
        already: res.data.status === "already_approved",
      });
      return;
    }
    if (res.error.code === "invalid_name") {
      setNameProblem(res.error.fields?.typedName ?? res.error.message);
      return;
    }
    setProblem(res.error.message);
  }

  if (done) {
    return (
      <div ref={answer} tabIndex={-1}>
        <Notice tone="success" title="Approved">
          {done.already
            ? `This ${what} was already approved on ${done.when}.`
            : `You approved this ${what} on ${done.when}. The shop can see it now.`}
        </Notice>
      </div>
    );
  }

  return (
    <form className="stack" onSubmit={onSubmit} noValidate>
      <p>{wording}</p>
      <TextInput
        label="Your name"
        name="typedName"
        autoComplete="name"
        value={name}
        maxLength={200}
        onValueChange={setName}
        error={nameProblem}
      />
      {problem ? <Notice tone="error">{problem}</Notice> : null}
      <Button type="submit" block loading={busy}>
        Approve
      </Button>
      <p className="bb-help">{recordedNote}</p>
    </form>
  );
}
