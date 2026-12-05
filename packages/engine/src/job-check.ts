import { EngineError } from "./errors";
import {
  centsText,
  formatScaled,
  percentText,
  PERCENT_PLACES,
  QUANTITY_PLACES,
  readCents,
  readDecimal,
  readWhole,
  requireObject,
  roundDiv,
  scaledToNumber,
  toSafe,
} from "./numbers";
import { step, type Working } from "./working";

export interface JobCheckInput {
  /** The price charged, whole cents. */
  priceCents: number;
  materialsCents: number;
  otherCostsCents: number;
  /** Card or platform fee: 0 to 100, up to 2 places. */
  cardFeePercent: number;
  /**
   * Hours worked: more than 0, up to 3 places, at most 1,000,000. Give this or `minutes`,
   * not both (null counts as not given).
   */
  hours?: number | null;
  /**
   * Minutes worked, a whole number: more than 0, at most 60,000,000 (1,000,000 hours). Give
   * this or `hours`, not both. Worked exactly as minutes / 60, never rounded into hours.
   */
  minutes?: number | null;
  /**
   * Optional shop rate, for example the result of computeShopRate. Supplies the overhead
   * per hour and the pay wanted per hour when those are not given on their own.
   */
  shopRate?: { overheadPerHourCents: number; payPerHourCents: number } | null;
  /** Overhead per hour, whole cents. Wins over shopRate.overheadPerHourCents. 0 when neither is given. */
  overheadPerHourCents?: number | null;
  /** Pay wanted per hour, whole cents. Wins over shopRate.payPerHourCents. No comparison when neither is given. */
  wantedPayPerHourCents?: number | null;
}

export interface JobCheckResult {
  priceCents: number;
  /** price x fee / 100, half up. */
  feesCents: number;
  materialsCents: number;
  otherCostsCents: number;
  /** Hours worked. With `minutes` given: minutes / 60 rounded half up to 3 places, for showing only. */
  hours: number;
  /** The whole minutes worked when given as minutes; null when given as hours. */
  minutes: number | null;
  overheadPerHourCents: number;
  /** overhead per hour x hours, half up. */
  overheadCents: number;
  /** price - fees - materials - other costs - overhead. */
  leftOverCents: number;
  /** leftOver / hours, half away from zero. The headline: what the job paid an hour. */
  leftOverPerHourCents: number;
  /** (price - fees - materials - other costs) / hours, half away from zero. */
  beforeOverheadPerHourCents: number;
  /** Null when no pay wanted was given. */
  wantedPayPerHourCents: number | null;
  /** leftOverPerHour - wantedPayPerHour. Null with no pay wanted. */
  gapPerHourCents: number | null;
  /** wanted pay per hour x hours, half up. Null with no pay wanted. */
  wantedTotalCents: number | null;
  /**
   * (wanted total + materials + other costs + overhead) / (1 - fee / 100), half up: the price
   * that would have paid the wanted rate. Null with no pay wanted, or with a fee of 100%.
   */
  priceToHitCents: number | null;
  working: Working;
}

/** Whole minutes in words: "28 h 8 min", "28 h" or "45 min". */
function minutesText(minutes: bigint): string {
  const h = minutes / 60n;
  const m = minutes % 60n;
  const parts: string[] = [];
  if (h > 0n) parts.push(`${formatScaled(h, 0)} h`);
  if (m > 0n) parts.push(`${m} min`);
  return parts.join(" ");
}

function optionalCents(value: unknown, field: string): bigint | null {
  return value === undefined || value === null ? null : readCents(value, field);
}

