"use client";

import { formatCents } from "@benchbook/engine";
import { useRef, useState } from "react";
import { Button, Card, MoneyInput, Notice, Rows, Select, StatusChip, TextInput } from "@/ui";
import { apiDelete, apiPatch, apiPost, apiUpload } from "@/lib/api-client";
import {
  EXPENSE_KIND_LABEL,
  formatSpentOn,
  isRealDay,
  todayIn,
  type ExpenseKind,
  type ExpenseView,
} from "@/lib/jobs";
import { readMoneyText } from "@/lib/quote-form";
import { useIdempotencyKey } from "@/lib/use-idempotency-key";
import type { JobEnv } from "./env";

/** What was really spent on the job: materials and extras, each with an optional receipt photo. */
export function ExpensesCard({ env }: { env: JobEnv }) {
  const { job, workable, reload } = env;
  const [form, setForm] = useState<"new" | string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);

  async function remove(id: string) {
    setBusy(true);
    setProblem(undefined);
    const res = await apiDelete(`/api/v1/jobs/${job.id}/expenses/${id}`);
    if (!res.ok) setProblem(res.error.message);
    else await reload();
    setBusy(false);
    setRemoving(null);
  }

  return (
    <Card title="Expenses">
      <div className="stack">
        {problem ? <Notice tone="error">{problem}</Notice> : null}
        <Rows
          rows={[
            { label: "Materials", value: formatCents(job.totals.materialsCents) },
            { label: "Extras", value: formatCents(job.totals.extrasCents) },
          ]}
        />
        {job.expenses.length === 0 ? (
          <p className="bb-help">Nothing spent yet. Add lumber, hardware, a delivery, anything.</p>
        ) : (
          <ul className="bb-items" aria-label="Expenses">
            {job.expenses.map((e) => (
              <li key={e.id}>
                {form === e.id ? (
                  <ExpenseForm env={env} expense={e} onClose={() => setForm(null)} />
                ) : (
                  <>
                    <div className="bb-item__head">
                      <strong className="bb-break">{e.name}</strong>
                      <span className="bb-item__amount">{formatCents(e.amountCents)}</span>
                    </div>
                    <div>
                      <StatusChip tone="neutral">{EXPENSE_KIND_LABEL[e.kind]}</StatusChip>
                    </div>
                    <span className="bb-item__detail">{formatSpentOn(e.spentOn)}</span>
                    {e.receiptFileId ? (
                      <a
                        href={`/api/v1/files/${e.receiptFileId}`}
                        target="_blank"
                        rel="noopener"
                        aria-label={`See the receipt for ${e.name}`}
                      >
                        See the receipt
                      </a>
                    ) : null}
                    {workable ? (
                      removing === e.id ? (
                        <div className="stack">
                          <Notice tone="warning">
                            Remove this expense? Its receipt photo goes too.
                          </Notice>
                          <div className="bb-actions">
                            <Button
                              variant="danger"
                              loading={busy}
                              onClick={() => void remove(e.id)}
                            >
                              Yes, remove it
                            </Button>
                            <Button variant="secondary" onClick={() => setRemoving(null)}>
                              Keep it
                            </Button>
                          </div>
                        </div>
                      ) : (
                        <div className="bb-actions">
                          <Button
                            variant="secondary"
                            aria-label={`Edit ${e.name}`}
                            onClick={() => setForm(e.id)}
                          >
                            Edit
                          </Button>
                          <Button
                            variant="quiet"
                            aria-label={`Remove ${e.name}`}
                            onClick={() => setRemoving(e.id)}
                          >
                            Remove
                          </Button>
                        </div>
                      )
                    ) : null}
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
        {workable ? (
          form === "new" ? (
            <ExpenseForm env={env} onClose={() => setForm(null)} />
          ) : (
            <Button variant="secondary" onClick={() => setForm("new")}>
              Add an expense
            </Button>
          )
        ) : null}
      </div>
    </Card>
  );
}

function ExpenseForm({
  env,
  expense,
  onClose,
}: {
  env: JobEnv;
  expense?: ExpenseView;
  onClose: () => void;
}) {
  const { job, timeZone, reload } = env;
  const editing = expense !== undefined;
  const [name, setName] = useState(expense?.name ?? "");
  const [amount, setAmount] = useState(expense ? (expense.amountCents / 100).toFixed(2) : "");
  const [day, setDay] = useState(expense?.spentOn ?? todayIn(timeZone));
  const [kind, setKind] = useState<ExpenseKind>(expense?.kind ?? "material");
  const [file, setFile] = useState<File | null>(null);
  const [dropReceipt, setDropReceipt] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  const key = useIdempotencyKey();
  // A photo already uploaded for this form, so a second try does not upload it again.
  const uploaded = useRef<{ file: File; id: string } | null>(null);
  const prefix = expense ? `exp-${expense.id}` : "exp-new";

  async function save() {
    setProblem(undefined);
    const found: Record<string, string> = {};
    const trimmed = name.trim();
    if (trimmed === "") found.name = "Say what it was for.";
    const money = readMoneyText(amount);
    if (money.error) found.amount = money.error;
    else if (money.cents === 0) found.amount = "Type an amount more than $0.00.";
    if (!isRealDay(day)) found.day = "Pick the day it was bought.";
    setErrors(found);
    if (Object.keys(found).length > 0) return;

    setBusy(true);
    let receiptFileId: string | null | undefined = undefined;
    if (file) {
      if (uploaded.current?.file === file) receiptFileId = uploaded.current.id;
      else {
        const up = await apiUpload<{ fileId: string }>(`/api/v1/jobs/${job.id}/receipts`, file);
        if (!up.ok) {
          setBusy(false);
          setProblem(
            up.status === 413
              ? "That photo is too big. Take it again a little smaller, or pick another."
              : up.error.message,
          );
          return;
        }
        uploaded.current = { file, id: up.data.fileId };
        receiptFileId = up.data.fileId;
      }
    } else if (editing && dropReceipt) {
      receiptFileId = null;
    }

    const body = {
      kind,
      name: trimmed,
      amountCents: money.cents,
      spentOn: day,
      ...(receiptFileId !== undefined ? { receiptFileId } : {}),
    };
    const res = editing
      ? await apiPatch(`/api/v1/jobs/${job.id}/expenses/${expense.id}`, body)
      : await apiPost(`/api/v1/jobs/${job.id}/expenses`, body, {
          idempotencyKey: key.keyFor(body),
        });
    if (!res.ok) {
      setBusy(false);
      setProblem(res.error.message);
      return;
    }
    key.done();
    await reload();
    setBusy(false);
    onClose();
  }

  return (
    <div className="stack">
      <h3>{editing ? "Change this expense" : "Add an expense"}</h3>
      {problem ? <Notice tone="error">{problem}</Notice> : null}
      <TextInput
        label="What was it for"
        id={`${prefix}-name`}
        maxLength={200}
        value={name}
        error={errors.name}
        onValueChange={setName}
      />
      <MoneyInput
        label="What it cost"
        id={`${prefix}-amount`}
        value={amount}
        error={errors.amount}
        onValueChange={setAmount}
      />
      <TextInput
        label="The day you bought it"
        id={`${prefix}-day`}
        type="date"
        value={day}
        error={errors.day}
        onValueChange={setDay}
      />
      <Select
        label="Is it a material or an extra"
        id={`${prefix}-kind`}
        value={kind}
        options={[
          { value: "material", label: "Material, like lumber or hardware" },
          { value: "extra", label: "Extra, like delivery or a rental" },
        ]}
        onValueChange={(v) => setKind(v === "extra" ? "extra" : "material")}
      />
      <div className="bb-field">
        <label className="bb-label" htmlFor={`${prefix}-photo`}>
          {editing && expense.receiptFileId
            ? "A new receipt photo (optional)"
            : "A receipt photo (optional)"}
        </label>
        <span className="bb-ctl">
          <input
            id={`${prefix}-photo`}
            type="file"
            accept="image/*"
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
          />
        </span>
        <span className="bb-help">Take a picture, or pick one from your photos.</span>
      </div>
      {editing && expense.receiptFileId && !file ? (
        dropReceipt ? (
          <div className="stack">
            <Notice tone="warning">The receipt photo comes off when you save.</Notice>
            <div>
              <Button variant="secondary" onClick={() => setDropReceipt(false)}>
                Keep the receipt photo
              </Button>
            </div>
          </div>
        ) : (
          <div>
            <Button variant="quiet" onClick={() => setDropReceipt(true)}>
              Take the receipt photo off
            </Button>
          </div>
        )
      ) : null}
      <div className="bb-actions">
        <Button loading={busy} onClick={() => void save()}>
          {editing ? "Save the change" : "Save the expense"}
        </Button>
        <Button variant="quiet" onClick={onClose}>
          Never mind
        </Button>
      </div>
    </div>
  );
}
