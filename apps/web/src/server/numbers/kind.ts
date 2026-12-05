import "server-only";
import type { Db } from "@benchbook/db";
import { computeClosedJobInsights } from "@benchbook/engine";
import type { KindNumbersView } from "@/lib/numbers";
import { getShopRate } from "@/server/shop-rate";
import { readClosedJobs } from "./closed-jobs";

/**
 * "Jobs like this": what the shop's closed jobs of one kind of work say, over
 * all time, read from the frozen close-out snapshots exactly as the numbers
 * screen reads them. The engine (`computeClosedJobInsights`) does every sum and
 * division, over the jobs of this kind only, so the hour figure here is the
 * numbers screen's own figure for the kind. Null when the kind is not this
 * shop's. Read only; it never feeds a quote's price.
 */
export async function kindNumbers(
  tx: Db,
  shop: { id: string; timeZone: string },
  kindId: string,
): Promise<KindNumbersView | null> {
  const found = await tx.query<{ id: string; name: string }>(
    "select id, name from app.job_types where id = $1 and org_id = $2",
    [kindId, shop.id],
  );
  const kind = found.rows[0];
  if (!kind) return null;
  const rate = await getShopRate(tx, shop.id);
  const shopRateCents = rate?.rateCents ?? null;
  const jobs = (await readClosedJobs(tx, shop.id, shop.timeZone, null)).filter(
    (j) => j.kindId === kind.id,
  );
  const result = computeClosedJobInsights({ jobs, shopRateCents });
  const group = result.byKind[0] ?? null;
  const worst = result.worstStage;
  return {
    kind,
    shopRateCents,
    jobs: result.jobs,
    jobsWithTime: result.jobsWithTime,
    hourPaidCents: result.hourPaidCents,
    versusShopRate: group?.versusShopRate ?? null,
    worstStage: worst
      ? {
          stage: worst.stage,
          differenceMinutes: worst.differenceMinutes,
          percentOver: worst.percentOver,
        }
      : null,
  };
}
