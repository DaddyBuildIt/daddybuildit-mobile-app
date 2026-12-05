"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, Notice } from "@/ui";
import { apiPostFile, saveBlob } from "@/lib/api-client";
import { formatSavedAt } from "@/lib/format-time";

/** "Export everything": makes the file on the server and saves it to the phone. */
export function ExportPanel({
  lastExportedAt,
  timeZone,
}: {
  lastExportedAt: string | null;
  timeZone: string;
}) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [saved, setSaved] = useState<string>();
  const router = useRouter();

  async function exportAll() {
    setBusy(true);
    setProblem(undefined);
    setSaved(undefined);
    const res = await apiPostFile("/api/v1/export");
    setBusy(false);
    if (!res.ok) {
      setProblem(res.error.message);
      return;
    }
    saveBlob(res.blob, res.filename);
    setSaved(res.filename);
    router.refresh(); // the "last export" line reads the new record
  }

  return (
    <div className="stack">
      <p>
        {lastExportedAt
          ? `Last export: ${formatSavedAt(lastExportedAt, timeZone)}.`
          : "You have not exported yet."}
      </p>
      {problem ? <Notice tone="error">{problem}</Notice> : null}
      {saved ? <Notice tone="success">Saved {saved}. Look in your downloads.</Notice> : null}
      <Button block loading={busy} onClick={() => void exportAll()}>
        Export everything
      </Button>
    </div>
  );
}
