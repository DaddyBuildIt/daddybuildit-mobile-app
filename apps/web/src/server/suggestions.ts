import "server-only";
import type { Db } from "@benchbook/db";
import { ENGINE_VERSION, suggestMultipliers, type StageMinutes } from "@benchbook/engine";
import { z } from "zod";
import {
  MULTIPLIER_LIMITS,
  readSnapshot,
  type KindLessons,
  type LessonNotes,
  type SuggestionJob,
  type SuggestionStatus,
  type SuggestionView,
} from "@/lib/closeout";
import { ApiError } from "@/server/api";
import { recordEvent } from "@/server/events";
import { notFound } from "@/server/ids";
import { estimateOf } from "@/server/jobs/progress";

/**
 * Suggestions: what closed jobs of one kind of work taught the shop.
 *
 * The engine (`suggestMultipliers`) does all the judging. This file reads the
 * frozen close-outs, stores what the engine offers, and lets the maker decide.
 * It is the ONLY code that writes `job_types.stage_multipliers`. A suggestion
 * never changes a price or a quote by itself: a multiplier is only ever used
 * when the maker presses "Use what your past jobs taught you" on a quote.
 *
 * What a job teaches is judged against the maker's own estimate: the time they
 * put down before any lesson was applied (`rawMinutesByStage` in the close-out,
 * or worked out from the job's frozen version for close-outs made before it was
 * stored). Judged against the quoted time instead, a lesson in use would make
 * later jobs look on time and the app would offer to take the lesson away.
 *
 * The rules for what is offered (the same ones are in README and DECISIONS):
 * 1. After every close-out, the engine runs over the shop's closed jobs of that
 *    kind of work, and only those. A quote with no kind of work gets none.
 * 2. No offer when the number is close to the one already in use for that stage
 *    (no multiplier in use counts as 1): the engine's `worthOffering`, within 5%.
 * 3. No offer for a number the maker already decided on for that stage: a
 *    dismissed, accepted or edited suggestion with the same number. The offer
 *    comes back only when more jobs move the number.
 * 4. An undecided offer with the same number stays as it is (the new job is
 *    added to the jobs behind it). A different number is a new offer, and the
 *    older undecided one is no longer shown: only the newest row of a stage is
 *    ever listed. Older rows are never deleted or marked decided for the maker.
 */

type Stages = {
  stage: string;
  quotedMinutes: number;
  actualMinutes: number;
  ratio: number | null;
}[];

interface ClosedJob {
  id: string;
  title: string;
  stages: Stages;
  /** The maker's own estimate by stage, before any lesson; null when it cannot be read. */
  raw: StageMinutes | null;
}

/**
 * The shop's closed jobs of one kind of work, read from their frozen close-outs. The
 * maker's own estimate comes from the close-out (version 2), or for an older close-out
 * from the version the job closed on, which can no longer change.
 */
async function closedJobsOfKind(tx: Db, shopId: string, kindId: string): Promise<ClosedJob[]> {
  const r = await tx.query<{ id: string; title: string; snapshot: unknown; engine_input: unknown }>(
    `select j.id, q.title, c.snapshot, v.engine_input
       from app.jobs j
       join app.quotes q on q.org_id = j.org_id and q.id = j.quote_id
       join app.closeouts c on c.org_id = j.org_id and c.job_id = j.id
       join app.quote_versions v on v.org_id = j.org_id and v.id = j.quote_version_id
      where j.org_id = $1 and q.job_type_id = $2 and j.status = 'closed'
      order by c.closed_at, j.id`,
    [shopId, kindId],
  );
  const out: ClosedJob[] = [];
  for (const row of r.rows) {
    const snapshot = readSnapshot(row.snapshot);
    // A close-out written in some other form cannot be judged, so it is left out.
    if (!snapshot) continue;
    out.push({
      id: row.id,
      title: row.title,
      stages: snapshot.closeout.stages,
      raw: snapshot.rawMinutesByStage ?? estimateOf(row.engine_input),
    });
  }
  return out;
}

function minutesBy(stages: Stages, which: "quotedMinutes" | "actualMinutes"): StageMinutes {
  const out: StageMinutes = {};
  for (const s of stages) out[s.stage] = s[which];
  return out;
}

