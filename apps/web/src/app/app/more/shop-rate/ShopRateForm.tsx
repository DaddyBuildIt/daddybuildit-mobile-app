"use client";

import { formatCents } from "@benchbook/engine";
import { useRouter } from "next/navigation";
import { useMemo, useState, type FormEvent } from "react";
import {
  BigNumber,
  Button,
  Card,
  MoneyInput,
  Notice,
  NumberInput,
  Rows,
  Toast,
  Working,
} from "@/ui";
import { apiPut } from "@/lib/api-client";
import { formatSavedAt } from "@/lib/format-time";
import {
  fieldsFromSaved,
  SERVER_FIELD,
  workShopRate,
  type RateField,
  type RateFields,
  type RateProblems,
  type SavedShopRate,
} from "@/lib/shop-rate-form";
import { useIdempotencyKey } from "@/lib/use-idempotency-key";

const EMPTY: RateFields = {
  overhead: "",
  pay: "",
  helpers: "",
  weeks: "",
  hours: "",
  billable: "",
};

export function ShopRateForm({
  saved: initial,
  savedLabel: initialLabel,
  timeZone,
}: {
  saved: SavedShopRate | null;
  savedLabel: string | null;
  timeZone: string;
}) {
  const [fields, setFields] = useState<RateFields>(initial ? fieldsFromSaved(initial) : EMPTY);
  const [touched, setTouched] = useState<Partial<Record<RateField, true>>>({});
  const [attempted, setAttempted] = useState(false);
  const [serverProblems, setServerProblems] = useState<RateProblems>({});
  const [saved, setSaved] = useState(initial);
  const [savedLabel, setSavedLabel] = useState(initialLabel);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [toast, setToast] = useState(false);
  const router = useRouter();
  const key = useIdempotencyKey();

  // The engine, in the browser, on every keystroke. Nothing here is money math of our own.
  const live = useMemo(() => workShopRate(fields), [fields]);
  const result = live.result;

  function set(field: RateField) {
    return (value: string) => {
      setFields((f) => ({ ...f, [field]: value }));
      setServerProblems((p) => ({ ...p, [field]: undefined }));
    };
  }
  const touch = (field: RateField) => () => setTouched((t) => ({ ...t, [field]: true }));
  const shown = (field: RateField) =>
    serverProblems[field] ?? (touched[field] || attempted ? live.problems[field] : undefined);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setAttempted(true);
    setProblem(undefined);
    if (!live.input) return;
    setBusy(true);
    const res = await apiPut<{ shopRate: SavedShopRate }>("/api/v1/shop-rate", live.input, {
      idempotencyKey: key.keyFor(live.input),
    });
    setBusy(false);
    if (!res.ok) {
      if (res.status === 401) router.replace("/sign-in?next=/app/more/shop-rate");
      const mapped: RateProblems = {};
      for (const [name, message] of Object.entries(res.error.fields ?? {})) {
        const field = SERVER_FIELD[name];
        if (field) mapped[field] = message;
      }
      if (Object.keys(mapped).length > 0) setServerProblems(mapped);
      else setProblem(res.error.message);
      return;
    }
    key.done();
    setServerProblems({});
    setSaved(res.data.shopRate);
    setSavedLabel(formatSavedAt(res.data.shopRate.savedAt, timeZone));
    setToast(true);
    router.refresh();
  }

  const rows = result
    ? [
        { label: "Overhead each hour", value: formatCents(result.overheadPerHourCents) },
        ...(result.helperWagesYearCents > 0
          ? [
              {
                label: "Helper wages each hour",
                value: formatCents(result.helperWagesPerHourCents),
              },
            ]
          : []),
        { label: "Your pay each hour", value: formatCents(result.payPerHourCents) },
      ]
    : [];

  return (
    <form className="stack" onSubmit={onSubmit} noValidate>
      <Card dark title="Your shop rate">
        <div role="status" aria-live="polite" className="stack">
          <BigNumber
            label="An hour of your shop"
            value={result ? formatCents(result.rateCents) : "-"}
            note={result ? "an hour" : "Fill in the boxes below to see it."}
          />
        </div>
      </Card>

      {problem ? <Notice tone="error">{problem}</Notice> : null}

      <MoneyInput
        label="Overhead each month"
        help="Rent, power, insurance, tools wearing out: what the shop costs before you cut a board."
        name="overhead"
        value={fields.overhead}
        onValueChange={set("overhead")}
        onBlur={touch("overhead")}
        error={shown("overhead")}
        placeholder="1,100"
      />
      <MoneyInput
        label="Pay you want each year"
        help="What you want to take home for your own work."
        name="pay"
        value={fields.pay}
        onValueChange={set("pay")}
        onBlur={touch("pay")}
        error={shown("pay")}
        placeholder="55,000"
      />
      <MoneyInput
        label="Helper wages each year"
        help="Leave this blank if you work alone."
        name="helpers"
        value={fields.helpers}
        onValueChange={set("helpers")}
        onBlur={touch("helpers")}
        error={shown("helpers")}
      />
      <NumberInput
        label="Weeks you work each year"
        help="Take out holidays and slow weeks. Many shops use 48."
        name="weeks"
        value={fields.weeks}
        onValueChange={set("weeks")}
        onBlur={touch("weeks")}
        error={shown("weeks")}
        suffix="weeks"
        placeholder="48"
      />
      <NumberInput
        label="Hours you work each week"
        name="hours"
        value={fields.hours}
        onValueChange={set("hours")}
        onBlur={touch("hours")}
        error={shown("hours")}
        suffix="hrs"
        placeholder="40"
      />
      <NumberInput
        label="Percent of those hours you can bill"
        help="Time you can charge a customer for. Sweeping up, quoting and ordering wood do not count. Many shops land near 50."
        name="billable"
        value={fields.billable}
        onValueChange={set("billable")}
        onBlur={touch("billable")}
        error={shown("billable")}
        suffix="%"
        placeholder="50"
      />

      {result ? (
        <Card title="Where the number comes from">
          <div className="stack">
            <Rows rows={rows} />
            <Working steps={result.working} title="Show the math" />
          </div>
        </Card>
      ) : null}

      <Button type="submit" block loading={busy}>
        Save shop rate
      </Button>

      {saved && savedLabel ? (
        <Card title="Saved rate">
          <Rows
            rows={[
              { label: "Your saved rate", value: `${formatCents(saved.rateCents)} an hour` },
              { label: "Saved", value: savedLabel },
            ]}
          />
        </Card>
      ) : null}

      <Toast
        open={toast}
        tone="success"
        message="Saved. Your shop rate is up to date."
        onClose={() => setToast(false)}
      />
    </form>
  );
}
