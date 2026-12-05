import "server-only";
import type { Db } from "@benchbook/db";
import { z } from "zod";
import {
  NAME_MAX,
  nameProblem,
  STAGES_MAX,
  stageProblems,
  tooManyStages,
  type JobTypeView,
} from "@/lib/kinds";

export const KindName = z
  .string({ error: "Give this kind of job a name." })
  .trim()
  .superRefine((name, ctx) => {
    const problem = nameProblem(name);
    if (problem) ctx.addIssue({ code: "custom", message: problem });
  });

/**
 * Stage keys, in order: the plain words the maker types (1 to 40 characters,
 * trimmed, no repeats ignoring case, no whole numbers, at most 30).
 */
export const KindStages = z
  .array(z.string({ error: "Each stage needs a name." }).trim(), {
    error: "Send the stages as a list.",
  })
  .max(STAGES_MAX, { error: tooManyStages(STAGES_MAX + 1)! })
  .superRefine((stages, ctx) => {
    stageProblems(stages).forEach((problem, i) => {
      if (problem) ctx.addIssue({ code: "custom", message: problem, path: [i] });
    });
  });

export const NewKindBody = z.object({ name: KindName, stages: KindStages });

export const KindPatchBody = z
  .object({
    name: KindName.optional(),
    stages: KindStages.optional(),
    archived: z.boolean({ error: "Archived must be true or false." }).optional(),
  })
  .refine((b) => b.name !== undefined || b.stages !== undefined || b.archived !== undefined, {
    error: "Send something to change: the name, the stages, or archived.",
  });

export const ListKindsQuery = z.object({
  archived: z.enum(["0", "1"], { error: "Use archived=1 to include archived kinds." }).optional(),
});

export interface JobTypeRow {
  id: string;
  name: string;
  stages: string[];
  stage_multipliers: Record<string, number>;
  archived_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

export const JOB_TYPE_COLUMNS =
  "id, name, stages, stage_multipliers, archived_at, created_at, updated_at";

export function toJobType(row: JobTypeRow): JobTypeView {
  return {
    id: row.id,
    name: row.name,
    stages: row.stages,
    stageMultipliers: row.stage_multipliers,
    archived: row.archived_at !== null,
    archivedAt: row.archived_at ? row.archived_at.toISOString() : null,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

/** The shop's kinds of job: live ones first by name, then archived ones when asked for. */
export async function listJobTypes(
  tx: Db,
  shopId: string,
  includeArchived: boolean,
): Promise<JobTypeView[]> {
  const r = await tx.query<JobTypeRow>(
    `select ${JOB_TYPE_COLUMNS} from app.job_types
      where org_id = $1 and ($2::boolean or archived_at is null)
      order by (archived_at is not null), lower(name), created_at, id`,
    [shopId, includeArchived],
  );
  return r.rows.map(toJobType);
}

export { NAME_MAX };
