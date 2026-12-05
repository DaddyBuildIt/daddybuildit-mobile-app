import { z } from "zod";
import { api, created, Reply } from "@/server/api";
import { idOr404 } from "@/server/ids";
import { MAX_ENTRY_MINUTES } from "@/lib/jobs";
import { replaceTimeEntry } from "@/server/jobs/time";

export const dynamic = "force-dynamic";

const WHOLE = "Minutes must be a whole number from 0 to 10080.";

/**
 * POST /api/v1/jobs/[id]/time-entries/[entryId]/replace   (Idempotency-Key required)
 *   { clientId, stage, minutes, note? }
 *   -> 201 { entry } the new entry, 200 { entry } for a clientId already stored
 *
 * A correction. In one transaction: a new entry is added and the old one is
 * marked replaced (`replacedById`). Time entries are never changed or deleted
 * otherwise. `minutes` may be 0 here, which is how a mistaken entry is taken
 * out; everywhere else it is 1 to 10080. The old entry must be on this job
 * (else a plain 404) and not already replaced (409 `already_replaced`). A
 * closed or cancelled job takes no corrections (409).
 */
export const POST = api.post({
  auth: "shop",
  params: z.object({ id: z.string().max(64), entryId: z.string().max(64) }),
  body: z.object({
    clientId: z.uuid({ error: "This entry has no id." }),
    stage: z
      .string({ error: "Pick a stage." })
      .min(1, { error: "Pick a stage." })
      .max(40, { error: "That stage name is too long." }),
    minutes: z
      .number({ error: WHOLE })
      .int({ error: WHOLE })
      .min(0, { error: WHOLE })
      .max(MAX_ENTRY_MINUTES, { error: WHOLE }),
    note: z.string().trim().max(1000, { error: "Keep the note under 1000 letters." }).optional(),
  }),
  idempotency: "required",
  handler: async ({ params, body, shop, run }) => {
    const jobId = idOr404(params.id, "job");
    const entryId = idOr404(params.entryId, "time entry");
    const done = await run((tx) => replaceTimeEntry(tx, shop.id, jobId, entryId, body));
    return done.created ? created({ entry: done.entry }) : new Reply(200, { entry: done.entry });
  },
});
