// The app's state lives here, in memory, and is mirrored to local storage on
// every change. Anything that must still go to the shared database is kept in
// a "not yet saved" list (also in local storage) until a write succeeds.
import type { CustomerSource, LostReason, OverReason } from "@benchbook/engine";
import type {
  AppState,
  DocKey,
  Job,
  Misc,
  Quote,
  QuoteDraft,
  RateInputs,
  Shop,
  TimeEntry,
} from "./types";
import { parseState, ShapeError } from "./validate";
import { deepClone, newId, todayText } from "./util";
import {
  draftFromVersion,
  lockVersion,
  tryRate,
  computeJobCloseout,
  applyTaught,
  type TaughtChange,
} from "./calc";
import { buildSample } from "./sample";
import { emptyState } from "./store-defaults";

export interface LocalStore {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
}

/** Local storage that never throws. */
export function browserLocal(): LocalStore {
  return {
    get(key) {
      try {
        return window.localStorage.getItem(key);
      } catch {
        return null;
      }
    },
    set(key, value) {
      try {
        window.localStorage.setItem(key, value);
      } catch {
        /* storage may be blocked or full: the page keeps working in memory */
      }
    },
    remove(key) {
      try {
        window.localStorage.removeItem(key);
      } catch {
        /* ignore */
      }
    },
  };
}

export function memoryLocal(): LocalStore {
  const m = new Map<string, string>();
  return {
    get: (k) => m.get(k) ?? null,
    set: (k, v) => void m.set(k, v),
    remove: (k) => void m.delete(k),
  };
}

export { DEFAULT_KINDS, DEFAULT_STAGES, defaultRate, emptyState } from "./store-defaults";

export const STATE_KEY = "bb.state.v1";
export const PENDING_KEY = "bb.pending.v1";

export type PendingOp = "set" | "delete";
export type Pending = Record<DocKey, PendingOp>;

export interface ChangeEvent {
  /** "local" for the owner's own edits, "remote" when the database brought something in. */
  source: "local" | "remote" | "reset";
  keys: DocKey[];
}

export class Store {
  state: AppState;
  pending: Pending = {};
  private listeners = new Set<(e: ChangeEvent) => void>();
  private last = 0;

  constructor(
    private local: LocalStore,
    private clock: () => Date = () => new Date(),
  ) {
    this.state = emptyState(new Date(0).toISOString());
    this.load();
  }

  /** A strictly increasing time stamp, so two edits never share one. */
  stamp(): string {
    const t = Math.max(this.clock().getTime(), this.last + 1);
    this.last = t;
    return new Date(t).toISOString();
  }

