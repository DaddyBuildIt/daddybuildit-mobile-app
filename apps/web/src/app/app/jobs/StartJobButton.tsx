"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, Notice, type ButtonVariant } from "@/ui";
import { apiPost } from "@/lib/api-client";
import { useIdempotencyKey } from "@/lib/use-idempotency-key";

/**
 * "Start the job" for an approved quote. Makes the job and opens it. If a job
 * was already started from the quote (another tab, another person), it opens
 * that one instead.
 */
export function StartJobButton({
  quoteId,
  variant = "primary",
  label = "Start the job",
  describedBy,
}: {
  quoteId: string;
  variant?: ButtonVariant;
  label?: string;
  describedBy?: string;
}) {
  const router = useRouter();
  const key = useIdempotencyKey();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();

  async function start() {
    setBusy(true);
    setProblem(undefined);
    const body = { quoteId };
    const res = await apiPost<{ job: { id: string } }>("/api/v1/jobs", body, {
      idempotencyKey: key.keyFor(body),
    });
    if (res.ok) {
      key.done();
      router.push(`/app/jobs/${res.data.job.id}`);
      return;
    }
    const existing = res.body?.jobId;
    if (res.status === 409 && typeof existing === "string") {
      router.push(`/app/jobs/${existing}`);
      return;
    }
    setBusy(false);
    setProblem(res.error.message);
  }

  return (
    <div className="stack">
      <Button
        variant={variant}
        loading={busy}
        aria-describedby={describedBy}
        onClick={() => void start()}
      >
        {label}
      </Button>
      {problem ? <Notice tone="error">{problem}</Notice> : null}
    </div>
  );
}
