"use client";

import { useState, type FormEvent } from "react";
import { Button, ButtonLink, ButtonRow, Notice, Sheet, TextArea, TextInput } from "@/ui";
import { apiDelete, apiPatch, apiPost } from "@/lib/api-client";
import { CUSTOMER_LIMITS, type CustomerView } from "@/lib/customers";
import { SOURCE_OPTIONS } from "@/lib/facts";
import { useIdempotencyKey } from "@/lib/use-idempotency-key";
import { FactPick } from "../../FactPick";

type Field = "name" | "email" | "phone" | "note" | "source";

/** Add a customer (`customer` is null) or change or delete one. */
export function CustomerEditor({
  customer,
  onDone,
  onClose,
}: {
  customer: CustomerView | null;
  onDone: (message: string) => void;
  onClose: () => void;
}) {
  const [values, setValues] = useState({
    name: customer?.name ?? "",
    email: customer?.email ?? "",
    phone: customer?.phone ?? "",
    note: customer?.note ?? "",
    // Where they came from: "" when nothing is chosen.
    source: customer?.source ?? "",
  });
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const key = useIdempotencyKey();

  const set = (field: Field) => (value: string) => {
    setValues((v) => ({ ...v, [field]: value }));
    setErrors((e) => ({ ...e, [field]: undefined }));
  };

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setProblem(undefined);
    if (values.name.trim() === "") {
      setErrors({ name: "Type the customer's name." });
      return;
    }
    setBusy(true);
    // A cleared choice is sent as null, which clears it on the customer.
    const body = { ...values, source: values.source === "" ? null : values.source };
    const res = customer
      ? await apiPatch<{ customer: CustomerView }>(`/api/v1/customers/${customer.id}`, body)
      : await apiPost<{ customer: CustomerView }>("/api/v1/customers", body, {
          idempotencyKey: key.keyFor(body),
        });
    setBusy(false);
    if (!res.ok) {
      if (res.error.fields) setErrors(res.error.fields);
      else setProblem(res.error.message);
      return;
    }
    key.done();
    onDone(customer ? `Saved ${res.data.customer.name}.` : `Added ${res.data.customer.name}.`);
  }

  async function remove() {
    if (!customer) return;
    setBusy(true);
    setProblem(undefined);
    const res = await apiDelete(`/api/v1/customers/${customer.id}`);
    setBusy(false);
    if (!res.ok) {
      setConfirming(false);
      setProblem(res.error.message);
      return;
    }
    onDone(`Deleted ${customer.name}.`);
  }

  return (
    <Sheet open onClose={onClose} title={customer ? "Edit customer" : "Add a customer"}>
      <form className="stack" onSubmit={onSubmit} noValidate>
        {problem ? <Notice tone="error">{problem}</Notice> : null}
        <TextInput
          label="Name"
          name="customerName"
          value={values.name}
          onValueChange={set("name")}
          error={errors.name}
          maxLength={CUSTOMER_LIMITS.name}
          autoComplete="off"
        />
        <TextInput
          label="Email"
          help="Optional."
          name="customerEmail"
          type="email"
          inputMode="email"
          value={values.email}
          onValueChange={set("email")}
          error={errors.email}
          autoComplete="off"
        />
        <TextInput
          label="Phone"
          help="Optional."
          name="customerPhone"
          type="tel"
          value={values.phone}
          onValueChange={set("phone")}
          error={errors.phone}
          autoComplete="off"
        />
        <TextArea
          label="Note"
          help="Only you see this."
          name="customerNote"
          value={values.note}
          onValueChange={set("note")}
          error={errors.note}
        />
        <FactPick
          legend="Where did they come from?"
          name="customerSource"
          options={SOURCE_OPTIONS}
          value={values.source}
          onChange={set("source")}
        />
        <Button type="submit" block loading={busy && !confirming}>
          {customer ? "Save changes" : "Add this customer"}
        </Button>
      </form>

      {customer ? (
        <ButtonLink variant="secondary" block href={`/app/more/customers/${customer.id}`}>
          See their history
        </ButtonLink>
      ) : null}

      {customer && !confirming ? (
        <Button variant="secondary" block onClick={() => setConfirming(true)}>
          Delete this customer
        </Button>
      ) : null}

      {customer && confirming ? (
        <div className="stack">
          <Notice tone="warning" title={`Delete ${customer.name}?`}>
            This cannot be undone. A customer who has quotes cannot be deleted.
          </Notice>
          <ButtonRow>
            <Button variant="danger" loading={busy} onClick={() => void remove()}>
              Yes, delete
            </Button>
            <Button variant="secondary" disabled={busy} onClick={() => setConfirming(false)}>
              Keep this customer
            </Button>
          </ButtonRow>
        </div>
      ) : null}
    </Sheet>
  );
}
