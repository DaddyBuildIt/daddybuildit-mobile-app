"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, Notice } from "@/ui";
import { signOutAndForget } from "@/lib/offline/kept-sync";
import { useOutbox } from "@/lib/offline/use-outbox";

/** The words for entries still waiting at sign-out. Plain, and the same in the test. */
export function waitingWords(count: number): string {
  return count === 1
    ? "1 time entry is saved on this phone and has not been sent yet."
    : `${count} time entries are saved on this phone and have not been sent yet.`;
}

export function SignOutButton({ userId, shopId }: { userId: string; shopId: string }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [waiting, setWaiting] = useState(0);
  const router = useRouter();
  const outbox = useOutbox({ userId, shopId });

  async function signOut(deleteWaiting: boolean) {
    setBusy(true);
    setProblem(undefined);
    const result = await signOutAndForget({ deleteWaiting, person: { userId, shopId } });
    if (!result.ok) {
      setBusy(false);
      if (result.waiting) setWaiting(result.waiting);
      else setProblem(result.message);
      return;
    }
    router.replace("/sign-in");
    router.refresh();
  }

  if (waiting > 0) {
    return (
      <div className="stack" role="group" aria-label="Time not sent yet">
        <Notice tone="warning">
          {waitingWords(waiting)} If you sign out and delete them, that time is lost.
        </Notice>
        {problem ? <Notice tone="error">{problem}</Notice> : null}
        <Button
          block
          disabled={busy}
          onClick={() => {
            setWaiting(0);
            void outbox.flushNow();
          }}
        >
          Stay signed in and send when I have signal
        </Button>
        <Button variant="secondary" block loading={busy} onClick={() => void signOut(true)}>
          Sign out and delete my unsent time
        </Button>
      </div>
    );
  }

  return (
    <div className="stack">
      {problem ? <Notice tone="error">{problem}</Notice> : null}
      <Button variant="secondary" block loading={busy} onClick={() => void signOut(false)}>
        Sign out
      </Button>
    </div>
  );
}