  private load() {
    const raw = this.local.get(STATE_KEY);
    if (raw) {
      try {
        this.state = parseState(JSON.parse(raw));
      } catch (e) {
        if (!(e instanceof ShapeError) && !(e instanceof SyntaxError)) throw e;
        this.state = emptyState(new Date(0).toISOString());
      }
    }
    const p = this.local.get(PENDING_KEY);
    if (p) {
      try {
        const parsed = JSON.parse(p) as unknown;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
            if (v === "set" || v === "delete") this.pending[k] = v;
          }
        }
      } catch {
        /* a damaged list is dropped; sync will re-send anything newer */
      }
    }
  }

  persist() {
    this.local.set(STATE_KEY, JSON.stringify(this.state));
    this.local.set(PENDING_KEY, JSON.stringify(this.pending));
  }

  subscribe(fn: (e: ChangeEvent) => void): () => void {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  }

  emit(e: ChangeEvent) {
    for (const fn of this.listeners) fn(e);
  }

  get hasData(): boolean {
    return this.state.shop.mode !== "none";
  }

  // ---- documents ----------------------------------------------------------

  /** What goes in the database for a key, or undefined when there is nothing. */
  docFor(key: DocKey): Record<string, unknown> | undefined {
    if (key === "shop") {
      return {
        shop: this.state.shop,
        deleted: this.state.deleted,
        updatedAt: this.state.shop.updatedAt,
      } as unknown as Record<string, unknown>;
    }
    if (key === "misc") return this.state.misc as unknown as Record<string, unknown>;
    const id = key.slice(2);
    if (key.startsWith("q:")) return this.state.quotes[id] as unknown as Record<string, unknown>;
    if (key.startsWith("j:")) return this.state.jobs[id] as unknown as Record<string, unknown>;
    return undefined;
  }

  docStamp(key: DocKey): string | undefined {
    const d = this.docFor(key) as { updatedAt?: string } | undefined;
    return d?.updatedAt;
  }

  /** Mark documents as changed: stamp them, queue them for the database, save locally. */
  commit(keys: DocKey[]) {
    const now = this.stamp();
    for (const key of keys) {
      if (key === "shop") this.state.shop.updatedAt = now;
      else if (key === "misc") this.state.misc.updatedAt = now;
      else if (key.startsWith("q:")) {
        const q = this.state.quotes[key.slice(2)];
        if (q) q.updatedAt = now;
      } else if (key.startsWith("j:")) {
        const j = this.state.jobs[key.slice(2)];
        if (j) j.updatedAt = now;
      }
      if (this.pending[key] !== "delete") this.pending[key] = "set";
    }
    this.persist();
    this.emit({ source: "local", keys });
  }

  private remove(kind: "q" | "j", id: string) {
    const key = `${kind}:${id}`;
    if (kind === "q") delete this.state.quotes[id];
    else delete this.state.jobs[id];
    this.state.deleted[key] = this.stamp();
    this.pending[key] = "delete";
    this.pending["shop"] = "set";
    this.persist();
    this.emit({ source: "local", keys: [key, "shop"] });
  }

  /** Mark one pending write as done, only if nothing newer was queued meanwhile. */
  settle(key: DocKey, op: PendingOp, wroteStamp: string | undefined) {
    if (this.pending[key] !== op) return;
    if (op === "set" && this.docStamp(key) !== wroteStamp) return;
    delete this.pending[key];
    this.persist();
  }

  // ---- shop ---------------------------------------------------------------

  setRateInput(field: keyof RateInputs, value: string) {
    this.state.shop.rate[field] = value;
    this.commit(["shop"]);
  }

  /** Called when the owner starts setting up the shop. */
  beginShop() {
    if (this.state.shop.mode === "none") {
      this.state.shop.mode = "real";
      this.commit(["shop"]);
    }
  }

  addToList(which: "kinds" | "stages", raw: string): string | null {
    const value = raw.trim().replace(/\s+/g, " ");
    if (!value) return "Type a name first.";
    if (value.length > 60) return "Keep the name under 60 letters.";
    if (/^\d+$/.test(value)) return "Use a word, not just a number.";
    const list = this.state.shop[which];
    if (list.some((x) => x.toLowerCase() === value.toLowerCase()))
      return "That one is already there.";
    list.push(value);
    this.commit(["shop"]);
    return null;
  }

  removeFromList(which: "kinds" | "stages", value: string) {
    const list = this.state.shop[which];
    const i = list.indexOf(value);
    if (i >= 0) {
      list.splice(i, 1);
      this.commit(["shop"]);
    }
  }

  rate() {
    return tryRate(this.state.shop.rate);
  }

  // ---- quotes ---------------------------------------------------------------

  newDraft(): QuoteDraft {
    return {
      materials: [],
      labour: [],
      extras: [],
      margin: "30",
      rounding: "none",
      deposit: "50",
      includes: "",
      taught: false,
      taughtNote: "",
    };
  }

  createQuote(): Quote {
    const now = this.stamp();
    const q: Quote = {
      id: newId("q"),
      jobName: "",
      kind: this.state.shop.kinds[0] ?? "",
      description: "",
      draft: this.newDraft(),
      versions: [],
      approvedAt: null,
      approvedVersion: null,
      jobId: null,
      createdAt: now,
      updatedAt: now,
    };
    this.state.quotes[q.id] = q;
    this.commit([`q:${q.id}`]);
    return q;
  }

  deleteQuote(id: string) {
    const q = this.state.quotes[id];
    if (!q) return;
    this.remove("q", id);
  }

  async lockQuote(id: string): Promise<void> {
    const q = this.state.quotes[id];
    const rate = this.rate();
    if (!q || !q.draft) return;
    if (!rate) throw new Error("no-rate");
    const v = await lockVersion(q, q.draft, rate.rateCents, this.stamp());
    // The quote may have changed while the fingerprint was worked out.
    const again = this.state.quotes[id];
    if (!again || !again.draft) return;
    again.versions.push(v);
    again.draft = null;
    again.approvedAt = null;
    again.approvedVersion = null;
    this.commit([`q:${id}`]);
  }

  /** Editing a locked quote starts the next version as a draft. */
  editLocked(id: string) {
    const q = this.state.quotes[id];
    if (!q || q.draft || q.jobId) return;
    const last = q.versions[q.versions.length - 1];
    if (!last) return;
    q.draft = draftFromVersion(last);
    q.approvedAt = null;
    q.approvedVersion = null;
    this.clearLost(q);
    this.commit([`q:${id}`]);
  }

  approveQuote(id: string) {
    const q = this.state.quotes[id];
    if (!q || q.draft || q.versions.length === 0 || q.approvedAt) return;
    q.approvedAt = this.stamp();
    q.approvedVersion = q.versions[q.versions.length - 1]!.n;
    this.clearLost(q);
    this.commit([`q:${id}`]);
  }

  /** A quote that is back in play carries no lost mark, as in the full app. */
  private clearLost(q: Quote) {
    delete q.lostAt;
    delete q.lostReason;
  }

  /** The customer said no. The reason is optional. Only a locked quote with no job can be lost. */
  markLost(id: string, reason: LostReason | null): boolean {
    const q = this.state.quotes[id];
    if (!q || q.draft || q.versions.length === 0 || q.jobId || q.approvedAt) return false;
    q.lostAt = this.stamp();
    q.lostReason = reason;
    this.commit([`q:${id}`]);
    return true;
  }

  /** Undo "the customer said no". */
  reopenLost(id: string) {
    const q = this.state.quotes[id];
    if (!q || !q.lostAt) return;
    this.clearLost(q);
    this.commit([`q:${id}`]);
  }

  /** Where the customer came from. Null clears it. */
  setCustomerSource(id: string, source: CustomerSource | null) {
    const q = this.state.quotes[id];
    if (!q) return;
    if (source === null) delete q.customerSource;
    else q.customerSource = source;
    this.commit([`q:${id}`]);
  }

  /** Apply what past jobs taught, only when the owner asks. */
  applyTaughtToQuote(id: string): TaughtChange[] {
    const q = this.state.quotes[id];
    if (!q || !q.draft || q.draft.taught) return [];
    const accepted = this.state.misc.accepted[q.kind] ?? {};
    const { draft, changes } = applyTaught(q.draft, accepted);
    q.draft = {
      ...draft,
      taughtNote:
        changes.length === 0
          ? "Nothing in this quote needed changing."
          : changes
              .map(
                (c) =>
                  `${c.stage}: ${c.beforeMinutes} min became ${c.afterMinutes} min (x${c.multiplier})`,
              )
              .join(". "),
    };
    this.commit([`q:${id}`]);
    return changes;
  }

  // ---- jobs -----------------------------------------------------------------

  startJob(quoteId: string): Job | null {
    const q = this.state.quotes[quoteId];
    if (!q || !q.approvedAt || q.jobId) return null;
    const v = q.versions.find((x) => x.n === q.approvedVersion);
    if (!v) return null;
    const now = this.stamp();
    const job: Job = {
      id: newId("j"),
      quoteId,
      versionN: v.n,
      name: v.customer.jobName,
      kind: q.kind,
      startedAt: now,
      status: "open",
      quotedStages: v.result.labourByStage.map((s) => ({ stage: s.stage, minutes: s.minutes })),
      quotedMaterialsCents: v.result.materialsSubtotalCents,
      quotedExtrasCents: v.result.extrasSubtotalCents,
      quotedPriceCents: v.result.priceCents,
      depositDueCents: v.result.depositCents,
      entries: [],
      expenses: [],
      deposits: [],
      closeout: null,
      updatedAt: now,
    };
    this.state.jobs[job.id] = job;
    q.jobId = job.id;
    this.commit([`j:${job.id}`, `q:${quoteId}`]);
    return job;
  }

  deleteJob(id: string) {
    if (!this.state.jobs[id]) return;
    const q = Object.values(this.state.quotes).find((x) => x.jobId === id);
    if (this.state.misc.timer?.jobId === id) {
      this.state.misc.timer = null;
      this.commit(["misc"]);
    }
    if (q) {
      q.jobId = null;
      this.commit([`q:${q.id}`]);
    }
    this.remove("j", id);
  }

  startTimer(jobId: string, stage: string): boolean {
    const job = this.state.jobs[jobId];
    if (!job || job.status !== "open" || this.state.misc.timer) return false;
    this.state.misc.timer = { jobId, stage, startedAt: this.stamp() };
    this.commit(["misc"]);
    return true;
  }

  /** Stop the running timer and add what it measured as a time entry. */
  stopTimer(): TimeEntry | null {
    const t = this.state.misc.timer;
    if (!t) return null;
    const now = this.stamp();
    const seconds = Math.max(
      1,
      Math.round((new Date(now).getTime() - new Date(t.startedAt).getTime()) / 1000),
    );
    this.state.misc.timer = null;
    const job = this.state.jobs[t.jobId];
    let entry: TimeEntry | null = null;
    if (job) {
      entry = {
        id: newId("t"),
        stage: t.stage,
        seconds,
        date: todayText(this.clock()),
        note: "",
        source: "timer",
        at: now,
      };
      job.entries.push(entry);
      this.commit(["misc", `j:${job.id}`]);
    } else {
      this.commit(["misc"]);
    }
    return entry;
  }

  addTime(jobId: string, stage: string, seconds: number, date: string, note: string): boolean {
    const job = this.state.jobs[jobId];
    if (!job || seconds <= 0) return false;
    job.entries.push({
      id: newId("t"),
      stage,
      seconds,
      date,
      note: note.trim().slice(0, 300),
      source: "hand",
      at: this.stamp(),
    });
    this.commit([`j:${jobId}`]);
    return true;
  }

  removeEntry(jobId: string, id: string) {
    const job = this.state.jobs[jobId];
    if (!job) return;
    job.entries = job.entries.filter((e) => e.id !== id);
    this.commit([`j:${jobId}`]);
  }

  addExpense(
    jobId: string,
    what: string,
    cents: number,
    type: "materials" | "other",
    date: string,
  ) {
    const job = this.state.jobs[jobId];
    if (!job) return;
    job.expenses.push({
      id: newId("x"),
      what: what.trim().slice(0, 150) || "Expense",
      cents,
      type,
      date,
      at: this.stamp(),
    });
    this.commit([`j:${jobId}`]);
  }

  removeExpense(jobId: string, id: string) {
    const job = this.state.jobs[jobId];
    if (!job) return;
    job.expenses = job.expenses.filter((e) => e.id !== id);
    this.commit([`j:${jobId}`]);
  }

  addDeposit(jobId: string, cents: number, date: string) {
    const job = this.state.jobs[jobId];
    if (!job) return;
    job.deposits.push({ id: newId("d"), cents, date, at: this.stamp() });
    this.commit([`j:${jobId}`]);
  }

  removeDeposit(jobId: string, id: string) {
    const job = this.state.jobs[jobId];
    if (!job) return;
    job.deposits = job.deposits.filter((e) => e.id !== id);
    this.commit([`j:${jobId}`]);
  }

  /** Finish a job. Returns false when the numbers do not work. */
  finishJob(
    jobId: string,
    priceCents: number,
    feePercent: number,
    overReason: OverReason | null = null,
  ): boolean {
    const job = this.state.jobs[jobId];
    const rate = this.rate();
    if (!job || job.status === "closed" || !rate) return false;
    const view = computeJobCloseout(job, priceCents, feePercent, {
      overheadPerHourCents: rate.overheadPerHourCents,
      payPerHourCents: rate.payPerHourCents,
    });
    if (!view.check) return false;
    if (this.state.misc.timer?.jobId === jobId) this.stopTimer();
    job.status = "closed";
    job.closeout = {
      priceCents,
      feePercent,
      closedAt: this.stamp(),
      ...(overReason ? { overReason } : {}),
      rate: {
        overheadPerHourCents: rate.overheadPerHourCents,
        payPerHourCents: rate.payPerHourCents,
      },
    };
    this.commit([`j:${jobId}`]);
    return true;
  }

  // ---- suggestions -----------------------------------------------------------

  acceptSuggestion(kind: string, stage: string, multiplier: number) {
    const m = this.state.misc;
    (m.accepted[kind] ??= {})[stage] = multiplier;
    if (m.dismissed[kind]) delete m.dismissed[kind][stage];
    this.commit(["misc"]);
  }

  dismissSuggestion(kind: string, stage: string, jobCount: number) {
    const m = this.state.misc;
    (m.dismissed[kind] ??= {})[stage] = jobCount;
    if (m.accepted[kind]) delete m.accepted[kind][stage];
    this.commit(["misc"]);
  }

  forgetAccepted(kind: string, stage: string) {
    const m = this.state.misc;
    if (m.accepted[kind]) delete m.accepted[kind][stage];
    this.commit(["misc"]);
  }

  // ---- whole data -------------------------------------------------------------

  /** Replace everything (restore, the made-up shop, delete everything). */
  replaceAll(next: AppState) {
    const now = this.stamp();
    const clone = deepClone(next);
    const deleted = { ...this.state.deleted };
    for (const id of Object.keys(this.state.quotes)) {
      if (!clone.quotes[id]) {
        deleted[`q:${id}`] = now;
        this.pending[`q:${id}`] = "delete";
      }
    }
    for (const id of Object.keys(this.state.jobs)) {
      if (!clone.jobs[id]) {
        deleted[`j:${id}`] = now;
        this.pending[`j:${id}`] = "delete";
      }
    }
    for (const key of Object.keys(deleted)) {
      const id = key.slice(2);
      if ((key.startsWith("q:") && clone.quotes[id]) || (key.startsWith("j:") && clone.jobs[id])) {
        delete deleted[key];
      }
    }
    clone.deleted = deleted;
    clone.shop.updatedAt = now;
    clone.misc.updatedAt = now;
    if (clone.misc.timer && !clone.jobs[clone.misc.timer.jobId]) clone.misc.timer = null;
    for (const q of Object.values(clone.quotes)) q.updatedAt = now;
    for (const j of Object.values(clone.jobs)) j.updatedAt = now;
    this.state = clone;
    this.pending["shop"] = "set";
    this.pending["misc"] = "set";
    for (const id of Object.keys(clone.quotes)) this.pending[`q:${id}`] = "set";
    for (const id of Object.keys(clone.jobs)) this.pending[`j:${id}`] = "set";
    this.persist();
    this.emit({ source: "reset", keys: [] });
  }

  clearAll() {
    this.replaceAll(emptyState(this.stamp()));
  }

  async loadSample() {
    const sample = await buildSample(() => this.stamp());
    this.replaceAll(sample);
  }

  /** The numbers a quote needs, or null when the shop rate is not set yet. */
  rateCents(): number | null {
    return this.rate()?.rateCents ?? null;
  }

  /** Shop settings as plain text, for the first-open check. */
  get shop(): Shop {
    return this.state.shop;
  }
  get misc(): Misc {
    return this.state.misc;
  }
}
