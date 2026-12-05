import { z } from "zod";
import { api } from "@/server/api";
import { recordEvent } from "@/server/events";
import { idOr404, notFound } from "@/server/ids";
import { JOB_TYPE_COLUMNS, KindPatchBody, toJobType, type JobTypeRow } from "@/server/job-types";

export const dynamic = "force-dynamic";

/**
 * PATCH /api/v1/job-types/[id] { name?, stages?, archived? } -> { jobType }
 *
 * Rename, replace the stages (the whole list, in order), archive (true) or
 * bring back (false). Never touches stage_multipliers: suggestions own those.
 * Another shop's id is a plain 404.
 */
export const PATCH = api.patch({
  auth: "shop",
  params: z.object({ id: z.string().max(64) }),
  body: KindPatchBody,
  handler: async ({ params, body, shop, run }) => {
    const id = idOr404(params.id, "kind of job");
    const jobType = await run(async (tx) => {
      const found = await tx.query<JobTypeRow>(
        `select ${JOB_TYPE_COLUMNS} from app.job_types where id = $1 and org_id = $2 for update`,
        [id, shop.id],
      );
      const current = found.rows[0];
      if (!current) throw notFound("kind of job");
      const archived = body.archived ?? current.archived_at !== null;
      const r = await tx.query<JobTypeRow>(
        `update app.job_types
            set name = $3, stages = $4::jsonb,
                archived_at = case when $5::boolean then coalesce(archived_at, now()) else null end
          where id = $1 and org_id = $2
          returning ${JOB_TYPE_COLUMNS}`,
        [
          id,
          shop.id,
          body.name ?? current.name,
          JSON.stringify(body.stages ?? current.stages),
          archived,
        ],
      );
      if (body.archived === true && current.archived_at === null) {
        await recordEvent(tx, shop.id, "job_type_archived");
      }
      return toJobType(r.rows[0]!);
    });
    return { jobType };
  },
});
