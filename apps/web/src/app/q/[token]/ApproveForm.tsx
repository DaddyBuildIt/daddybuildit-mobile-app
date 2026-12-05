"use client";

import { useState, type FormEvent } from "react";
import { Button, Notice, TextInput } from "@/ui";
import { apiPost } from "@/lib/api-client";

type Done = { kind: "approved"; when: string; already: boolean };

/** "Dec 5, 2026, 3:04 PM EST" in US Eastern Time, as the rest of the page. */
function when(iso: string): string {
  try {
    return new Intl.DateTimeFormat("en-US", {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: "America/New_York",
      timeZoneName: "short",
    })
      .format(new Date(iso))
      .replace(/ /g, " ");
  } catch {
    return new Date(iso).toUTCString();
  }
}

/**
 * The only client code on the customer's page: type a name, tap Approve.
 * Sends the link's token, the fingerprint of the quote on screen and the
 * name. What comes back is shown in plain words; nothing is logged.
 */
export function ApproveForm({
  token,
  fingerprint,
  wording,
  recordedNote,
}: {
  token: string;
  fingerprint: string;
  wording: string;
  recordedNote: string;
}) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [nameProblem, setNameProblem] = useState<string>();
  const [problem, setProblem] = useState<string>();
  const [done, setDone] = useState<Done | null>(null);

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
        when: when(res.data.approvedAt),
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
      <Notice tone="success" title="Approved">
        {done.already
          ? `This quote was already approved on ${done.when}.`
          : `You approved this quote on ${done.when}. The shop can see it now.`}
      </Notice>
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
