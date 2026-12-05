import "server-only";
import type { Db } from "@benchbook/db";
import type { ClosedJobFigures } from "@benchbook/engine";
import { readSnapshot } from "@/lib/closeout";

/**
 * The shop's closed jobs, read from their frozen close-out snapshots, so the
 * figures always match what the close-out screen showed. The month a job was
 * closed in is worked out here in the shop's time zone and handed to the engine
 * as a key. Nothing here adds or divides money or time.
 */
export async function readClosedJobs(
  tx: Db,
  shopId: string,
  timeZone: string,
  periodDays: number | null,
): Promise<ClosedJobFigures[]> {
  const r = await tx.query<{ snapshot: unknown; month: string }>(
    `select c.snapshot, to_char(c.closed_at at time zone $2, 'YYYY-MM') as month
       from app.closeouts c
       join app.jobs j on j.org_id = c.org_id and j.id = c.job_id
      where c.org_id = $1 and j.status = 'closed'
        and ($3::int is null or c.closed_at >= now() - make_interval(days => $3::int))
      order by c.closed_at, c.id`,
    [shopId, timeZone, periodDays],
  );
  const out: ClosedJobFigures[] = [];
  for (const row of r.rows) {
    const s = readSnapshot(row.snapshot);
    // A close-out written in some other form cannot be read, so it is left out.
    if (!s) continue;
    const quoted: Record<string, number> = {};
    const actual: Record<string, number> = {};
    for (const stage of s.closeout.stages) {
      quoted[stage.stage] = stage.quotedMinutes;
      actual[stage.stage] = stage.actualMinutes;
    }
    out.push({
      priceCents: s.priceCents,
      quotedMinutesByStage: quoted,
      actualMinutesByStage: actual,
      quotedMaterialsCents: s.quotedMaterialsCents,
      quotedExtrasCents: s.quotedExtrasCents,
      actualMaterialsCents: s.actualMaterialsCents,
      actualExtrasCents: s.actualExtrasCents,
      kindId: s.kind?.id ?? null,
      kindName: s.kind?.name ?? null,
      month: row.month,
    });
  }
  return out;
}
