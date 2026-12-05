# @benchbook/engine

The pricing engine for Benchbook: every money number in the product comes from here.
Pure TypeScript (strict, ESM), no runtime dependencies, no I/O, no Node-only or
browser-only APIs. The screens use it for live numbers; the server recomputes every
quote with the same code and rejects a total that does not match.

```ts
import { computeQuote, formatCents } from "@benchbook/engine";
```

Import only from the package root. `npm run build:bundle -w @benchbook/engine` writes
`dist/engine.bundle.mjs`, one self-contained ESM file with no imports, for inlining into
a single HTML page.

## Contents

- [Ground rules](#ground-rules)
- [Rounding rules](#rounding-rules)
- [Errors](#errors)
- [API](#api): [shop rate](#computeshoprate), [quote](#computequote),
  [close-out](#computecloseout), [suggestions](#suggestmultipliers),
  [the maker's own estimate](#rawestimate), [applying them](#applymultipliers),
  [job check](#computejobcheck),
  [margin and markup](#margin-and-markup), [units](#units),
  [fingerprint](#canonicalizequote), [money text](#money-text), [version](#engine_version)
- [Worked examples](#worked-examples)
- [Differences from the prototype calculator](#differences-from-the-prototype-calculator)

## Ground rules

- **Money is whole cents** (a JavaScript `number` that is an integer) in and out. Never
  dollars, never a float amount of money.
- **All math is exact.** Inputs are turned into scaled `BigInt`s (quantities into
  thousandths, percents into hundredths) and every calculation is done in integers.
  There is no floating point anywhere in the money path.
- **Precision limits, refused rather than rounded.** Quantities, minutes, hours, weeks
  and multipliers take at most **3 decimal places**; percents at most **2**. A number with
  more (including float noise such as `0.1 + 0.2 = 0.30000000000000004`) throws
  `EngineError` with code `TOO_MANY_DECIMALS`. Build numbers from user text or integers,
  not by adding floats. The engine reads a number's own shortest decimal form, so `0.1`
  is exactly one tenth.
- **Money input limit:** each amount is at most `MAX_INPUT_CENTS` = 100,000,000,000
  ($1,000,000,000.00). A quote whose final price would be over that throws
  `MONEY_TOO_LARGE`, so any quote price can be passed to the close-out and the job check.
  Every output is checked to be a safe integer; anything larger throws `RESULT_TOO_LARGE`.
- **Never NaN or Infinity.** Every invalid input throws `EngineError`. Where a number does
  not exist (a margin when the price is $0.00, profit per hour with no hours logged), the
  field is `null` and the working says why.
- **Every result carries `working`**: an ordered list of `{ label, formula, value }` steps
  in plain words and numbers, for example
  `{ label: "Shop rate", formula: "($13,200.00 overhead + $55,000.00 pay) / 960 hours", value: "$71.04 an hour" }`.
  No em dashes or en dashes in any text. Multiplication is written `x`.
- **Stages are plain string keys chosen by the shop** ("design", "milling", "glue up"...).
  The engine never has a list of stages. A stage key must not be blank.
- **Pure functions.** Inputs are never changed. The same input always gives the same
  output.

## Rounding rules

1. **Once, at each line total, half up.** A material line, a labour line, the card fee,
   the overhead for a job, a deposit, each "per hour" figure: each is worked out exactly
   and then rounded to the cent once. Exactly half a cent goes up (0.5 cent becomes 1).
   Subtotals and the cost are plain sums of already-rounded line totals, so the lines
   always add up to the total.
2. **Negative values round half away from zero.** -0.5 cent becomes -1 cent, and -0.2 cent
   becomes 0 (never -0). This only happens in results that can go below zero: the
   left over per hour in a job check, the profit per hour in a close-out, gaps.
3. **The price** is `cost / (1 - margin / 100)`, rounded half up to the cent
   (`priceBeforeRoundingCents`).
4. **The final rounding is a separate, visible last step.** With `"dollar"` or
   `"five_dollars"` the price goes **up** to the next whole $1 or $5 at or above the
   **exact** (unrounded) price. A price already on a step stays where it is. The final
   price is therefore never below the price before rounding, and the true margin is
   never below the margin asked for. In the rare case where the price before rounding
   was rounded down onto a step by under half a cent (cost $10.67 at 33.33%: exact
   $16.0042, shown as $16.00), the price goes to the next step ($17.00) and the working
   says: "the exact price is a fraction of a cent above $16.00, so it goes up to the
   next $1 to keep the full margin". The prototype calculator has no final rounding, so
   there was nothing in `calc-core.mjs` to match here.
5. **With `"none"`** the price is just the half-up cent price, so the true margin can be a
   hair under the margin asked (by less than half a cent of price; $16.00 for the case
   above gives 33.31% instead of 33.33%).
6. **Percents in results** (true margin, true markup, `marginFromMarkup`,
   `markupFromMargin`) are worked out exactly and rounded half away from zero to **2
   places**: a 30% markup is a 23.08% margin. Show one place with `toFixed(1)`
   ("23.1%").
7. **Ratios and multipliers** are rounded half up to **3 places**. Hours shown in a
   close-out are rounded to 2 places. Minutes from `applyMultipliers` are rounded half up
   to **whole minutes**.
8. **Shop rate shares**: the overhead and helper shares per hour are each rounded half
   up; the pay share is the rate minus those, so the three always add up to the rate
   exactly (it can come out 1 cent low, or at 0 pay even -$0.01, from rounding).

## Errors

Every invalid input throws `EngineError`:

```ts
class EngineError extends Error {
  readonly name: "EngineError";
  readonly code: EngineErrorCode;
  readonly field: string | undefined; // path of the bad input, e.g. "materials[2].quantity"
  // message: a short plain sentence, safe to show the owner
}
function isEngineError(value: unknown): value is EngineError;
```

| `code`                | When                                                                              |
| --------------------- | --------------------------------------------------------------------------------- |
| `INVALID_INPUT`       | Not the right shape: not an object, not a list, a whole number that is not whole  |
| `MISSING_FIELD`       | A field the engine needs is `undefined` or `null`, or a hole in a list            |
| `NOT_A_NUMBER`        | NaN, Infinity, or a non-number (a number written as text is refused)              |
| `NEGATIVE_MONEY`      | A money amount below zero (also `"-5"` in `parseMoneyToCents`)                    |
| `NON_INTEGER_CENTS`   | A money amount that is not whole cents                                            |
| `MONEY_TOO_LARGE`     | A money amount, or a quote's final price, over $1,000,000,000.00                  |
| `NEGATIVE_NUMBER`     | A quantity, percent, minutes, hours or multiplier below zero                      |
| `TOO_MANY_DECIMALS`   | Over 3 places in a quantity, over 2 in a percent, over 2 in money text            |
| `OUT_OF_RANGE`        | Over a limit: 52 weeks, 168 hours a week, 100% billable, fee or deposit over 100% |
| `MARGIN_OUT_OF_RANGE` | A margin not at least 0 and under 100                                             |
| `ZERO_BILLABLE_HOURS` | Weeks x hours x billable percent is zero                                          |
| `ZERO_HOURS`          | A job check with 0 hours or 0 minutes                                             |
| `DUPLICATE_ID`        | Two lines in one list (or two jobs, or two multipliers for a stage) share an id   |
| `INVALID_ID`          | An id that is not a non-blank string                                              |
| `INVALID_STAGE`       | A stage key that is blank or not a string                                         |
| `INVALID_UNIT`        | A unit not in the unit table                                                      |
| `INVALID_ROUNDING`    | A final rounding other than `"none"`, `"dollar"`, `"five_dollars"`                |
| `INVALID_TEXT`        | `parseMoneyToCents` given something that is not a string                          |
| `EMPTY_TEXT`          | `parseMoneyToCents` given blank text                                              |
| `INVALID_MONEY_TEXT`  | Text that is not a money amount                                                   |
| `INVALID_OPTION`      | Any bad option value for `suggestMultipliers` (`field` names the option)          |
| `RESULT_TOO_LARGE`    | A result too large to hold exactly as a JavaScript number                         |

Other limits: quantity at most 1,000,000; minutes on one line or stage at most
10,000,000; waste percent at most 1,000; markup percent at most 1,000,000; hours in a
job check at most 1,000,000; multipliers at most 1,000.

## API

### Shared types

```ts
interface WorkingStep {
  label: string;
  formula: string;
  value: string;
}
type Working = WorkingStep[];
type StageMinutes = Record<string, number>; // a plain object (not a Map): stage key -> minutes, up to 3 places each
```

### `computeShopRate`

```ts
function computeShopRate(input: ShopRateInput): ShopRateResult;

interface OverheadLine {
  id: string; // unique in the list, not blank
  name: string;
  monthlyCents: number;
}
interface ShopRateInput {
  overheadLines: OverheadLine[];
  payWantedYearCents: number;
  helperWagesYearCents?: number; // optional, 0 when left out or null
  weeksPerYear: number; // 0 to 52, up to 3 places
  hoursPerWeek: number; // 0 to 168, up to 3 places
  billablePercent: number; // 0 to 100, up to 2 places
}
interface ShopRateResult {
  rateCents: number; // (yearly overhead + pay + helper wages) / billable hours, half up
  monthlyOverheadCents: number;
  yearlyOverheadCents: number; // monthly x 12
  payWantedYearCents: number;
  helperWagesYearCents: number;
  billableHoursPerYear: number; // weeks x hours x billable / 100 (exact; show to 2 places)
  overheadPerHourCents: number; // yearly overhead / hours, half up
  helperWagesPerHourCents: number; // helper wages / hours, half up
  payPerHourCents: number; // rate - overhead share - helper share
  working: Working;
}
```

Throws `ZERO_BILLABLE_HOURS` when weeks, hours or the billable share is 0.

```ts
const r = computeShopRate({
  overheadLines: [{ id: "rent", name: "Rent", monthlyCents: 110000 }],
  payWantedYearCents: 5_500_000,
  weeksPerYear: 48,
  hoursPerWeek: 40,
  billablePercent: 50,
});
// r.rateCents 7104, r.overheadPerHourCents 1375, r.payPerHourCents 5729, r.billableHoursPerYear 960
```

Working steps, in order: "Overhead each month" (each line named), "Overhead each year",
"Billable hours a year", "Shop rate", "Overhead per hour", then "Helper wages per hour"
(only with helpers) and "Pay per hour".

### `computeQuote`

```ts
function computeQuote(input: QuoteInput): QuoteResult;

type FinalRounding = "none" | "dollar" | "five_dollars";
const FINAL_ROUNDINGS: readonly FinalRounding[];

interface MaterialLine {
  id: string;
  name: string;
  quantity: number; // up to 3 places
  unit: Unit;
  unitCostCents: number; // cost of one unit
  wastePercent?: number; // 0 to 1,000, up to 2 places; 0 when left out
}
interface LabourLine {
  id: string;
  stage: string;
  minutes: number; // up to 3 places
}
interface ExtraLine {
  id: string;
  name: string;
  amountCents: number;
}
interface QuoteInput {
  shopRateCents: number;
  materials: MaterialLine[];
  labour: LabourLine[]; // a stage may appear on several lines
  extras: ExtraLine[];
  marginPercent: number; // at least 0 and under 100, up to 2 places
  finalRounding: FinalRounding;
  depositPercent?: number | null; // 0 to 100, up to 2 places; null or left out = no deposit
}
```

Ids must be unique within each of the three lists.

```ts
interface QuoteResult {
  engineVersion: string; // ENGINE_VERSION
  materials: MaterialLineResult[]; // each input line plus totalCents, wastePercent filled in
  labour: LabourLineResult[]; // { id, stage, minutes, totalCents }
  extras: ExtraLineResult[]; // { id, name, totalCents }
  labourByStage: StageTotal[]; // { stage, minutes, totalCents }, in first-appearance order
  labourMinutes: number; // all labour minutes
  materialsSubtotalCents: number;
  labourSubtotalCents: number;
  extrasSubtotalCents: number;
  costCents: number; // materials + labour + extras
  marginPercent: number; // as asked
  priceBeforeRoundingCents: number; // cost / (1 - margin / 100), half up
  finalRounding: FinalRounding;
  roundingCents: number; // priceCents - priceBeforeRoundingCents, never below 0
  priceCents: number; // the price to charge
  profitCents: number; // priceCents - costCents
  trueMarginPercent: number | null; // profit / price x 100, 2 places; null when price is 0
  trueMarkupPercent: number | null; // profit / cost x 100, 2 places; null when cost is 0
  depositPercent: number | null;
  depositCents: number | null; // price x deposit / 100, half up
  balanceCents: number | null; // price - deposit
  working: Working;
}
interface MaterialLineResult {
  id: string;
  name: string;
  quantity: number;
  unit: Unit;
  unitCostCents: number;
  wastePercent: number;
  totalCents: number;
}
```

Line formulas (each rounded half up to the cent, once):

- material line = quantity x unit cost x (1 + waste / 100)
- labour line = minutes / 60 x shop rate
- extra line = its amount

`profitCents` is never below 0 and `priceCents` is never below `costCents`. A final price
over $1,000,000,000.00 throws `MONEY_TOO_LARGE` (field `"price"`); a line or total too large
to hold exactly throws `RESULT_TOO_LARGE` first.

```ts
const q = computeQuote({
  shopRateCents: 7104,
  materials: [
    {
      id: "m1",
      name: "8/4 walnut",
      quantity: 42.5,
      unit: "board_foot",
      unitCostCents: 1400,
      wastePercent: 20,
    },
  ],
  labour: [{ id: "l1", stage: "joinery", minutes: 720 }],
  extras: [{ id: "e1", name: "Delivery", amountCents: 15000 }],
  marginPercent: 35,
  finalRounding: "five_dollars",
  depositPercent: 50,
});
// materials 71400 + labour 85248 + extras 15000 = cost 171648
// 171648 / 0.65 = 264073.8 -> priceBeforeRoundingCents 264074 -> priceCents 264500
```

Working steps, in order: one per material line ("8/4 walnut (material)": "42.5 board feet
x $14.00 a unit x (1 + 20% waste)"), one per labour line ("joinery (labour)": "720
minutes / 60 x $71.04 an hour"), one per extra, then "Materials", "Labour", "Extras", "Job
cost", "Price at 35% margin" ("$3,103.83 / (1 - 0.35)"), "Rounded up to the next $5"
(only with a final rounding), "Profit", "Margin (profit as a share of the price)",
"Markup (profit as a share of the cost)", and "Deposit" with "Balance due later" (only
with a deposit).

### `computeCloseout`

```ts
function computeCloseout(input: CloseoutInput): CloseoutResult;

interface CloseoutInput {
  priceCents: number; // the price charged
  quotedMinutesByStage: StageMinutes;
  quotedMaterialsCents: number;
  quotedExtrasCents: number;
  actualMinutesByStage: StageMinutes;
  actualMaterialsCents: number;
  actualExtrasCents: number;
}
interface StageGap {
  stage: string;
  quotedMinutes: number;
  actualMinutes: number;
  differenceMinutes: number; // actual - quoted (below 0 when it ran under)
  ratio: number | null; // actual / quoted, 3 places; null when the stage was not quoted
}
interface CloseoutResult {
  stages: StageGap[]; // quoted stages in their key order, then stages only in actuals
  totalQuotedMinutes: number;
  totalActualMinutes: number;
  differenceMinutes: number;
  quotedHours: number; // 2 places
  actualHours: number; // 2 places
  differenceHours: number; // 2 places: the total hours gap
  materialsGapCents: number; // actual - quoted
  extrasGapCents: number; // actual - quoted
  profitPerHourCents: number | null; // (price - actual materials - actual extras) / actual hours
  quotedProfitPerHourCents: number | null; // the same with the quoted numbers
  working: Working;
}
```

Profit per hour is `null` when no time was logged (or quoted). Note: JavaScript puts
object keys that look like whole numbers ("1", "2") first, so use word keys for stages.
The quoted side of a close-out comes from a quote's `labourByStage`,
`materialsSubtotalCents` and `extrasSubtotalCents`.

```ts
const c = computeCloseout({
  priceCents: 478000,
  quotedMinutesByStage: { joinery: 720, finish: 245 },
  quotedMaterialsCents: 95524,
  quotedExtrasCents: 15000,
  actualMinutesByStage: { joinery: 900, finish: 330 },
  actualMaterialsCents: 101250,
  actualExtrasCents: 15000,
});
// c.stages[0] { stage: "joinery", quotedMinutes: 720, actualMinutes: 900, differenceMinutes: 180, ratio: 1.25 }
```

Working steps: "<stage> time" for each stage ("900 actual - 720 quoted minutes", "+180
minutes (1.25 times the quote)"), "Total time", "Materials", "Extras", "Profit per hour,
actual", "Profit per hour, as quoted".

### `suggestMultipliers`

```ts
function suggestMultipliers(closedJobs: ClosedJob[], options?: SuggestOptions): SuggestResult;

interface ClosedJob {
  id: string; // unique
  kind?: string; // used only when options.kind is set
  quotedMinutesByStage: StageMinutes;
  actualMinutesByStage: StageMinutes;
  rawMinutesByStage?: StageMinutes; // the maker's own estimate (rawEstimate); 1.1.0
}
interface SuggestOptions {
  kind?: string; // only jobs of this kind; left out = all jobs given are one kind
  minJobs?: number; // whole number, at least 1, at most 1,000,000; default 3
  minMultiplier?: number; // default 0.5, up to 3 places
  maxMultiplier?: number; // default 3, up to 3 places, at most 1,000; not below minMultiplier
  inUse?: Record<string, number>; // multipliers in use by stage (left out = 1); above 0; 1.1.0
  closeEnoughPercent?: number; // 0 to 100, 2 places; default 5; 1.1.0
}
interface StageSuggestion {
  stage: string;
  multiplier: number; // the median held between the limits, 3 places
  medianRatio: number; // the median before the limits, 3 places
  clamped: boolean; // true when held to a limit
  jobIds: string[]; // the jobs behind it, in the order given
  ratios: number[]; // each job's actual / quoted, same order as jobIds, 3 places
  skippedJobIds: string[]; // quoted the stage but logged no time on it: left out (1.0.1)
  inUse: number; // the multiplier in use for the stage, 1 when none (1.1.0)
  worthOffering: boolean; // false within closeEnoughPercent of inUse (1.1.0)
}
interface StageWithTooFewJobs {
  stage: string;
  jobIds: string[]; // jobs that quoted the stage and logged time on it
  jobCount: number; // jobIds.length, fewer than minJobs (can be 0)
  skippedJobIds: string[]; // quoted the stage but logged no time on it: left out (1.0.1)
}
interface SuggestResult {
  kind: string | null;
  minJobs: number;
  minMultiplier: number;
  maxMultiplier: number;
  closeEnoughPercent: number; // 1.1.0
  suggestions: StageSuggestion[]; // first-appearance order of the stage across the jobs
  tooFewJobs: StageWithTooFewJobs[];
  working: Working;
}
```

For each stage, a job counts only when it **quoted** the stage (more than 0 minutes) **and
logged time** on it (more than 0 actual minutes). A job that quoted the stage with no time
logged (0, or the stage missing from its actual minutes) is left out, because the time was
most likely not recorded, and a ratio of 0 would tell the maker to quote less. Those jobs
are listed in `skippedJobIds` and named in the working ("left out because no time was
logged: B, C"). With at least `minJobs` counted jobs, the multiplier is the median of
actual / quoted (with an even count, halfway between the two middle ratios), worked out
exactly, then held between the limits and rounded half up to 3 places. A suggestion never
changes anything by itself.

**Judge against the maker's own estimate (1.1.0).** When a job carries `rawMinutesByStage`
(the time the maker put down before any lesson from past jobs was applied, from
[`rawEstimate`](#rawestimate)), each ratio is actual / that estimate and the job's quoted
minutes are not used; a job without it is judged on its quoted minutes. The multiplier is
then what a raw estimate should be multiplied by. Judged on quoted minutes instead, jobs
quoted with a lesson come out near 1, and the median drifts back toward 1, which would offer
to take the lesson away (`test/lessons-hold.test.ts` plays the whole story).

**Worth offering (1.1.0).** `worthOffering` is false when
`|multiplier - inUse| <= inUse x closeEnoughPercent / 100` (worked exactly): the multiplier
in use (or none, 1) still fits the jobs, so there is nothing to offer. With 1.6 in use and
jobs at 1.58 to 1.63 times the estimate, nothing is offered; when they take 1.3 times, 1.3
is. With `inUse` given, the working adds "in use now x 1.6, within 5%, so nothing is
offered" (or "more than 5% away, so it is offered").

Any bad option (wrong type, `null`, a fraction for `minJobs`, below zero, too many decimal
places, over a limit, `minMultiplier` above `maxMultiplier`, options that are not an object)
throws `INVALID_OPTION` with `field` set to the option, for example `"options.minJobs"`.
Options left out (or `options` itself `null`, or `kind: null`) take the defaults.

```ts
const s = suggestMultipliers(jobs, { kind: "dining table" });
// s.suggestions[0] { stage: "milling", multiplier: 1.175, medianRatio: 1.175, clamped: false, jobIds: ["A","B","C","D"], ... }
```

### `rawEstimate`

```ts
function rawEstimate(input: EstimateInput): EstimateResult;

interface EstimateInput {
  labour: { id: string; stage: string; minutes: number }[]; // the quote's labour lines
  lessonsApplied?: Record<string, number> | null; // line id to the multiplier applied
  rawMinutes?: Record<string, number> | null; // line id to the minutes typed before it
}
interface EstimateLine {
  id: string;
  stage: string;
  minutes: number; // quoted
  rawMinutes: number; // the maker's own estimate, up to 3 places
  multiplier: number | null;
  source: "no_lesson" | "typed" | "worked_back";
}
interface EstimateResult {
  minutesByStage: StageMinutes; // first-appearance order
  lines: EstimateLine[];
  working: Working;
}
```

The maker's own estimate (1.1.0), line by line: with no lesson the quoted minutes; with a
lesson and the typed minutes kept, those minutes, as long as the lesson applied to them
(whole minutes, half up, as `applyMultipliers` does) still gives the quoted minutes;
otherwise (a quote stored before the typed minutes were kept, or a line changed by hand
after the lesson) quoted minutes / multiplier, to 3 places, half up. Marks for lines not on
the quote are ignored. A multiplier of 0 throws `INVALID_INPUT`.

```ts
rawEstimate({
  labour: [{ id: "l2", stage: "finish", minutes: 160 }],
  lessonsApplied: { l2: 1.65 },
  rawMinutes: { l2: 97 },
}).minutesByStage; // { finish: 97 }, not 160 / 1.65 = 96.97
```

### `applyMultipliers`

```ts
type Multipliers = Record<string, number> | { stage: string; multiplier: number }[];
function applyMultipliers<L extends LabourLine>(labourLines: L[], multipliers: Multipliers): L[];
```

Returns **new** labour lines (other fields on each line are kept) with
`minutes = round half up(minutes x multiplier)` to whole minutes. A stage with no
multiplier, or a multiplier of exactly 1, keeps its line exactly as it was (minutes not
rounded). `SuggestResult.suggestions` can be passed straight in. It never changes a
price: the caller computes the quote again with the new lines.

```ts
applyMultipliers([{ id: "l2", stage: "milling", minutes: 300 }], { milling: 1.175 });
// [{ id: "l2", stage: "milling", minutes: 353 }]   (352.5 rounds up)
```

### `computeJobCheck`

"What did a finished job really pay?" The same math as calculator 2 in the owner's
approved preview (`calc-core.mjs` `jobCheck`).

```ts
function computeJobCheck(input: JobCheckInput): JobCheckResult;

interface JobCheckInput {
  priceCents: number;
  materialsCents: number;
  otherCostsCents: number;
  cardFeePercent: number; // 0 to 100, up to 2 places
  hours?: number | null; // more than 0, up to 3 places; give hours or minutes, not both
  minutes?: number | null; // whole minutes, more than 0, at most 60,000,000; worked as minutes / 60
  shopRate?: { overheadPerHourCents: number; payPerHourCents: number } | null; // e.g. a ShopRateResult
  overheadPerHourCents?: number | null; // wins over shopRate; 0 when neither
  wantedPayPerHourCents?: number | null; // wins over shopRate; no comparison when neither
}
interface JobCheckResult {
  priceCents: number;
  feesCents: number; // price x fee / 100, half up
  materialsCents: number;
  otherCostsCents: number;
  hours: number; // as given; with minutes, minutes / 60 half up to 3 places, for showing only
  minutes: number | null; // the whole minutes when given as minutes, else null
  overheadPerHourCents: number;
  overheadCents: number; // overhead per hour x hours, half up
  leftOverCents: number; // price - fees - materials - other costs - overhead
  leftOverPerHourCents: number; // left over / hours: what the job paid an hour
  beforeOverheadPerHourCents: number; // (price - fees - materials - other) / hours
  wantedPayPerHourCents: number | null;
  gapPerHourCents: number | null; // left over per hour - wanted pay per hour
  wantedTotalCents: number | null; // wanted pay per hour x hours, half up
  priceToHitCents: number | null; // (wanted total + materials + other + overhead) / (1 - fee / 100)
  working: Working; // null price to hit with a 100% fee
}
```

```ts
const j = computeJobCheck({
  priceCents: 185000,
  materialsCents: 42000,
  otherCostsCents: 9000,
  cardFeePercent: 3,
  hours: 28,
  shopRate: computeShopRate(/* the $71.04 rate */),
});
// j.leftOverPerHourCents 3213, j.leftOverCents 89950, j.beforeOverheadPerHourCents 4588, j.priceToHitCents 257641
```

**Hours or minutes.** Give exactly one of `hours` and `minutes` (`null` counts as not
given). Both is `INVALID_INPUT` (field `"minutes"`); neither is `MISSING_FIELD` (field
`"hours"`); 0 is `ZERO_HOURS`; minutes that are not whole are `INVALID_INPUT`. With
`minutes` the time is the exact fraction minutes / 60 everywhere (overhead, per hour,
wanted pay, price to hit), rounded only at the same points as with hours, so a screen that
keeps time in whole minutes never rounds it into hours. When the minutes are an exact
number of thousandths of an hour (a multiple of 3), every money field equals the hours
form to the cent. The working then writes the time in words, `28 h 8 min`, `28 h` or
`45 min`, so each step's formula gives its value exactly:

```ts
computeJobCheck({ ...job, minutes: 1688, shopRate });
// overhead $13.75 an hour x 28 h 8 min = $386.83; paid per hour $897.67 / 28 h 8 min = $31.91 an hour
```

A `ShopRateResult` whose pay share came out at -1 cent (rounding with no pay wanted, see
[rounding rule 8](#rounding-rules)) counts as $0.00 an hour; any other pay below zero is
refused.

Working steps: "Card or platform fee", "Overhead for the job", "Left over", "Paid per
hour", "Before overhead", then "Compared with the pay you wanted" and "Price that pays
your rate" when a pay wanted is known.

### Margin and markup

```ts
function marginFromMarkup(markupPercent: number): number; // markup / (100 + markup) x 100
function markupFromMargin(marginPercent: number): number; // margin / (100 - margin) x 100
function priceFromCostAndMargin(costCents: number, marginPercent: number): PriceResult;
function priceFromCostAndMarkup(costCents: number, markupPercent: number): PriceResult;
function marginAndMarkupFromPrice(costCents: number, priceCents: number): PriceResult;
const MAX_MARKUP_PERCENT = 1_000_000;

interface PriceResult {
  costCents: number;
  priceCents: number; // half up to the cent
  profitCents: number; // price - cost (below 0 when the price is under the cost)
  marginPercent: number | null; // profit / price x 100, 2 places; null when price is 0
  markupPercent: number | null; // profit / cost x 100, 2 places; null when cost is 0
  working: Working;
}
```

The two conversions return plain percent numbers (2 places, half up) with no working.
Margin must be at least 0 and under 100 (`MARGIN_OUT_OF_RANGE`).

```ts
marginFromMarkup(30); // 23.08
markupFromMargin(30); // 42.86
priceFromCostAndMarkup(60000, 30); // { priceCents: 78000, profitCents: 18000, marginPercent: 23.08, markupPercent: 30, ... }
priceFromCostAndMargin(10000, 30); // { priceCents: 14286, profitCents: 4286, marginPercent: 30, markupPercent: 42.86, ... }
marginAndMarkupFromPrice(10000, 8000); // { profitCents: -2000, marginPercent: -25, markupPercent: -20, ... }
```

### Units

```ts
type Unit = "each" | "board_foot" | "square_foot" | "linear_foot" | "hour" | "minute";
interface UnitInfo {
  key: Unit;
  label: string; // "board foot"
  pluralLabel: string; // "board feet"
  shortLabel: string; // "bd ft"
  measures: "count" | "volume" | "area" | "length" | "time";
}
const UNITS: readonly UnitInfo[]; // the one table, in picker order
const UNIT_KEYS: readonly Unit[];
const UNIT_CONVERSIONS: {
  cubicInchesPerBoardFoot: 144;
  squareInchesPerSquareFoot: 144;
  inchesPerFoot: 12;
  minutesPerHour: 60;
};
function isUnit(value: unknown): value is Unit;
function unitInfo(unit: Unit): UnitInfo;
function unitLabel(unit: Unit, quantity?: number): string; // singular only for exactly 1
function boardFeet(
  thicknessInches: number,
  widthInches: number,
  lengthInches: number,
  count?: number,
): number;
function squareFeet(widthInches: number, lengthInches: number, count?: number): number;
function linearFeet(lengthInches: number, count?: number): number;
function convertTime(quantity: number, from: "hour" | "minute", to: "hour" | "minute"): number;
```

The size helpers take inches (up to 3 places) and a whole-number count (default 1), and
return a quantity rounded half up to 3 places, ready to use as a material quantity.

```ts
boardFeet(2, 8, 96, 3); // 32       (2 x 8 x 96 x 3 = 4,608 cubic inches / 144)
boardFeet(0.75, 5.5, 30); // 0.859  (123.75 / 144 = 0.859375)
squareFeet(24, 48); // 8
linearFeet(100); // 8.333
convertTime(100, "minute", "hour"); // 1.667
unitLabel("board_foot", 2.5); // "board feet"
```

### `canonicalizeQuote`

```ts
function canonicalizeQuote(input: QuoteInput): string;
```

A stable string of a quote input plus `ENGINE_VERSION`, for the server to hash (for
example SHA-256) as the quote version's fingerprint. The input is checked first and an
invalid quote throws the same `EngineError` `computeQuote` would. Rules:

- JSON with object keys sorted and no spaces; strings JSON-escaped.
- Numbers in their shortest exact form: `1.50` and `1.5` are the same, `-0` is `0`, no
  exponents.
- A left-out `wastePercent` is written as `0`; a left-out `depositPercent` as `null`.
- Fields the engine does not use are dropped. Line order is kept (it is part of the quote).

```ts
canonicalizeQuote({
  shopRateCents: 7104,
  materials: [
    {
      id: "m1",
      name: "Walnut",
      quantity: 10,
      unit: "board_foot",
      unitCostCents: 1400,
      wastePercent: 15,
    },
  ],
  labour: [{ id: "l1", stage: "joinery", minutes: 120 }],
  extras: [{ id: "e1", name: "Delivery", amountCents: 5000 }],
  marginPercent: 30,
  finalRounding: "dollar",
});
// {"depositPercent":null,"engineVersion":"1.0.1","extras":[{"amountCents":5000,"id":"e1","name":"Delivery"}],
//  "finalRounding":"dollar","labour":[{"id":"l1","minutes":120,"stage":"joinery"}],"marginPercent":30,
//  "materials":[{"id":"m1","name":"Walnut","quantity":10,"unit":"board_foot","unitCostCents":1400,"wastePercent":15}],
//  "shopRateCents":7104}
```

### Money text

```ts
function formatCents(cents: number): string;
function parseMoneyToCents(text: string): number;
function sumCents(values: number[]): number;
function changeInCents(beforeCents: number, afterCents: number): number;
```

`changeInCents` (1.1.0) is after - before in whole cents, below zero when the price went
down: how much a change to a job moves its total. Both are checked like any money input
(`beforeCents`, `afterCents`).

`sumCents` adds whole-cent amounts (expenses, deposits) so no screen adds money itself. Each
amount is checked like any other money input (`values[2]` names a bad one: whole cents, zero
or more, at most $1,000,000,000.00, a hole is `MISSING_FIELD`). A total over
$1,000,000,000.00 throws `MONEY_TOO_LARGE` (field `"values"`), so the total can be passed to
any other engine function. `sumCents([])` is `0`.

`formatCents` writes whole cents as `"$1,234.56"`; below zero it puts a plain hyphen-minus
before the dollar sign, `-500` is `"-$5.00"`; `-0` is `"$0.00"`. It throws for NaN,
Infinity (`NOT_A_NUMBER`), fractions of a cent (`NON_INTEGER_CENTS`) and integers too
large to be exact (`RESULT_TOO_LARGE`). It does not depend on the device's locale.

`parseMoneyToCents` is strict and never goes through a float. After trimming spaces at the
ends it accepts an optional `$`, digits (commas only in correct groups of three) and an
optional `.` with one or two digits.

| Text                                                 | Result                      |
| ---------------------------------------------------- | --------------------------- |
| `"1234.5"`, `"$1,234.50"`                            | `123450`                    |
| `".5"`                                               | `50`                        |
| `" 12 "`                                             | `1200`                      |
| `""`, `"   "`                                        | throws `EMPTY_TEXT`         |
| `"-5"`, `"-$5.00"`                                   | throws `NEGATIVE_MONEY`     |
| `"1.005"`                                            | throws `TOO_MANY_DECIMALS`  |
| `"1000000000.01"`                                    | throws `MONEY_TOO_LARGE`    |
| `"abc"`, `"1,23"`, `"5."`, `"$ 5"`, `"1e3"`, `"$-5"` | throws `INVALID_MONEY_TEXT` |

### `ENGINE_VERSION`

```ts
const ENGINE_VERSION: string; // "1.1.0"
```

Stored with every quote version and included in `canonicalizeQuote`. Any change to a
formula or a rounding rule must raise it, so an old quote always recomputes to the same
total with the version that made it.

Also exported: `MAX_INPUT_CENTS` (100,000,000,000), `QUANTITY_PLACES` (3),
`PERCENT_PLACES` (2).

#### Changes

- **1.1.0** (2026-12-05)
  - Suggestions can be judged against the maker's own estimate before any lesson
    (`ClosedJob.rawMinutesByStage`, worked out by the new `rawEstimate`), so a lesson in
    use is neither offered again nor offered for removal while jobs keep matching it.
  - Each suggestion says whether it is worth offering against the multiplier in use
    (`inUse`, `worthOffering`; options `inUse` and `closeEnoughPercent`, default 5%).
  - `changeInCents` for how much a change to a job moves its total.
  - The version is raised because what a suggestion means changed: suggestions and
    close-outs stored from now on carry 1.1.0, and older ones keep 1.0.1. Without the new
    inputs, `suggestMultipliers` gives the same numbers and working as 1.0.1 (plus the two
    new fields), and no quote total changes. The fingerprint includes the version, so a
    draft saved under 1.0.1 is saved again (and so fingerprinted again) as soon as the
    maker opens it in the quote builder, before it can be sent.
- **1.0.1** (2026-12-05)
  - Suggestions leave out a job that quoted a stage but logged no time on it, instead of
    counting it as a ratio of 0; new field `skippedJobIds` on each suggestion and each
    stage with too few jobs. Suggestions can change for job lists with such gaps.
  - Every bad suggestion option throws `INVALID_OPTION` (some threw `INVALID_INPUT`,
    `NEGATIVE_NUMBER`, `TOO_MANY_DECIMALS`, `NOT_A_NUMBER` or `MISSING_FIELD`).
  - `computeQuote` and `canonicalizeQuote` refuse a final price over $1,000,000,000.00
    (`MONEY_TOO_LARGE`), so every quote price can be closed out.
  - No quote total changes: every quote 1.0.0 accepted with a price at or under the limit
    gives the same numbers.
  - Added later, with no result changing for any input that was valid before (so the
    version stays 1.0.1): `computeJobCheck` takes whole `minutes` as an alternative to
    `hours` (new result field `minutes`), and `sumCents` adds whole-cent amounts.
- **1.0.0** (2026-12-05): first version.

## Worked examples

Each is a test in `test/worked-examples.test.ts`, with the arithmetic in a comment.

**(a) Shop rate.** Overhead $1,100 a month x 12 = $13,200 a year; pay $55,000; no helpers;
48 weeks x 40 hours x 50% = 960 hours. Rate = $68,200 / 960 = $71.0417 = **$71.04 an
hour**. Overhead = $13,200 / 960 = **$13.75**. Pay = $71.04 - $13.75 = **$57.29**.

**(b) Markup.** Cost $600 at 30% markup: price $600 x 1.30 = **$780.00**, profit
**$180.00**, margin $180 / $780 = **23.08%** (23.1%).

**(c) Finished job** at the $71.04 rate. Fee $1,850 x 3% = $55.50. Overhead $13.75 x 28 =
$385.00. Left over $1,850 - $55.50 - $420 - $90 - $385 = **$899.50**; / 28 = $32.125 =
**$32.13 an hour**. Before overhead $1,284.50 / 28 = $45.875 = **$45.88**. Wanted pay
$57.29 x 28 = $1,604.12; price that pays the rate ($1,604.12 + $420 + $90 + $385) / 0.97
= $2,499.12 / 0.97 = **$2,576.41**. All four match `calc-core.mjs` exactly.

**(d) Walnut dining table**, rate $71.04, 35% margin, rounded to $5, 50% deposit.

| Line            | Working                                  | Total           |
| --------------- | ---------------------------------------- | --------------- |
| 8/4 walnut      | 42.5 bd ft x $14.00 x 1.20               | $714.00         |
| 4/4 walnut      | 12.25 bd ft x $11.50 x 1.15 = $162.00625 | $162.01         |
| Table fasteners | 8 x $0.85                                | $6.80           |
| Hardwax oil     | 1.5 x $32.99 x 1.10 = $54.4335           | $54.43          |
| Template ply    | 8 sq ft x $2.25                          | $18.00          |
| design          | 90 min / 60 x $71.04                     | $106.56         |
| milling         | 300 min                                  | $355.20         |
| joinery         | 720 min                                  | $852.48         |
| sanding         | 333 min = $394.272                       | $394.27         |
| finish          | 245 min                                  | $290.08         |
| Delivery        | extra                                    | $150.00         |
| **Cost**        | $955.24 + $1,998.59 + $150.00            | $3,103.83       |
| Price           | $3,103.83 / 0.65 = $4,775.123            | $4,775.12       |
| Rounded to $5   |                                          | $4,780.00       |
| Profit          | $4,780.00 - $3,103.83                    | $1,676.17       |
| Margin / markup | $1,676.17 / $4,780.00; / $3,103.83       | 35.07% / 54.00% |
| Deposit         | 50%                                      | $2,390.00       |

**(e) Close-out** of that table: joinery 720 to 900 minutes (+180, x1.25) and finish 245 to
330 (+85, x1.347) ran over; design 90 to 75 ran under. Total +250 minutes = +4.17 hours.
Materials $1,012.50 against $955.24 = +$57.26. Profit per hour ($4,780 - $1,012.50 -
$150) / 32.3 hours = **$112.00** (as quoted: $130.62).

**(f) Suggestions** from four dining tables: milling ratios 1.1, 1.1, 1.25, 1.5 give
**1.175**; joinery 1.25, 1.3, 1.3, 1.4 give **1.3**; finish 1.111, 4, 4.167, 4.5 give
4.083, **held to 3** (`clamped: true`); design (2 jobs) and carving (1 job) get no
suggestion. Applied to the table: milling 300 x 1.175 = 352.5 = 353 minutes.

## Differences from the prototype calculator

`test/parity.test.ts` runs every case in `prototype/reference/calc-core.test.mjs` through
both `calc-core.mjs` and this engine and checks the numbers match. Where calc-core says
`ok: false` with a reason, the engine throws the matching `EngineError` code
(`nohours` = `ZERO_BILLABLE_HOURS` or `ZERO_HOURS`, `missing`/`noprice`/`nocost` =
`MISSING_FIELD`, `range` = `OUT_OF_RANGE`, `margin100` = `MARGIN_OUT_OF_RANGE`).
Deliberate differences, each pinned by a test:

- calc-core's `parseMoney("1.005")` rounds to 101 cents; `parseMoneyToCents` refuses it
  (`TOO_MANY_DECIMALS`).
- calc-core returns `null` or `"-"` for blanks, junk, NaN and Infinity; the engine throws.
- A cost and price both $0.00: calc-core says not ok; the engine gives profit 0 with both
  percents `null`.
- calc-core reports the margin or markup you typed back unchanged; the engine reports the
  true percent from the rounded price, to 2 places (the same to the places calc-core's
  tests check).
- The job check's comparison is made whenever a pay wanted is given, including $0.00.
