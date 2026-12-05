"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Button, Notice, Select, TextInput } from "@/ui";
import { apiPost } from "@/lib/api-client";
import { QUOTE_LIMITS } from "@/lib/quotes";
import { useIdempotencyKey } from "@/lib/use-idempotency-key";

type Option = { id: string; name: string };

export function NewQuoteForm({ kinds, customers }: { kinds: Option[]; customers: Option[] }) {
  const [title, setTitle] = useState("");
  const [jobTypeId, setJobTypeId] = useState("");
  const [customerId, setCustomerId] = useState("");
  const [attempted, setAttempted] = useState(false);
  const [serverErrors, setServerErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string>();
  const [noRate, setNoRate] = useState(false);
  const [busy, setBusy] = useState(false);
  const router = useRouter();
  const key = useIdempotencyKey();

  const titleError =
    serverErrors.title ??
    (attempted && title.trim() === ""
      ? "Give this quote a title, like Walnut dining table."
      : title.trim().length > QUOTE_LIMITS.title
        ? `Keep the title to ${QUOTE_LIMITS.title} characters or fewer.`
        : undefined);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setAttempted(true);
    setProblem(undefined);
    if (title.trim() === "" || title.trim().length > QUOTE_LIMITS.title) return;
    const body = {
      title: title.trim(),
      customerId: customerId || undefined,
      jobTypeId: jobTypeId || undefined,
    };
    setBusy(true);
    const res = await apiPost<{ quote: { id: string } }>("/api/v1/quotes", body, {
      idempotencyKey: key.keyFor(body),
    });
    if (!res.ok) {
      setBusy(false);
      if (res.error.code === "no_shop_rate") setNoRate(true);
      else if (res.error.fields) setServerErrors(res.error.fields);
      else setProblem(res.error.message);
      return;
    }
    key.done();
    // Straight into the builder. The button keeps spinning until the page changes.
    router.push(`/app/quotes/${res.data.quote.id}`);
  }

  return (
    <form className="stack" onSubmit={onSubmit} noValidate>
      {noRate ? (
        <Notice tone="warning">
          Set your shop rate first. <Link href="/app/more/shop-rate">Go to your shop rate</Link>
        </Notice>
      ) : null}
      {problem ? <Notice tone="error">{problem}</Notice> : null}
      <TextInput
        label="Title"
        help="What the customer sees at the top, like Walnut dining table."
        name="title"
        value={title}
        onValueChange={(v) => {
          setTitle(v);
          setServerErrors({});
        }}
        error={titleError}
        autoComplete="off"
      />
      <Select
        label="Kind of job"
        help="Its steps become your time lines. You can change them after."
        name="jobTypeId"
        placeholder="None"
        value={jobTypeId}
        onValueChange={setJobTypeId}
        error={serverErrors.jobTypeId}
        options={kinds.map((k) => ({ value: k.id, label: k.name }))}
      />
      {kinds.length === 0 ? (
        <p className="bb-help">
          You have no kinds of job yet. <Link href="/app/more/kinds">Add a kind of job</Link> to
          start a quote with its steps filled in.
        </p>
      ) : null}
      <Select
        label="Customer"
        name="customerId"
        placeholder="No customer yet"
        value={customerId}
        onValueChange={setCustomerId}
        error={serverErrors.customerId}
        options={customers.map((c) => ({ value: c.id, label: c.name }))}
      />
      <p className="bb-help">
        Not on the list? <Link href="/app/more/customers">Add a customer</Link>, then come back.
      </p>
      <Button type="submit" block loading={busy}>
        Start this quote
      </Button>
    </form>
  );
}
