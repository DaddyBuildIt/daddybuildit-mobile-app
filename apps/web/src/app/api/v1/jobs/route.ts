import { z } from "zod";
import { api, created, Reply } from "@/server/api";
import { getJobDetail, listJobs, startJob } from "@/server/jobs/store";
import { notFound } from "@/server/ids";

export const dynamic = "force-dynamic";

/**
 * GET /api/v1/jobs
 *   -> { jobs: { inProgress, readyToWork, done, closed, cancelled } }
 *
 * Every job of the shop in the groups the Jobs tab shows, newest change first.
 * Each is { id, title, customerName, status, priceCents, loggedMinutes, updatedAt }.
 * `readyToWork` are jobs made with no time logged yet. `loggedMinutes` leaves
 * out entries that were replaced by a correction.
 */
export const GET = api.get({
  auth: "shop",
  handler: async ({ shop, run }) => ({ jobs: await run((tx) => listJobs(tx, shop.id)) }),
});

/**
 * POST /api/v1/jobs { quoteId }   (Idempotency-Key required)
 *   -> 201 { job }   the same shape as GET /api/v1/jobs/[id]
 *
 * Starts the job from an approved quote. The job points at the version the
 * customer approved (or, for a quote the maker marked approved, the newest
 * sent version), copies that version's deposit, and starts `open`.
 *
 * 409 `not_approved`: the quote is not approved yet. 409 `job_exists`: a job
 * was already started from this quote, and the body carries `jobId` so the
 * screen can open it. Another shop's quote is a plain 404.
 */
export const POST = api.post({
  auth: "shop",
  body: z.object({
    quoteId: z.uuid({ error: "Pick a quote to start the job from." }),
  }),
  idempotency: "required",
  plan: "start_job",
  handler: async ({ body, shop, run }) => {
    const out = await run(async (tx) => {
      const started = await startJob(tx, shop.id, body.quoteId);
      if (started.kind !== "started") return { started };
      return { started, job: (await getJobDetail(tx, shop.id, started.jobId))! };
    });
    const { started } = out;
    if (started.kind === "not_found") throw notFound("quote");
    if (started.kind === "not_approved") {
      return new Reply(409, {
        error: {
          code: "not_approved",
          message: "This quote is not approved yet. A job starts once your customer says yes.",
        },
      });
    }
    if (started.kind === "job_exists") {
      return new Reply(409, {
        error: { code: "job_exists", message: "A job was already started from this quote." },
        jobId: started.jobId,
      });
    }
    return created({ job: out.job });
  },
});
