"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Button, Notice, TextInput } from "@/ui";
import { apiPost } from "@/lib/api-client";

export function DeleteForm({ shopName }: { shopName: string }) {
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<string>();
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  const router = useRouter();

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(undefined);
    setProblem(undefined);
    if (typed.trim() === "") {
      setError("Type the name of your shop to confirm.");
      return;
    }
    setBusy(true);
    const res = await apiPost("/api/v1/shop/delete", { shopNameTyped: typed });
    if (!res.ok) {
      setBusy(false);
      if (res.error.fields?.shopNameTyped) setError(res.error.message);
      else setProblem(res.error.message);
      return;
    }
    router.replace("/goodbye");
  }

  return (
    <form className="stack" onSubmit={onSubmit} noValidate>
      {problem ? <Notice tone="error">{problem}</Notice> : null}
      <TextInput
        label="Type your shop's name to confirm"
        help={`Your shop is called: ${shopName}`}
        name="shopNameTyped"
        value={typed}
        onValueChange={(v) => {
          setTyped(v);
          setError(undefined);
        }}
        error={error}
        autoComplete="off"
        autoCapitalize="off"
        spellCheck={false}
      />
      <Button type="submit" variant="danger" block loading={busy}>
        Delete my shop and account
      </Button>
    </form>
  );
}
