"use client";

import { useCallback, useState, type FormEvent } from "react";
import { Button, Card, Notice, NumberInput, TextInput, Toast } from "@/ui";
import { apiPut } from "@/lib/api-client";
import { checkPaymentLink, checkValidDays, type QuoteSettings } from "@/lib/quote-settings";

/** The shop's payment link (https only) and how many days a quote link works. */
export function QuoteSettingsForm({
  initial,
  canEdit,
}: {
  initial: QuoteSettings;
  canEdit: boolean;
}) {
  const [link, setLink] = useState(initial.paymentLink ?? "");
  const [days, setDays] = useState(String(initial.quoteValidDays));
  const [attempted, setAttempted] = useState(false);
  const [serverFields, setServerFields] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState(false);

  const closeToast = useCallback(() => setToast(false), []);
  const clearField = (name: string) =>
    setServerFields((f) => {
      const next = { ...f };
      delete next[name];
      return next;
    });

  const linkCheck = checkPaymentLink(link);
  const daysCheck = checkValidDays(days);
  const linkError =
    serverFields.paymentLink ?? (attempted && !linkCheck.ok ? linkCheck.message : undefined);
  const daysError =
    serverFields.quoteValidDays ?? (attempted && !daysCheck.ok ? daysCheck.message : undefined);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setAttempted(true);
    setProblem(undefined);
    setServerFields({});
    if (!linkCheck.ok || !daysCheck.ok) return;
    setBusy(true);
    const res = await apiPut<{ settings: QuoteSettings }>("/api/v1/shop/quote-settings", {
      paymentLink: linkCheck.value,
      quoteValidDays: daysCheck.value,
    });
    setBusy(false);
    if (!res.ok) {
      setServerFields(res.error.fields ?? {});
      if (!res.error.fields) setProblem(res.error.message);
      return;
    }
    setLink(res.data.settings.paymentLink ?? "");
    setDays(String(res.data.settings.quoteValidDays));
    setAttempted(false);
    setToast(true);
  }

  return (
    <>
      <Card>
        <form className="stack" onSubmit={onSubmit} noValidate>
          {!canEdit ? (
            <Notice tone="info">Only the shop&apos;s owner can change these.</Notice>
          ) : null}
          <TextInput
            label="Your payment link"
            help="Optional. The page where customers pay you, from your own payment service. It must start with https://. Customers see it next to the deposit. Benchbook never handles the money."
            name="paymentLink"
            type="url"
            inputMode="url"
            autoComplete="url"
            placeholder="https://"
            value={link}
            onValueChange={(v) => {
              setLink(v);
              clearField("paymentLink");
            }}
            error={linkError}
            disabled={!canEdit}
          />
          <NumberInput
            label="Days a quote link works"
            help="From 1 to 365. Quotes you send from now on use this."
            suffix="days"
            name="quoteValidDays"
            value={days}
            onValueChange={(v) => {
              setDays(v);
              clearField("quoteValidDays");
            }}
            error={daysError}
            disabled={!canEdit}
          />
          {problem ? <Notice tone="error">{problem}</Notice> : null}
          {canEdit ? (
            <Button type="submit" block loading={busy}>
              Save
            </Button>
          ) : null}
        </form>
      </Card>
      <Toast open={toast} message="Saved." tone="success" onClose={closeToast} />
    </>
  );
}
