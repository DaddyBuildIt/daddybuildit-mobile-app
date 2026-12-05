"use client";

import { useRouter } from "next/navigation";
import { useState, useSyncExternalStore, type FormEvent } from "react";
import { Button, Notice, Select, TextInput, type SelectOption } from "@/ui";
import { apiPost } from "@/lib/api-client";

type Fields = "shopName" | "yourName" | "timeZone";

const FALLBACK_ZONE = "America/New_York";
const noSubscribe = () => () => {};
const browserZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

export function WelcomeForm({
  zones,
  next,
  defaultName,
}: {
  zones: SelectOption[];
  next: string;
  defaultName: string;
}) {
  const [shopName, setShopName] = useState("");
  const [yourName, setYourName] = useState(defaultName);
  // Starts with the phone's own time zone (after the page loads) until one is picked.
  const [picked, setTimeZone] = useState<string>();
  const own = useSyncExternalStore(noSubscribe, browserZone, () => FALLBACK_ZONE);
  const timeZone = picked ?? (zones.some((z) => z.value === own) ? own : FALLBACK_ZONE);
  const [errors, setErrors] = useState<Partial<Record<Fields, string>>>({});
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  const router = useRouter();

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErrors({});
    setProblem(undefined);
    const result = await apiPost("/api/v1/shops", { shopName, yourName, timeZone });
    if (!result.ok) {
      setBusy(false);
      if (result.error.fields) setErrors(result.error.fields);
      else setProblem(result.error.message);
      if (result.status === 401) router.replace("/sign-in?next=/welcome");
      return;
    }
    router.replace(next);
  }

  return (
    <form className="stack" onSubmit={onSubmit} noValidate>
      {problem ? <Notice tone="error">{problem}</Notice> : null}
      <TextInput
        label="Your shop's name"
        help="This goes on your quotes."
        autoComplete="organization"
        name="shopName"
        value={shopName}
        onValueChange={setShopName}
        error={errors.shopName}
        required
      />
      <TextInput
        label="Your name"
        autoComplete="name"
        name="yourName"
        value={yourName}
        onValueChange={setYourName}
        error={errors.yourName}
        required
      />
      <Select
        label="Your time zone"
        help="So times show the way you see them."
        name="timeZone"
        options={zones}
        value={timeZone}
        onValueChange={setTimeZone}
        error={errors.timeZone}
      />
      <Button type="submit" block loading={busy}>
        Start using Benchbook
      </Button>
    </form>
  );
}
