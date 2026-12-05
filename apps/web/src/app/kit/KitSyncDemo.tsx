"use client";

import { useState } from "react";
import { Button, Card, SyncNote } from "@/ui";
import { enqueue } from "@/lib/offline/outbox";
import { OfflineStoreUnavailable } from "@/lib/offline/store";
import { useOutbox } from "@/lib/offline/use-outbox";

// A made-up person and shop. The demo only ever shows the queue; nothing real is sent.
const DEMO = { userId: "kit-demo-user", shopId: "kit-demo-shop" };

/** Shows the phone's outbox at work: save an entry, go offline, reload, see it wait, then send. */
export function KitSyncDemo() {
  const outbox = useOutbox(DEMO);
  const [problem, setProblem] = useState<string | null>(null);

  async function save() {
    setProblem(null);
    try {
      await enqueue({ ...DEMO, path: "/api/v1/kit-demo/time-entries", body: { minutes: 15 } });
    } catch (error) {
      setProblem(
        error instanceof OfflineStoreUnavailable ? error.message : "That did not save. Try again.",
      );
    }
  }

  return (
    <Card title="Saved on this phone">
      <div className="bb-demo__row">
        <Button variant="secondary" onClick={() => void save()}>
          Save a demo entry
        </Button>
      </div>
      {problem ? <p role="alert">{problem}</p> : null}
      <SyncNote
        waiting={outbox.waiting}
        refused={outbox.refused.map((i) => ({
          id: i.id,
          message: i.refusal?.message ?? "The server would not take this entry.",
        }))}
        online={outbox.online}
        storeAvailable={outbox.storeAvailable}
        onRemove={(id) => void outbox.dismissRefused(id)}
      />
    </Card>
  );
}