/** The engine's judgement over closed jobs, against the multipliers in use for the kind. */
function judge(jobs: ClosedJob[], inUse: Record<string, number> = {}) {
  return suggestMultipliers(
    jobs.map((j) => ({
      id: j.id,
      quotedMinutesByStage: minutesBy(j.stages, "quotedMinutes"),
      actualMinutesByStage: minutesBy(j.stages, "actualMinutes"),
      ...(j.raw ? { rawMinutesByStage: j.raw } : {}),
    })),
    { inUse: usableMultipliers(inUse) },
  );
}

/** The kind's multipliers as the engine takes them: numbers above 0, 3 places at most. */
function usableMultipliers(map: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [stage, value] of Object.entries(map)) {
    if (
      typeof value === "number" &&
      value > 0 &&
      value <= 1000 &&
      /^\d+(\.\d{1,3})?$/.test(String(value))
    ) {
      out[stage] = value;
    }
  }
  return out;
}

/** Each job's actual over its own estimate, by stage, as the engine worked it out. */
function ratiosByStage(result: ReturnType<typeof judge>): Map<string, Map<string, number>> {
  const out = new Map<string, Map<string, number>>();
  for (const s of result.suggestions) {
    out.set(s.stage, new Map(s.jobIds.map((id, i) => [id, s.ratios[i]!])));
  }
  return out;
}

interface SuggestionRow {
  id: string;
  job_type_id: string;
  kind_name: string;
  stage: string;
  multiplier: number;
  status: SuggestionStatus;
  accepted_multiplier: number | null;
  created_at: Date;
  decided_at: Date | null;
}

const COLUMNS = `s.id, s.job_type_id, t.name as kind_name, s.stage, s.multiplier::float8 as multiplier,
  s.status, s.accepted_multiplier::float8 as accepted_multiplier, s.created_at, s.decided_at`;

/** True for the newest row of a kind's stage: the only one ever listed or decided. */
const IS_NEWEST = `not exists (
  select 1 from app.suggestions n
   where n.org_id = s.org_id and n.job_type_id = s.job_type_id and n.stage = s.stage
     and (n.created_at, n.id) > (s.created_at, s.id))`;

// ---------------------------------------------------------------------------
// Offering
// ---------------------------------------------------------------------------

/** What an offering run did, in counts (for the event and the tests). */
export interface OfferOutcome {
  offered: number;
  kept: number;
}

/**
 * Runs the engine over the kind's closed jobs and stores what it offers.
 * Call it inside the close-out's transaction, after the job is closed.
 */
