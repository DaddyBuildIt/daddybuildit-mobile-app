import { api, created } from "@/server/api";
import { recordEvent } from "@/server/events";
import {
  JOB_TYPE_COLUMNS,
  ListKindsQuery,
  listJobTypes,
  NewKindBody,
  toJobType,
  type JobTypeRow,
} from "@/server/job-types";

export const dynamic = "force-dynamic";

/**
 * GET /api/v1/job-types[?archived=1]
 *
 * { jobTypes: [{ id, name, stages: string[], stageMultipliers, archived, archivedAt,
 *                createdAt, updatedAt }] }, live ones first by name. Archived ones
 * are left out unless archived=1.
 */
export const GET = api.get({
  auth: "shop",
  query: ListKindsQuery,
  handler: async ({ query, shop, run }) => ({
    jobTypes: await run((tx) => listJobTypes(tx, shop.id, query.archived === "1")),
  }),
});

/** POST /api/v1/job-types { name, stages } -> 201 { jobType } */
export const POST = api.post({
  auth: "shop",
  body: NewKindBody,
  idempotency: "optional",
  handler: async ({ body, shop, run }) => {
    const jobType = await run(async (tx) => {
      const r = await tx.query<JobTypeRow>(
        `insert into app.job_types (org_id, name, stages) values ($1, $2, $3::jsonb)
         returning ${JOB_TYPE_COLUMNS}`,
        [shop.id, body.name, JSON.stringify(body.stages)],
      );
      await recordEvent(tx, shop.id, "job_type_created", { stage_count: body.stages.length });
      return toJobType(r.rows[0]!);
    });
    return created({ jobType });
  },
});
