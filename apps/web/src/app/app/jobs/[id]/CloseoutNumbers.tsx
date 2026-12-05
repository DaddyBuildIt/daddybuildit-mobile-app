import { formatCents } from "@benchbook/engine";
import { Rows, Working } from "@/ui";
import { gapTone, moneyGapText, perHourText, timeGapText, type JobNumbers } from "@/lib/closeout";
import { formatMinutes } from "@/lib/quotes";

/**
 * Quoted against actual, in plain words: used by the close-out review and the
 * frozen close-out, so what the maker confirms is what is kept. Every number
 * is the engine's (live from `computeCloseout` and `computeJobCheck`, or the
 * same stored in the close-out's snapshot). Nothing here is worked out again.
 */
export function CloseoutNumbers({ numbers, label }: { numbers: JobNumbers; label: string }) {
  const { closeout: c, check } = numbers;
  const hasTime = c.totalActualMinutes > 0;
  return (
    <div className="stack">
      <h3>Time by stage</h3>
      <ul className="bb-items" aria-label={`${label}: time by stage`}>
        {c.stages.map((s) => (
          <li key={s.stage}>
            <div className="bb-item__head">
              <strong className="bb-break">{s.stage}</strong>
              <span className={`bb-standing--${gapTone(s.differenceMinutes)}`}>
                {s.quotedMinutes === 0 ? "Not in the quote" : timeGapText(s.differenceMinutes)}
              </span>
            </div>
            <span className="bb-item__detail">
              Quoted {formatMinutes(s.quotedMinutes)}. Actual {formatMinutes(s.actualMinutes)}.
            </span>
          </li>
        ))}
        <li>
          <div className="bb-item__head">
            <strong>All stages</strong>
            <span className={`bb-standing--${gapTone(c.differenceMinutes)}`}>
              {timeGapText(c.differenceMinutes)}
            </span>
          </div>
          <span className="bb-item__detail">
            Quoted {formatMinutes(c.totalQuotedMinutes)}. Actual{" "}
            {formatMinutes(c.totalActualMinutes)}.
          </span>
        </li>
      </ul>

      <h3>Materials and extras</h3>
      <ul className="bb-items" aria-label={`${label}: materials and extras`}>
        <li>
          <div className="bb-item__head">
            <strong>Materials</strong>
            <span className={`bb-standing--${gapTone(c.materialsGapCents)}`}>
              {moneyGapText(c.materialsGapCents)}
            </span>
          </div>
          <span className="bb-item__detail">
            Quoted {formatCents(numbers.quotedMaterialsCents)}. Spent{" "}
            {formatCents(numbers.actualMaterialsCents)}.
          </span>
        </li>
        <li>
          <div className="bb-item__head">
            <strong>Extras</strong>
            <span className={`bb-standing--${gapTone(c.extrasGapCents)}`}>
              {moneyGapText(c.extrasGapCents)}
            </span>
          </div>
          <span className="bb-item__detail">
            Quoted {formatCents(numbers.quotedExtrasCents)}. Spent{" "}
            {formatCents(numbers.actualExtrasCents)}.
          </span>
        </li>
      </ul>

      <h3>What it paid</h3>
      <Rows
        rows={[
          { label: "Price", value: formatCents(numbers.priceCents) },
          { label: "Real cost, materials and extras", value: formatCents(numbers.actualCostCents) },
          ...(check
            ? [
                ...(check.overheadCents > 0
                  ? [
                      {
                        label: "Your overhead for these hours",
                        value: formatCents(check.overheadCents),
                      },
                    ]
                  : []),
                {
                  label:
                    check.overheadCents > 0
                      ? "Profit after costs and overhead"
                      : "Profit after costs",
                  value: formatCents(check.leftOverCents),
                },
              ]
            : []),
          { label: "What each hour paid", value: perHourText(c.profitPerHourCents) },
          ...(check && check.overheadCents > 0
            ? [
                {
                  label: "Each hour, after overhead",
                  value: perHourText(check.leftOverPerHourCents),
                },
              ]
            : []),
          ...(check && check.wantedPayPerHourCents !== null
            ? [{ label: "Pay you wanted", value: perHourText(check.wantedPayPerHourCents) }]
            : []),
        ]}
      />
      {!hasTime ? (
        <p className="bb-help">
          No time was logged, so there is no hourly number. The price and the costs are above.
        </p>
      ) : c.profitPerHourCents !== null && c.profitPerHourCents < 0 ? (
        <p className="bb-help">This job lost money: the hours cost more than the price left.</p>
      ) : null}
      <Working
        title="How this was worked out"
        steps={[...c.working, ...(check ? check.working : [])]}
      />
    </div>
  );
}