export function computeJobCheck(input: JobCheckInput): JobCheckResult {
  const o = requireObject(input, "input");
  const price = readCents(o.priceCents, "priceCents");
  const mat = readCents(o.materialsCents, "materialsCents");
  const other = readCents(o.otherCostsCents, "otherCostsCents");
  const fee = readDecimal(o.cardFeePercent, "cardFeePercent", PERCENT_PLACES, 100);
  const given = (v: unknown) => v !== undefined && v !== null;
  if (given(o.hours) && given(o.minutes)) {
    throw new EngineError(
      "INVALID_INPUT",
      "Put in the hours or the minutes you worked, not both.",
      "minutes",
    );
  }
  // The time worked as an exact fraction of hours, time.n / time.d: thousandths of an hour
  // from `hours`, or whole minutes over 60 from `minutes`.
  let time: { n: bigint; d: bigint };
  let timeText: string;
  if (given(o.minutes)) {
    const minutes = readWhole(o.minutes, "minutes", 60_000_000);
    if (minutes === 0n) {
      throw new EngineError(
        "ZERO_HOURS",
        "Put in the minutes you worked, more than zero.",
        "minutes",
      );
    }
    time = { n: minutes, d: 60n };
    timeText = minutesText(minutes);
  } else {
    // Left out: MISSING_FIELD for "hours", as before minutes could be given.
    const hours = readDecimal(o.hours, "hours", QUANTITY_PLACES, 1_000_000);
    if (hours === 0n) {
      throw new EngineError("ZERO_HOURS", "Put in the hours you worked, more than zero.", "hours");
    }
    time = { n: hours, d: 1000n };
    timeText = `${formatScaled(hours, 3)} ${hours === 1000n ? "hour" : "hours"}`;
  }
  let rateOvh: bigint | null = null;
  let ratePay: bigint | null = null;
  if (o.shopRate !== undefined && o.shopRate !== null) {
    const r = requireObject(o.shopRate, "shopRate");
    rateOvh = readCents(r.overheadPerHourCents, "shopRate.overheadPerHourCents");
    // A ShopRateResult's pay share is the rate minus the other shares, so with no pay wanted
    // it can come out at -1 cent from rounding (README rounding rule 8). That is no pay.
    ratePay =
      r.payPerHourCents === -1 ? 0n : readCents(r.payPerHourCents, "shopRate.payPerHourCents");
  }
  const ovh = optionalCents(o.overheadPerHourCents, "overheadPerHourCents") ?? rateOvh ?? 0n;
  const wanted = optionalCents(o.wantedPayPerHourCents, "wantedPayPerHourCents") ?? ratePay;

  const hoursText = timeText;
  // fee is hundredths of a percent; the time is time.n / time.d hours.
  const fees = roundDiv(price * fee, 10000n);
  const overhead = roundDiv(ovh * time.n, time.d);
  const net = price - fees - mat - other - overhead;
  const perHour = roundDiv(net * time.d, time.n);
  const before = roundDiv((price - fees - mat - other) * time.d, time.n);

  const working: Working = [
    step("Card or platform fee", `${centsText(price)} x ${percentText(fee)}`, centsText(fees)),
    step("Overhead for the job", `${centsText(ovh)} an hour x ${hoursText}`, centsText(overhead)),
    step(
      "Left over",
      `${centsText(price)} - ${centsText(fees)} fees - ${centsText(mat)} materials - ${centsText(other)} other costs - ${centsText(overhead)} overhead`,
      centsText(net),
    ),
    step("Paid per hour", `${centsText(net)} / ${hoursText}`, `${centsText(perHour)} an hour`),
    step(
      "Before overhead",
      `(${centsText(price)} - ${centsText(fees)} - ${centsText(mat)} - ${centsText(other)}) / ${hoursText}`,
      `${centsText(before)} an hour`,
    ),
  ];

  let gap: bigint | null = null;
  let wantedTotal: bigint | null = null;
  let priceToHit: bigint | null = null;
  if (wanted !== null) {
    gap = perHour - wanted;
    wantedTotal = roundDiv(wanted * time.n, time.d);
    working.push(
      step(
        "Compared with the pay you wanted",
        `${centsText(perHour)} - ${centsText(wanted)} an hour`,
        `${centsText(gap)} an hour`,
      ),
    );
    if (fee < 10000n) {
      priceToHit = roundDiv((wantedTotal + mat + other + overhead) * 10000n, 10000n - fee);
      working.push(
        step(
          "Price that pays your rate",
          `(${centsText(wantedTotal)} wanted pay for ${hoursText} + ${centsText(mat)} + ${centsText(other)} + ${centsText(overhead)} overhead) / (1 - ${formatScaled(fee, 4)} fee)`,
          centsText(priceToHit),
        ),
      );
    } else {
      working.push(
        step(
          "Price that pays your rate",
          "a fee of 100% takes the whole price",
          "no price can pay your rate",
        ),
      );
    }
  }

  return {
    priceCents: toSafe(price, "price"),
    feesCents: toSafe(fees, "fees"),
    materialsCents: toSafe(mat, "materials"),
    otherCostsCents: toSafe(other, "other costs"),
    hours: scaledToNumber(roundDiv(time.n * 1000n, time.d), 3, "hours"),
    minutes: time.d === 60n ? toSafe(time.n, "minutes") : null,
    overheadPerHourCents: toSafe(ovh, "overhead per hour"),
    overheadCents: toSafe(overhead, "overhead"),
    leftOverCents: toSafe(net, "left over"),
    leftOverPerHourCents: toSafe(perHour, "paid per hour"),
    beforeOverheadPerHourCents: toSafe(before, "before overhead"),
    wantedPayPerHourCents: wanted === null ? null : toSafe(wanted, "wanted pay"),
    gapPerHourCents: gap === null ? null : toSafe(gap, "gap"),
    wantedTotalCents: wantedTotal === null ? null : toSafe(wantedTotal, "wanted pay"),
    priceToHitCents: priceToHit === null ? null : toSafe(priceToHit, "price"),
    working,
  };
}
