"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, Notice } from "@/ui";
import { signOutAndForget } from "@/lib/offline/kept-sync";

export function SignOutButton() {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const router = useRouter();

  async function signOut() {
    setBusy(true);
    setProblem(undefined);
    const result = await signOutAndForget();
    if (!result.ok) {
      setBusy(false);
      setProblem(result.message);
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
