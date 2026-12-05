"use client";

import { formatCents } from "@benchbook/engine";
import Link from "next/link";
import { useEffect, useState } from "react";
import { apiGet } from "@/lib/api-client";
import { countText, percentGapText, type KindNumbersView } from "@/lib/numbers";
import { formatMinutes } from "@/lib/quotes";
import { Card } from "@/ui";

/** The sentence about what an hour paid against the shop rate. Both numbers come from the server. */
function hourSentence(v: KindNumbersView): string {
  if (v.hourPaidCents === null) {
    return "No time was logged on them, so there is no hour figure yet.";
  }
  const paid = `An hour really paid ${formatCents(v.hourPaidCents)} across them`;
  if (v.shopRateCents === null || v.versusShopRate === null) return `${paid}.`;
  const rate = `your shop rate of ${formatCents(v.shopRateCents)}`;
  if (v.versusShopRate === "above") return `${paid}, above ${rate}.`;
  if (v.versusShopRate === "below") return `${paid}, below ${rate}.`;
  return `${paid}, right on ${rate}.`;
}

/**
 * "Jobs like this": what the shop's closed jobs of the chosen kind of work
 * say, as a calm note in the builder. It only informs. It changes no number in
 * the quote, and shows nothing at all until a job of this kind is closed (or
 * when the figures cannot be read, for example with no signal).
 */
export function JobsLikeThis({ kindId }: { kindId: string }) {
  const [shown, setShown] = useState<{ kindId: string; view: KindNumbersView } | null>(null);

  useEffect(() => {
    let current = true;
    if (!kindId) return;
    void apiGet<KindNumbersView>(`/api/v1/numbers/kind/${kindId}`).then((res) => {
      if (current && res.ok) setShown({ kindId, view: res.data });
    });
    return () => {
      current = false;
    };
  }, [kindId]);

  // An answer for another kind, or for none, is never shown.
  const hidden = !kindId || !shown || shown.kindId !== kindId || shown.view.jobs === 0;
  // The status is always on the page, so it can say the card appeared without taking focus.
  if (hidden) return <div role="status" className="bb-sr-only" />;
  const v = shown.view;
  const worst = v.worstStage;
  return (
    <>
      <div role="status" className="bb-sr-only">
        Jobs like this: you have closed {countText(v.jobs, "job", "jobs")} of this kind. See the
        note below.
      </div>
      <Card title="Jobs like this">
        <div className="stack">
          <p>
            You have closed {countText(v.jobs, "job", "jobs")} of this kind ({v.kind.name}).{" "}
            {hourSentence(v)}
          </p>
          {worst ? (
            <p>
              {worst.stage} ran over the most: {formatMinutes(worst.differenceMinutes)} over
              {worst.percentOver === null ? "" : `, ${percentGapText(worst.percentOver)}`}.
            </p>
          ) : (
            <p>No stage ran over its quoted time.</p>
          )}
          <p className="bb-help">
            This is only for your information. It does not change anything in this quote.
          </p>
          <p>
            <Link href="/app/more/lessons">What your jobs taught you</Link>
          </p>
          <p>
            <Link href="/app/more/numbers">Your numbers</Link>
          </p>
        </div>
      </Card>
    </>
  );
}