export async function offerSuggestions(
  tx: Db,
  shopId: string,
  kindId: string,
): Promise<OfferOutcome> {
  // One run at a time per kind of work, so two close-outs never both add the same offer.
  const locked = await tx.query<{ stage_multipliers: Record<string, number> }>(
    "select stage_multipliers from app.job_types where id = $1 and org_id = $2 for update",
    [kindId, shopId],
  );
  if (!locked.rows[0]) return { offered: 0, kept: 0 };
  const inUse = locked.rows[0].stage_multipliers;

  const jobs = await closedJobsOfKind(tx, shopId, kindId);
  const result = judge(jobs, inUse);
  const existing = await tx.query<{
    id: string;
    stage: string;
    multiplier: number;
    status: SuggestionStatus;
  }>(
    `select id, stage, multiplier::float8 as multiplier, status
       from app.suggestions where org_id = $1 and job_type_id = $2
      order by created_at, id`,
    [shopId, kindId],
  );

  let offered = 0;
  let kept = 0;
  for (const s of result.suggestions) {
    if (!s.worthOffering) continue; // rule 2
    const rows = existing.rows.filter((r) => r.stage === s.stage);
    if (rows.some((r) => r.status !== "offered" && r.multiplier === s.multiplier)) continue; // rule 3
    const newest = rows[rows.length - 1];
    let suggestionId: string;
    if (newest && newest.status === "offered" && newest.multiplier === s.multiplier) {
      suggestionId = newest.id; // rule 4: the same offer stays
      kept++;
    } else {
      const made = await tx.query<{ id: string }>(
        `insert into app.suggestions
           (org_id, job_type_id, stage, multiplier, engine_version, created_at)
         values ($1, $2, $3, $4, $5, clock_timestamp()) returning id`,
        [shopId, kindId, s.stage, s.multiplier, ENGINE_VERSION],
      );
      suggestionId = made.rows[0]!.id;
      offered++;
    }
    for (const jobId of s.jobIds) {
      await tx.query(
        `insert into app.suggestion_jobs (org_id, suggestion_id, job_id)
         values ($1, $2, $3) on conflict (org_id, suggestion_id, job_id) do nothing`,
        [shopId, suggestionId, jobId],
      );
    }
  }
  return { offered, kept };
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

async function viewsOf(
  tx: Db,
  shopId: string,
  rows: SuggestionRow[],
  inUseByKind: Map<string, Record<string, number>>,
): Promise<SuggestionView[]> {
  if (rows.length === 0) return [];
  // Each job's ratio as the engine judges it now: actual over the maker's own estimate.
  const ratios = new Map<string, Map<string, Map<string, number>>>();
  for (const kindId of new Set(rows.map((r) => r.job_type_id))) {
    const jobs = await closedJobsOfKind(tx, shopId, kindId);
    ratios.set(kindId, ratiosByStage(judge(jobs, inUseByKind.get(kindId) ?? {})));
  }
  const links = await tx.query<{
    suggestion_id: string;
    job_id: string;
    title: string;
  }>(
    `select sj.suggestion_id, sj.job_id, q.title
       from app.suggestion_jobs sj
       join app.jobs j on j.org_id = sj.org_id and j.id = sj.job_id
       join app.quotes q on q.org_id = j.org_id and q.id = j.quote_id
       left join app.closeouts c on c.org_id = j.org_id and c.job_id = j.id
      where sj.org_id = $1 and sj.suggestion_id = any($2::uuid[])
      order by c.closed_at, j.id`,
    [shopId, rows.map((r) => r.id)],
  );
  return rows.map((row) => {
    const jobs: SuggestionJob[] = links.rows
      .filter((l) => l.suggestion_id === row.id)
      .map((l) => ({
        id: l.job_id,
        title: l.title,
        ratio: ratios.get(row.job_type_id)?.get(row.stage)?.get(l.job_id) ?? null,
      }));
    const inUse = inUseByKind.get(row.job_type_id)?.[row.stage];
    return {
      id: row.id,
      kindId: row.job_type_id,
      kindName: row.kind_name,
      stage: row.stage,
      multiplier: row.multiplier,
      status: row.status,
      acceptedMultiplier: row.accepted_multiplier,
      createdAt: row.created_at.toISOString(),
      decidedAt: row.decided_at ? row.decided_at.toISOString() : null,
      inUse: typeof inUse === "number" ? inUse : null,
      jobs,
    };
  });
}

/** Undecided suggestions (newest row of each kind and stage only), newest first. */
export async function listOffers(
  tx: Db,
  shopId: string,
  kindId?: string,
): Promise<SuggestionView[]> {
  const r = await tx.query<SuggestionRow>(
    `select ${COLUMNS}
       from app.suggestions s
       join app.job_types t on t.org_id = s.org_id and t.id = s.job_type_id
      where s.org_id = $1 and s.status = 'offered' and ($2::uuid is null or s.job_type_id = $2)
        and ${IS_NEWEST}
      order by s.created_at desc, s.id`,
    [shopId, kindId ?? null],
  );
  const kinds = await tx.query<{ id: string; stage_multipliers: Record<string, number> }>(
    "select id, stage_multipliers from app.job_types where org_id = $1",
    [shopId],
  );
  const map = new Map(kinds.rows.map((k) => [k.id, k.stage_multipliers]));
  return viewsOf(tx, shopId, r.rows, map);
}

/** What the engine left out or could not judge for a kind of work, with job titles. */
export async function lessonNotes(tx: Db, shopId: string, kindId: string): Promise<LessonNotes> {
  const jobs = await closedJobsOfKind(tx, shopId, kindId);
  const result = judge(jobs);
  const title = new Map(jobs.map((j) => [j.id, j.title]));
  const skipped = [
    ...result.suggestions.map((s) => ({ stage: s.stage, ids: s.skippedJobIds })),
    ...result.tooFewJobs.map((s) => ({ stage: s.stage, ids: s.skippedJobIds })),
  ]
    .filter((s) => s.ids.length > 0)
    .map((s) => ({
      stage: s.stage,
      jobs: s.ids.map((id) => ({ id, title: title.get(id) ?? "A closed job" })),
    }));
  return {
    jobCount: jobs.length,
    minJobs: result.minJobs,
    tooFew: result.tooFewJobs.map((s) => ({ stage: s.stage, jobCount: s.jobCount })),
    skipped,
  };
}

function multiplierList(map: Record<string, number>) {
  return Object.entries(map)
    .filter(([, v]) => typeof v === "number")
    .map(([stage, multiplier]) => ({ stage, multiplier }));
}

/** The lessons for one kind of work, for the closed job's screen. */
export async function kindLessons(
  tx: Db,
  shopId: string,
  kindId: string | null,
): Promise<KindLessons> {
  if (kindId === null) return { kind: null, offers: [], notes: null, multipliers: [] };
  const k = await tx.query<{ id: string; name: string; stage_multipliers: Record<string, number> }>(
    "select id, name, stage_multipliers from app.job_types where id = $1 and org_id = $2",
    [kindId, shopId],
  );
  const kind = k.rows[0];
  if (!kind) return { kind: null, offers: [], notes: null, multipliers: [] };
  return {
    kind: { id: kind.id, name: kind.name },
    offers: await listOffers(tx, shopId, kindId),
    notes: await lessonNotes(tx, shopId, kindId),
    multipliers: multiplierList(kind.stage_multipliers),
  };
}

/** Everything for the More screen: each kind of work with an offer, a multiplier or closed jobs to learn from. */
export async function allLessons(tx: Db, shopId: string): Promise<KindLessons[]> {
  const kinds = await tx.query<{ id: string; stage_multipliers: Record<string, number> }>(
    `select t.id, t.stage_multipliers from app.job_types t
      where t.org_id = $1
        and (t.stage_multipliers <> '{}'::jsonb
             or exists (select 1 from app.suggestions s
                         where s.org_id = t.org_id and s.job_type_id = t.id and s.status = 'offered')
             or exists (select 1 from app.quotes q join app.jobs j
                          on j.org_id = q.org_id and j.quote_id = q.id and j.status = 'closed'
                         where q.org_id = t.org_id and q.job_type_id = t.id))
      order by lower(t.name), t.created_at, t.id`,
    [shopId],
  );
  const out: KindLessons[] = [];
  for (const k of kinds.rows) out.push(await kindLessons(tx, shopId, k.id));
  return out;
}

// ---------------------------------------------------------------------------
// Deciding
// ---------------------------------------------------------------------------

export const DecideBody = z.discriminatedUnion(
  "action",
  [
    z.object({ action: z.literal("accept") }),
    z.object({
      action: z.literal("edit"),
      multiplier: z
        .number({ error: "Type the number to use, like 1.2." })
        .min(MULTIPLIER_LIMITS.min, {
          error: `Use a number from ${MULTIPLIER_LIMITS.min} to ${MULTIPLIER_LIMITS.max}.`,
        })
        .max(MULTIPLIER_LIMITS.max, {
          error: `Use a number from ${MULTIPLIER_LIMITS.min} to ${MULTIPLIER_LIMITS.max}.`,
        })
        .refine((n) => /^\d+(\.\d{1,3})?$/.test(String(n)), {
          error: "Use at most 3 decimal places.",
        }),
    }),
    z.object({ action: z.literal("dismiss") }),
  ],
  { error: "Choose accept, edit or dismiss." },
);
export type Decision = z.output<typeof DecideBody>;

async function oneView(tx: Db, shopId: string, id: string): Promise<SuggestionView> {
  const r = await tx.query<SuggestionRow>(
    `select ${COLUMNS}
       from app.suggestions s join app.job_types t on t.org_id = s.org_id and t.id = s.job_type_id
      where s.id = $1 and s.org_id = $2`,
    [id, shopId],
  );
  const kinds = await tx.query<{ id: string; stage_multipliers: Record<string, number> }>(
    "select id, stage_multipliers from app.job_types where org_id = $1",
    [shopId],
  );
  const map = new Map(kinds.rows.map((k) => [k.id, k.stage_multipliers]));
  return (await viewsOf(tx, shopId, r.rows, map))[0]!;
}

const suggestionNotFound = () => notFound("suggestion");

/**
 * Accept (use the number offered), edit (use the maker's number) or dismiss.
 * Accept and edit write the stage's multiplier on the kind of work. Deciding
 * the same way twice answers with the first decision; deciding another way
 * after one was made is a plain 409.
 */
export async function decideSuggestion(
  tx: Db,
  shopId: string,
  id: string,
  decision: Decision,
): Promise<{ suggestion: SuggestionView; changed: boolean }> {
  const found = await tx.query<{ job_type_id: string }>(
    "select job_type_id from app.suggestions where id = $1 and org_id = $2",
    [id, shopId],
  );
  if (!found.rows[0]) throw suggestionNotFound();
  // The kind of work first, then the suggestion: the same order the close-out takes them.
  const kind = await tx.query<{ stage_multipliers: Record<string, number> }>(
    "select stage_multipliers from app.job_types where id = $1 and org_id = $2 for update",
    [found.rows[0].job_type_id, shopId],
  );
  const s = await tx.query<{
    stage: string;
    multiplier: number;
    status: SuggestionStatus;
    accepted_multiplier: number | null;
    newest: boolean;
  }>(
    `select s.stage, s.multiplier::float8 as multiplier, s.status,
            s.accepted_multiplier::float8 as accepted_multiplier, ${IS_NEWEST} as newest
       from app.suggestions s where s.id = $1 and s.org_id = $2 for update`,
    [id, shopId],
  );
  const row = s.rows[0];
  if (!row || !kind.rows[0]) throw suggestionNotFound();

  const wanted = decision.action === "edit" ? decision.multiplier : row.multiplier;
  if (row.status !== "offered") {
    const same =
      decision.action === "dismiss"
        ? row.status === "dismissed"
        : (row.status === "accepted" || row.status === "edited") &&
          row.accepted_multiplier === wanted;
    if (same) return { suggestion: await oneView(tx, shopId, id), changed: false };
    throw new ApiError(
      409,
      "already_decided",
      "You already decided on this suggestion. Open the list again to see where it stands.",
    );
  }
  if (!row.newest) {
    throw new ApiError(
      409,
      "replaced",
      "A newer suggestion replaced this one. Open the list again to see it.",
    );
  }

  const status: SuggestionStatus =
    decision.action === "dismiss" ? "dismissed" : wanted === row.multiplier ? "accepted" : "edited";
  if (decision.action !== "dismiss") {
    const next = { ...kind.rows[0].stage_multipliers, [row.stage]: wanted };
    await tx.query(
      "update app.job_types set stage_multipliers = $3::jsonb where id = $1 and org_id = $2",
      [found.rows[0].job_type_id, shopId, JSON.stringify(next)],
    );
  }
  await tx.query(
    `update app.suggestions
        set status = $3, accepted_multiplier = $4, decided_at = now()
      where id = $1 and org_id = $2 and status = 'offered'`,
    [id, shopId, status, decision.action === "dismiss" ? null : wanted],
  );
  await recordEvent(tx, shopId, "suggestion_decided", {
    decision: status,
    multiplier: wanted,
    changed_number: status === "edited",
  });
  return { suggestion: await oneView(tx, shopId, id), changed: true };
}

/** Takes one stage's multiplier off a kind of work. A stage with none changes nothing. */
export async function removeMultiplier(
  tx: Db,
  shopId: string,
  kindId: string,
  stage: string,
): Promise<{ removed: boolean; multipliers: { stage: string; multiplier: number }[] }> {
  const kind = await tx.query<{ stage_multipliers: Record<string, number> }>(
    "select stage_multipliers from app.job_types where id = $1 and org_id = $2 for update",
    [kindId, shopId],
  );
  if (!kind.rows[0]) throw notFound("kind of job");
  const current = kind.rows[0].stage_multipliers;
  if (!Object.prototype.hasOwnProperty.call(current, stage)) {
    return { removed: false, multipliers: multiplierList(current) };
  }
  const next = { ...current };
  delete next[stage];
  await tx.query(
    "update app.job_types set stage_multipliers = $3::jsonb where id = $1 and org_id = $2",
    [kindId, shopId, JSON.stringify(next)],
  );
  await recordEvent(tx, shopId, "multiplier_removed");
  return { removed: true, multipliers: multiplierList(next) };
}
