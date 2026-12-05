import { z } from "zod";
import { api, ApiError, created, Reply } from "@/server/api";
import { idOr404 } from "@/server/ids";
import { MAX_ENTRY_MINUTES } from "@/lib/jobs";
import { addTimeEntry } from "@/server/jobs/time";

export const dynamic = "force-dynamic";

const Time = z.iso.datetime({ offset: true, error: "That time is not in the right form." });

const TimeEntryBody = z
  .object({
    clientId: z.uuid({ error: "This entry has no id." }),
    stage: z
      .string({ error: "Pick a stage." })
      .min(1, { error: "Pick a stage." })
      .max(40, { error: "That stage name is too long." }),
    minutes: z
      .number({ error: "Minutes must be a whole number from 1 to 10080." })
      .int({ error: "Minutes must be a whole number from 1 to 10080." })
      .min(1, { error: "Minutes must be a whole number from 1 to 10080." })
      .max(MAX_ENTRY_MINUTES, { error: "Minutes must be a whole number from 1 to 10080." }),
    startedAt: Time.optional(),
    endedAt: Time.optional(),
    note: z.string().trim().max(1000, { error: "Keep the note under 1000 letters." }).optional(),
  })
  .superRefine((b, ctx) => {
    if ((b.startedAt === undefined) !== (b.endedAt === undefined)) {
      ctx.addIssue({
        code: "custom",
        message: "A timed entry needs both a start and an end.",
        path: ["endedAt"],
      });
    } else if (b.startedAt && b.endedAt && Date.parse(b.endedAt) < Date.parse(b.startedAt)) {
      ctx.addIssue({
        code: "custom",
        message: "The end cannot be before the start.",
        path: ["endedAt"],
      });
    }
  });

/**
 * POST /api/v1/jobs/[id]/time-entries   (Idempotency-Key required, equal to clientId)
 *   { clientId, stage, minutes, startedAt?, endedAt?, note? }
 *   -> 201 { entry } the first time, 200 { entry } for a clientId already stored
 *
 * The contract the phone's outbox sends (apps/web/src/lib/offline/README.md).
 * A timer entry has startedAt and endedAt, a typed one has neither. The first
 * entry moves an `open` job to `in_progress`. A clientId that is already
 * stored answers success with the first row, even under a new key, and even
 * if the job has been closed since, so the phone's resend counts as sent.
 *
 * 400: a key that is not the clientId, a stage that is not one of the job's
 * stages, minutes out of range. 409: the job is closed or cancelled. Another
 * shop's job is a plain 404. Messages are plain words because the maker reads
 * them on the phone.
 */
export const POST = api.post({
  auth: "shop",
  params: z.object({ id: z.string().max(64) }),
  body: TimeEntryBody,
  idempotency: "required",
  handler: async ({ req, params, body, shop, run }) => {
    const jobId = idOr404(params.id, "job");
    if (req.headers.get("idempotency-key") !== body.clientId) {
      throw new ApiError(
        400,
        "invalid",
        "This entry's key does not match its id, so it was not saved.",
      );
    }
    const done = await run((tx) => addTimeEntry(tx, shop.id, jobId, body));
    return done.created ? created({ entry: done.entry }) : new Reply(200, { entry: done.entry });
  },
});
