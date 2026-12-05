"use client";

import { UNITS, type Unit } from "@benchbook/engine";
import { useState, type FormEvent } from "react";
import { Button, ButtonRow, MoneyInput, NumberInput, Select, Sheet, TextInput } from "@/ui";
import {
  newId,
  readExtra,
  readMaterial,
  type ExtraRow,
  type MaterialFields,
  type MaterialProblems,
  type MaterialRow,
} from "@/lib/quote-form";
import { QUOTE_LIMITS } from "@/lib/quotes";
import { centsToFieldText } from "@/lib/shop-rate-form";

const UNIT_OPTIONS = UNITS.map((u) => ({ value: u.key, label: u.label }));

/** Add or change one material, in a sheet so the page stays short. `row` is null for a new one. */
export function MaterialSheet({
  row,
  onSave,
  onRemove,
  onClose,
}: {
  row: MaterialRow | null;
  onSave: (row: MaterialRow) => void;
  onRemove: () => void;
  onClose: () => void;
}) {
  const [fields, setFields] = useState<MaterialFields>({
    name: row?.name ?? "",
    quantity: row ? String(row.quantity) : "",
    unit: row?.unit ?? "each",
    cost: row ? centsToFieldText(row.unitCostCents) : "",
    waste: row ? String(row.wastePercent) : "0",
  });
  const [attempted, setAttempted] = useState(false);
  const set = (key: keyof MaterialFields) => (value: string) =>
    setFields((f) => ({ ...f, [key]: value }));
  const read = readMaterial(fields, row?.id ?? newId());
  const shown = (key: keyof MaterialProblems) => (attempted ? read.problems[key] : undefined);

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    setAttempted(true);
    if (read.row) onSave(read.row);
  }

  return (
    <Sheet open onClose={onClose} title={row ? "Change this material" : "Add a material"}>
      <form className="stack" onSubmit={onSubmit} noValidate>
        <TextInput
          label="Name"
          help="Like 8/4 walnut or hardwax oil."
          name="materialName"
          value={fields.name}
          onValueChange={set("name")}
          error={shown("name")}
          autoComplete="off"
          maxLength={QUOTE_LIMITS.name + 20}
        />
        <div className="bb-two">
          <NumberInput
            label="Quantity"
            name="materialQuantity"
            value={fields.quantity}
            onValueChange={set("quantity")}
            error={shown("quantity")}
          />
          <Select
            label="Unit"
            name="materialUnit"
            value={fields.unit}
            onValueChange={(v) => set("unit")(v as Unit)}
            options={UNIT_OPTIONS}
          />
        </div>
        <MoneyInput
          label="Cost of one unit"
          name="materialCost"
          value={fields.cost}
          onValueChange={set("cost")}
          error={shown("cost")}
          placeholder="12.00"
        />
        <NumberInput
          label="Waste"
          help="Extra you buy for cuts and mistakes. 10 means you buy 10% more."
          suffix="%"
          name="materialWaste"
          value={fields.waste}
          onValueChange={set("waste")}
          error={shown("waste")}
        />
        <Button type="submit" block>
          {row ? "Save this material" : "Add this material"}
        </Button>
        {row ? (
          <ButtonRow>
            <Button variant="secondary" onClick={onRemove}>
              Remove this material
            </Button>
          </ButtonRow>
        ) : null}
      </form>
    </Sheet>
  );
}

/** Add or change one extra, such as delivery. */
export function ExtraSheet({
  row,
  onSave,
  onRemove,
  onClose,
}: {
  row: ExtraRow | null;
  onSave: (row: ExtraRow) => void;
  onRemove: () => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(row?.name ?? "");
  const [amount, setAmount] = useState(row ? centsToFieldText(row.amountCents) : "");
  const [attempted, setAttempted] = useState(false);
  const read = readExtra({ name, amount }, row?.id ?? newId());

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    setAttempted(true);
    if (read.row) onSave(read.row);
  }

  return (
    <Sheet open onClose={onClose} title={row ? "Change this extra" : "Add an extra"}>
      <form className="stack" onSubmit={onSubmit} noValidate>
        <TextInput
          label="Name"
          help="Like Delivery or Hardware."
          name="extraName"
          value={name}
          onValueChange={setName}
          error={attempted ? read.problems.name : undefined}
          autoComplete="off"
        />
        <MoneyInput
          label="Amount"
          name="extraAmount"
          value={amount}
          onValueChange={setAmount}
          error={attempted ? read.problems.amount : undefined}
          placeholder="50.00"
        />
        <Button type="submit" block>
          {row ? "Save this extra" : "Add this extra"}
        </Button>
        {row ? (
          <ButtonRow>
            <Button variant="secondary" onClick={onRemove}>
              Remove this extra
            </Button>
          </ButtonRow>
        ) : null}
      </form>
    </Sheet>
  );
}

/** Add a stage of work to the quote: one of the kind's stages, or one the maker names. */
export function StageSheet({
  suggestions,
  taken,
  onAdd,
  onClose,
}: {
  suggestions: string[];
  taken: string[];
  onAdd: (stage: string) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState("");
  const [attempted, setAttempted] = useState(false);
  const stage = name.trim();
  const problem =
    stage === ""
      ? "Name the stage, like Milling."
      : stage.length > QUOTE_LIMITS.stage
        ? `Keep the name to ${QUOTE_LIMITS.stage} characters or fewer.`
        : taken.some((t) => t.toLowerCase() === stage.toLowerCase())
          ? "That stage is already in this quote."
          : undefined;

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    setAttempted(true);
    if (!problem) onAdd(stage);
  }

  return (
    <Sheet open onClose={onClose} title="Add a stage">
      <form className="stack" onSubmit={onSubmit} noValidate>
        {suggestions.length > 0 ? (
          <div className="stack">
            <p className="bb-help">Steps of this kind of job that are not in the quote yet:</p>
            <ButtonRow>
              {suggestions.map((s) => (
                <Button key={s} variant="secondary" onClick={() => onAdd(s)}>
                  {s}
                </Button>
              ))}
            </ButtonRow>
          </div>
        ) : null}
        <TextInput
          label="Name of the stage"
          help="Or type your own, like Glue up."
          name="stageName"
          value={name}
          onValueChange={setName}
          error={attempted ? problem : undefined}
          autoComplete="off"
        />
        <Button type="submit" block>
          Add this stage
        </Button>
      </form>
    </Sheet>
  );
}
