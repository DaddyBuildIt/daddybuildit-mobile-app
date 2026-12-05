"use client";

import {
  ENGINE_VERSION,
  formatCents,
  markupFromMargin,
  unitLabel,
  type FinalRounding,
} from "@benchbook/engine";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Button,
  ButtonLink,
  ButtonRow,
  Card,
  NumberInput,
  Notice,
  PillGroup,
  ReadoutBar,
  ReorderList,
  Select,
  Sheet,
  TextInput,
  Working,
} from "@/ui";
import { apiDelete, apiPut } from "@/lib/api-client";
import { JobsLikeThis } from "./JobsLikeThis";
import {
  applyLessons,
  describeChange,
  firstProblem,
  formFromDetail,
  lessonsFor,
  newId,
  readDraft,
  type DraftForm,
  type ExtraRow,
  type LessonChange,
  type MaterialRow,
} from "@/lib/quote-form";
import { formatMinutes as minutesText, type PriceNumbers, type QuoteDetail } from "@/lib/quotes";
import { ExtraSheet, MaterialSheet, StageSheet } from "./sheets";
import { TimeRow } from "./TimeRow";

export type KindOption = {
  id: string;
  name: string;
  stages: string[];
  stageMultipliers: Record<string, number>;
};
export type CustomerOption = { id: string; name: string };

type Save =
  { kind: "saved" } | { kind: "saving" } | { kind: "failed"; reason: string; retry: boolean };

const SAVE_DELAY_MS = 800;
const MAX_TRIES = 4;

const ROUNDINGS: { value: FinalRounding; label: string }[] = [
  { value: "none", label: "Do not round" },
  { value: "dollar", label: "Up to the next $1" },
  { value: "five_dollars", label: "Up to the next $5" },
];

/** A stage of work. Keyed by the line's id, and by a counter so a refresh resets what is typed. */
type Sheeting =
  | { sheet: "material"; row: MaterialRow | null }
  | { sheet: "extra"; row: ExtraRow | null }
  | { sheet: "stage" }
  | { sheet: "math" }
  | null;

