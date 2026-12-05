"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, Notice } from "@/ui";
import { apiPost } from "@/lib/api-client";

export function SignOutButton() {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const router = useRouter();

  async function signOut() {
    setBusy(true);
    setProblem(undefined);
    const result = await apiPost("/api/v1/auth/sign-out");
    if (!result.ok) {
      setBusy(false);
      setProblem(result.error.message);
      return;
    }
    router.replace("/sign-in");
    router.refresh();
  }

  return (
    <div className="stack">
      {problem ? <Notice tone="error">{problem}</Notice> : null}
      <Button variant="secondary" block loading={busy} onClick={() => void signOut()}>
        Sign out
      </Button>
    </div>
  );
}