export function QuoteBuilder({
  detail,
  kinds,
  customers,
}: {
  detail: QuoteDetail;
  kinds: KindOption[];
  customers: CustomerOption[];
}) {
  const router = useRouter();
  const quoteId = detail.id;
  const [initialForm] = useState<DraftForm>(() => formFromDetail(detail));
  const [form, setFormState] = useState<DraftForm>(initialForm);
  const [initialRate] = useState(detail.shopRateCents ?? detail.version.input.shopRateCents);
  const [rate, setRate] = useState(initialRate);
  const [sheeting, setSheeting] = useState<Sheeting>(null);
  const [badTime, setBadTime] = useState<Record<string, true>>({});
  const [epoch, setEpoch] = useState(0);
  const [lessonsDone, setLessonsDone] = useState<LessonChange[] | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteProblem, setDeleteProblem] = useState<string>();

  // The engine, in the browser, on every change. Nothing here is money math of our own.
  const reading = useMemo(() => readDraft(form, rate), [form, rate]);
  const result = reading.result;

  // The shop rate may have changed since this quote was last saved: say so, and save at the new price.
  const [notice, setNotice] = useState<string | undefined>(() => {
    const first = readDraft(formFromDetail(detail), rate);
    const was = detail.version.result.priceCents;
    return first.result && first.priceReady && first.result.priceCents !== was
      ? `Your shop rate changed since you last worked on this quote, so the price is now ${formatCents(first.result.priceCents)}. It was ${formatCents(was)}.`
      : undefined;
  });
  // A draft priced by an older engine is saved again at once, so its fingerprint carries the
  // engine that will check it when it is sent.
  const [olderEngine] = useState(() => detail.version.engineVersion !== ENGINE_VERSION);
  const startDirty = useRef(notice !== undefined || olderEngine);
  const [save, setSave] = useState<Save>(
    notice !== undefined || olderEngine ? { kind: "saving" } : { kind: "saved" },
  );

  /** Every change to the form goes through here, so the status says "Saving" at once. */
  const touch = useCallback(
    () => setSave((s) => (s.kind === "saving" ? s : { kind: "saving" })),
    [],
  );
  const setForm = useCallback(
    (update: (f: DraftForm) => DraftForm) => {
      setFormState(update);
      touch();
    },
    [touch],
  );

  // --- Saving by itself a moment after the maker stops typing -----------------
  const formRef = useRef(form);
  const rateRef = useRef(rate);
  const badTimeRef = useRef(badTime);
  const inFlight = useRef<Promise<boolean> | null>(null);
  const rerun = useRef(false);
  const timer = useRef<number | undefined>(undefined);
  const gone = useRef(false);
  useEffect(() => {
    formRef.current = form;
    rateRef.current = rate;
    badTimeRef.current = badTime;
  });

  const flush = useCallback((): Promise<boolean> => {
    if (inFlight.current) {
      rerun.current = true;
      return inFlight.current;
    }
    const job = (async () => {
      let ok = false;
      for (let attempt = 0; attempt < MAX_TRIES; attempt++) {
        ok = false;
        rerun.current = false;
        if (gone.current) return false;
        const sent = formRef.current;
        const read = readDraft(sent, rateRef.current);
        const bad = Object.keys(badTimeRef.current);
        if (bad.length > 0) {
          setSave({ kind: "failed", reason: "Check the hours and minutes.", retry: false });
          break;
        }
        if (!read.payload || !read.result) {
          setSave({ kind: "failed", reason: firstProblem(read), retry: false });
          break;
        }
        setSave({ kind: "saving" });
        const res = await apiPut<{ quote: QuoteDetail }>(`/api/v1/quotes/${quoteId}/draft`, {
          ...read.payload,
          expectedPriceCents: read.result.priceCents,
        });
        if (res.ok) {
          ok = true;
          if (formRef.current !== sent || rerun.current) continue; // changed meanwhile: save again
          setSave({ kind: "saved" });
          break;
        }
        const current = res.body?.current as PriceNumbers | undefined;
        if (res.status === 409 && res.error.code === "price_changed" && current) {
          // The server's price is not the screen's (the shop rate changed, say). Take its rate and go again.
          rateRef.current = current.shopRateCents;
          setRate(current.shopRateCents);
          setNotice(
            `Your shop rate changed, so the price is now ${formatCents(current.priceCents)}.`,
          );
          continue;
        }
        if (res.status === 401) {
          router.replace(`/sign-in?next=/app/quotes/${quoteId}`);
          setSave({ kind: "failed", reason: "Please sign in again.", retry: false });
          break;
        }
        setSave({ kind: "failed", reason: res.error.message, retry: res.status !== 409 });
        break;
      }
      return ok;
    })();
    inFlight.current = job;
    const done = () => {
      inFlight.current = null;
    };
    job.then(done, done);
    return job;
  }, [quoteId, router]);

  // A moment after the last change, save, unless something needs fixing first.
  const hasBadTime = Object.keys(badTime).length > 0;
  const mustFix = hasBadTime
    ? "Check the hours and minutes."
    : reading.payload
      ? undefined
      : firstProblem(reading);
  const edited = form !== initialForm || rate !== initialRate || hasBadTime;
  useEffect(() => {
    if (!edited && !startDirty.current) return;
    startDirty.current = false;
    if (mustFix) return;
    timer.current = window.setTimeout(() => void flush(), SAVE_DELAY_MS);
    return () => window.clearTimeout(timer.current);
  }, [form, rate, edited, mustFix, flush]);

  // Leaving the page with a change not yet saved: save it anyway.
  const dirty = save.kind === "saving" && !mustFix;
  const dirtyRef = useRef(dirty);
  useEffect(() => {
    dirtyRef.current = dirty;
  });
  useEffect(
    () => () => {
      if (dirtyRef.current && !gone.current) void flush();
    },
    [flush],
  );

  // --- Editing ------------------------------------------------------------------
  const edit = (patch: Partial<DraftForm>) => setForm((f) => ({ ...f, ...patch }));
  const kind = kinds.find((k) => k.id === form.jobTypeId);

  const lessons = kind ? lessonsFor(form.labour, kind.stageMultipliers, form.lessonsApplied) : {};
  const canApplyLessons = Object.keys(lessons).length > 0;
  function useLessons() {
    if (!canApplyLessons) return;
    const applied = applyLessons(form.labour, lessons, form.lessonsApplied, form.rawMinutes);
    // The update reads the newest form, so a second press that sneaks in finds the lessons used.
    setForm((f) => {
      const again = applyLessons(f.labour, lessons, f.lessonsApplied, f.rawMinutes);
      return { ...f, labour: again.labour, lessonsApplied: again.applied, rawMinutes: again.raw };
    });
    setLessonsDone(applied.changes);
    setEpoch((n) => n + 1);
    setBadTime({});
  }

  const marginText = form.margin.trim().replace(/%$/, "");
  let markupHelp = "Your profit as a share of the price.";
  if (!reading.problems.margin) {
    try {
      markupHelp = `That is a markup of ${markupFromMargin(Number(marginText))}%. Margin is your profit as a share of the price; markup is your profit as a share of your cost.`;
    } catch {
      /* keep the plain help */
    }
  }

  async function openPreview() {
    window.clearTimeout(timer.current);
    if (save.kind !== "saved" || formRef.current !== form) {
      const ok = await flush();
      if (!ok) return;
    }
    router.push(`/app/quotes/${quoteId}/preview`);
  }

  async function removeQuote() {
    setDeleting(true);
    setDeleteProblem(undefined);
    gone.current = true;
    window.clearTimeout(timer.current);
    const res = await apiDelete<{ deleted: true }>(`/api/v1/quotes/${quoteId}`);
    if (!res.ok) {
      gone.current = false;
      setDeleting(false);
      setDeleteProblem(res.error.message);
      return;
    }
    router.replace("/app/quotes");
  }

  const kindOptions = kinds.map((k) => ({ value: k.id, label: k.name }));
  const customerOptions = customers.map((c) => ({ value: c.id, label: c.name }));
  const takenStages = form.labour.map((l) => l.stage);
  const stageSuggestions = (kind?.stages ?? []).filter(
    (s) => !takenStages.some((t) => t.toLowerCase() === s.toLowerCase()),
  );

  const status =
    mustFix && edited
      ? `Not saved: ${mustFix}`
      : save.kind === "saved"
        ? "Saved"
        : save.kind === "saving"
          ? "Saving"
          : `Not saved: ${save.reason}`;
  const canRetry = !(mustFix && edited) && save.kind === "failed" && save.retry;

  const change = detail.change ?? null;

  return (
    <>
      {notice ? <Notice tone="info">{notice}</Notice> : null}
      {change ? (
        <Notice tone="info" title="A change to a job">
          <span className="bb-break">Why: {change.reason}</span> The job keeps the version it has
          until your customer approves this one. Change what you need, then preview and send it.
        </Notice>
      ) : null}

      <Card title="The job">
        <div className="stack">
          <TextInput
            label="Title"
            help="What the customer sees at the top."
            name="title"
            value={form.title}
            onValueChange={(v) => edit({ title: v })}
            error={reading.problems.title}
            autoComplete="off"
          />
          <Select
            label="Kind of job"
            name="jobTypeId"
            placeholder="None"
            value={form.jobTypeId}
            onValueChange={(v) => edit({ jobTypeId: v })}
            options={kindOptions}
          />
          <Select
            label="Customer"
            name="customerId"
            placeholder="No customer yet"
            value={form.customerId}
            onValueChange={(v) => edit({ customerId: v })}
            options={customerOptions}
          />
          <p className="bb-help">
            Not on the list? <Link href="/app/more/customers">Add a customer</Link>, then come back.
          </p>
        </div>
      </Card>

      <JobsLikeThis kindId={form.jobTypeId} />

      <Card title="Materials">
        <div className="stack">
          {form.materials.length === 0 ? (
            <p className="bb-help">Wood, hardware, finish: whatever you buy for this job.</p>
          ) : (
            <ul className="bb-items">
              {form.materials.map((m, i) => (
                <li key={m.id}>
                  <div className="bb-item__head">
                    <strong className="bb-break">{m.name}</strong>
                    <span className="bb-item__amount">
                      {result?.materials[i] ? formatCents(result.materials[i]!.totalCents) : ""}
                    </span>
                  </div>
                  <span className="bb-item__detail">
                    {m.quantity} {unitLabel(m.unit, m.quantity)} at {formatCents(m.unitCostCents)}{" "}
                    each, {m.wastePercent}% waste
                  </span>
                  <div>
                    <Button
                      variant="secondary"
                      onClick={() => setSheeting({ sheet: "material", row: m })}
                    >
                      Edit<span className="bb-sr-only"> {m.name}</span>
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
          <Button variant="secondary" onClick={() => setSheeting({ sheet: "material", row: null })}>
            Add a material
          </Button>
        </div>
      </Card>

      <Card title="Time by stage">
        <div className="stack">
          {form.labour.length === 0 ? (
            <p className="bb-help">
              Add the stages of work this job takes, with the time each one takes.
            </p>
          ) : (
            <ul className="bb-items">
              {form.labour.map((l, i) => (
                <li key={`${l.id}-${epoch}`}>
                  <TimeRow
                    row={l}
                    totalCents={result?.labour[i]?.totalCents}
                    onChange={(minutes) => {
                      setBadTime((b) => {
                        const next = { ...b };
                        if (minutes === null) next[l.id] = true;
                        else delete next[l.id];
                        return next;
                      });
                      touch();
                      if (minutes !== null) {
                        setForm((f) => ({
                          ...f,
                          labour: f.labour.map((x) => (x.id === l.id ? { ...x, minutes } : x)),
                        }));
                      }
                    }}
                    onRemove={() => {
                      touch();
                      setBadTime((b) => {
                        const next = { ...b };
                        delete next[l.id];
                        return next;
                      });
                      setForm((f) => ({ ...f, labour: f.labour.filter((x) => x.id !== l.id) }));
                    }}
                  />
                </li>
              ))}
            </ul>
          )}
          {result && form.labour.length > 0 ? (
            <p className="bb-help">
              Total time: {minutesText(result.labourMinutes)}, at {formatCents(rate)} an hour.
            </p>
          ) : null}
          <Button variant="secondary" onClick={() => setSheeting({ sheet: "stage" })}>
            Add a stage
          </Button>
          {canApplyLessons ? (
            <div className="stack">
              <p className="bb-help">
                Your past jobs of this kind ran differently from the time you quoted on some stages.
                You choose whether to use that here.
              </p>
              <Button variant="secondary" onClick={useLessons}>
                Use what your past jobs taught you
              </Button>
            </div>
          ) : null}
          {!canApplyLessons && !lessonsDone && Object.keys(form.lessonsApplied).length > 0 ? (
            <p className="bb-help">
              What your past jobs taught you is already used on this quote. It is only used once, so
              the time is not multiplied again.
            </p>
          ) : null}
          {lessonsDone ? (
            <Notice tone="success">
              {lessonsDone.length === 0
                ? "Your past jobs would not change any time on this quote."
                : lessonsDone.map(describeChange).join(" ")}
            </Notice>
          ) : null}
        </div>
      </Card>

      <Card title="Extras">
        <div className="stack">
          {form.extras.length === 0 ? (
            <p className="bb-help">Delivery, hardware, anything else that costs you money.</p>
          ) : (
            <ul className="bb-items">
              {form.extras.map((x) => (
                <li key={x.id}>
                  <div className="bb-item__head">
                    <strong className="bb-break">{x.name}</strong>
                    <span className="bb-item__amount">{formatCents(x.amountCents)}</span>
                  </div>
                  <div>
                    <Button
                      variant="secondary"
                      onClick={() => setSheeting({ sheet: "extra", row: x })}
                    >
                      Edit<span className="bb-sr-only"> {x.name}</span>
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
          <Button variant="secondary" onClick={() => setSheeting({ sheet: "extra", row: null })}>
            Add an extra
          </Button>
        </div>
      </Card>

      <Card title="Price">
        <div className="stack">
          <NumberInput
            label="Margin"
            help={markupHelp}
            suffix="%"
            name="margin"
            value={form.margin}
            onValueChange={(v) => edit({ margin: v })}
            error={reading.problems.margin}
          />
          <PillGroup
            legend="Round the price"
            stack
            name="finalRounding"
            value={form.finalRounding}
            onValueChange={(v) => edit({ finalRounding: v as FinalRounding })}
            options={ROUNDINGS}
          />
          <NumberInput
            label="Deposit"
            help={
              result && reading.priceReady && result.depositCents !== null
                ? `That is ${formatCents(result.depositCents)} to start.`
                : "The share of the price to ask for up front."
            }
            suffix="%"
            name="deposit"
            value={form.deposit}
            onValueChange={(v) => edit({ deposit: v })}
            error={reading.problems.deposit}
          />
          {reading.problems.general ? (
            <Notice tone="error">{reading.problems.general}</Notice>
          ) : null}
        </div>
      </Card>

      <Card title="What your customer sees">
        <div className="stack">
          <p className="bb-help">
            A short list of what they get. They see these lines, one price and the deposit, and
            nothing about your costs.
          </p>
          <ReorderList
            items={form.lines}
            itemKey={(l) => l.key}
            itemLabel={(l, i) => l.description.trim() || `line ${i + 1}`}
            onMove={(from, to) =>
              setForm((f) => {
                const lines = [...f.lines];
                lines.splice(to, 0, lines.splice(from, 1)[0]!);
                return { ...f, lines };
              })
            }
            onRemove={(i) => setForm((f) => ({ ...f, lines: f.lines.filter((_, at) => at !== i) }))}
          >
            {(line, i) => (
              <div className="stack">
                <TextInput
                  label={`Line ${i + 1}`}
                  name={`line-${line.key}`}
                  value={line.description}
                  onValueChange={(v) =>
                    setForm((f) => ({
                      ...f,
                      lines: f.lines.map((l) =>
                        l.key === line.key ? { ...l, description: v } : l,
                      ),
                    }))
                  }
                  error={reading.lineProblems[line.key]}
                  autoComplete="off"
                />
                <div className="bb-two">
                  <NumberInput
                    label={`How many, line ${i + 1}`}
                    help="Optional."
                    name={`qty-${line.key}`}
                    value={line.quantity}
                    onValueChange={(v) =>
                      setForm((f) => ({
                        ...f,
                        lines: f.lines.map((l) => (l.key === line.key ? { ...l, quantity: v } : l)),
                      }))
                    }
                  />
                  <TextInput
                    label={`Unit, line ${i + 1}`}
                    help="Like chairs. Optional."
                    name={`unit-${line.key}`}
                    value={line.unit}
                    onValueChange={(v) =>
                      setForm((f) => ({
                        ...f,
                        lines: f.lines.map((l) => (l.key === line.key ? { ...l, unit: v } : l)),
                      }))
                    }
                    autoComplete="off"
                  />
                </div>
              </div>
            )}
          </ReorderList>
          <Button
            variant="secondary"
            onClick={() =>
              setForm((f) => ({
                ...f,
                lines: [...f.lines, { key: newId(), description: "", quantity: "", unit: "" }],
              }))
            }
          >
            Add a line
          </Button>
          <Button onClick={() => void openPreview()}>Preview and send</Button>
        </div>
      </Card>

      {change ? (
        <Card title="Not going ahead?">
          <div className="stack">
            <p className="bb-help">
              Drop this change from the job&apos;s page. The job keeps the version it has.
            </p>
            <ButtonLink variant="secondary" href={`/app/jobs/${change.jobId}`}>
              Open the job
            </ButtonLink>
          </div>
        </Card>
      ) : (
        <Card title="Delete this quote">
          {confirmDelete ? (
            <div className="stack">
              <Notice tone="warning">
                Delete this quote? It is gone for good. A quote you have sent cannot be deleted.
              </Notice>
              {deleteProblem ? <Notice tone="error">{deleteProblem}</Notice> : null}
              <ButtonRow>
                <Button variant="danger" loading={deleting} onClick={() => void removeQuote()}>
                  Yes, delete this quote
                </Button>
                <Button variant="secondary" onClick={() => setConfirmDelete(false)}>
                  Keep this quote
                </Button>
              </ButtonRow>
            </div>
          ) : (
            <Button variant="secondary" onClick={() => setConfirmDelete(true)}>
              Delete this quote
            </Button>
          )}
        </Card>
      )}

      <ReadoutBar
        label="Your price"
        valueLabel="Price"
        value={result && reading.priceReady ? formatCents(result.priceCents) : "-"}
        details={
          result && reading.priceReady
            ? [
                { label: "Cost", value: formatCents(result.costCents) },
                { label: "Profit", value: formatCents(result.profitCents) },
              ]
            : [{ label: "Cost", value: result ? formatCents(result.costCents) : "-" }]
        }
      >
        <span className="bb-bar__status" role="status" aria-live="polite">
          {status}
        </span>
        {canRetry ? (
          <Button variant="secondary" onClick={() => void flush()}>
            Try again
          </Button>
        ) : null}
        <Button
          variant="secondary"
          disabled={!result || !reading.priceReady}
          onClick={() => setSheeting({ sheet: "math" })}
        >
          Show the math
        </Button>
      </ReadoutBar>

      {sheeting?.sheet === "material" ? (
        <MaterialSheet
          key={sheeting.row?.id ?? "new"}
          row={sheeting.row}
          onClose={() => setSheeting(null)}
          onSave={(row) => {
            setForm((f) => ({
              ...f,
              materials: f.materials.some((m) => m.id === row.id)
                ? f.materials.map((m) => (m.id === row.id ? row : m))
                : [...f.materials, row],
            }));
            setSheeting(null);
          }}
          onRemove={() => {
            const id = sheeting.row?.id;
            setForm((f) => ({ ...f, materials: f.materials.filter((m) => m.id !== id) }));
            setSheeting(null);
          }}
        />
      ) : null}
      {sheeting?.sheet === "extra" ? (
        <ExtraSheet
          key={sheeting.row?.id ?? "new"}
          row={sheeting.row}
          onClose={() => setSheeting(null)}
          onSave={(row) => {
            setForm((f) => ({
              ...f,
              extras: f.extras.some((x) => x.id === row.id)
                ? f.extras.map((x) => (x.id === row.id ? row : x))
                : [...f.extras, row],
            }));
            setSheeting(null);
          }}
          onRemove={() => {
            const id = sheeting.row?.id;
            setForm((f) => ({ ...f, extras: f.extras.filter((x) => x.id !== id) }));
            setSheeting(null);
          }}
        />
      ) : null}
      {sheeting?.sheet === "stage" ? (
        <StageSheet
          suggestions={stageSuggestions}
          taken={takenStages}
          onClose={() => setSheeting(null)}
          onAdd={(stage) => {
            setForm((f) => ({ ...f, labour: [...f.labour, { id: newId(), stage, minutes: 0 }] }));
            setSheeting(null);
          }}
        />
      ) : null}
      {sheeting?.sheet === "math" && result ? (
        <Sheet open onClose={() => setSheeting(null)} title="The math">
          <Working steps={result.working} defaultOpen title="How this price was worked out" />
        </Sheet>
      ) : null}
    </>
  );
}
