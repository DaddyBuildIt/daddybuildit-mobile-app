import "server-only";
import { MAX_INPUT_CENTS, isUnit, type Unit } from "@benchbook/engine";
import { z } from "zod";
import { QUOTE_LIMITS, QUOTE_STATUSES } from "@/lib/quotes";

const places = (n: number) => {
  const s = String(n);
  return s.includes("e") ? Infinity : (s.split(".")[1]?.length ?? 0);
};

const count = (label: string, max: number, decimals: number, unit: string) =>
  z
    .number({ error: `${label} must be a number.` })
    .min(0, { error: `${label} cannot be below zero.` })
    .max(max, { error: `${label} can be at most ${max.toLocaleString("en-US")} ${unit}.` })
    .refine((n) => places(n) <= decimals, {
      error: `${label} can have at most ${decimals} decimal places.`,
    });

const wholeCents = (label: string) =>
  z
    .number({ error: `${label} must be a number.` })
    .int({ error: `${label} must be whole cents.` })
    .min(0, { error: `${label} cannot be below zero.` })
    .max(MAX_INPUT_CENTS, { error: `${label} is more than $1,000,000,000. Check the number.` });

const lineId = z
  .string({ error: "Each line needs an id." })
  .trim()
  .min(1, { error: "Each line needs an id." })
  .max(64, { error: "A line id can be at most 64 characters." });

const text = (label: string, max: number) =>
  z
    .string({ error: `${label} must be text.` })
    .trim()
    .min(1, { error: `${label} is needed.` })
    .max(max, { error: `${label} can be at most ${max} characters.` });

const optionalId = (what: string) =>
  z
    .uuid({ error: `Pick ${what} from the list, or none.` })
    .nullish()
    .transform((v) => v ?? null);

export const Title = text("The title", QUOTE_LIMITS.title);

const Material = z.object({
  id: lineId,
  name: text("The material name", QUOTE_LIMITS.name),
  quantity: count("The quantity", QUOTE_LIMITS.quantity, 3, "units"),
  unit: z
    .string({ error: "Pick a unit." })
    .refine((u): u is Unit => isUnit(u), { error: "Pick a unit from the list." }),
  unitCostCents: wholeCents("The cost of one unit"),
  wastePercent: count("The waste", QUOTE_LIMITS.wastePercent, 2, "percent"),
});

const Labour = z.object({
  id: lineId,
  stage: text("The stage name", QUOTE_LIMITS.stage),
  minutes: z
    .number({ error: "The time must be a number of minutes." })
    .int({ error: "The time must be a whole number of minutes." })
    .min(0, { error: "The time cannot be below zero." })
    .max(QUOTE_LIMITS.minutes, { error: "That is more time than a quote can hold." }),
});

const Extra = z.object({
  id: lineId,
  name: text("The extra's name", QUOTE_LIMITS.name),
  amountCents: wholeCents("The amount"),
});

/** One "what you get" line: a description, and maybe a quantity and a unit. Never a price. */
const CustomerLineBody = z.object({
  description: text("The description", 200),
  quantity: count("The quantity", QUOTE_LIMITS.quantity, 3, "units")
    .nullish()
    .transform((v) => v ?? null),
  unit: z
    .string({ error: "The unit must be text." })
    .trim()
    .max(QUOTE_LIMITS.unit, { error: `The unit can be at most ${QUOTE_LIMITS.unit} characters.` })
    .nullish()
    .transform((v) => (v === undefined || v === null || v === "" ? null : v)),
});

/**
 * PUT /quotes/[id]/draft. Note what is NOT here: a shop rate, a price, a
 * fingerprint or a version. The server adds the rate itself and works out
 * the price; `expectedPriceCents` is only what the screen thinks it is.
 */
export const DraftBody = z.object({
  title: Title,
  customerId: optionalId("a customer"),
  jobTypeId: optionalId("a kind of job"),
  materials: z
    .array(Material, { error: "Send the materials as a list." })
    .max(QUOTE_LIMITS.materials, {
      error: `A quote can have at most ${QUOTE_LIMITS.materials} materials.`,
    }),
  labour: z
    .array(Labour, { error: "Send the time as a list." })
    .max(QUOTE_LIMITS.labour, { error: `A quote can have at most ${QUOTE_LIMITS.labour} stages.` }),
  extras: z
    .array(Extra, { error: "Send the extras as a list." })
    .max(QUOTE_LIMITS.extras, { error: `A quote can have at most ${QUOTE_LIMITS.extras} extras.` }),
  marginPercent: z
    .number({ error: "The margin must be a number." })
    .min(0, { error: "The margin cannot be below zero." })
    .lt(100, { error: "The margin must be under 100%." })
    .refine((n) => places(n) <= 2, { error: "The margin can have at most 2 decimal places." }),
  finalRounding: z.enum(["none", "dollar", "five_dollars"], {
    error: "Pick how to round the price: none, up to the next $1, or up to the next $5.",
  }),
  depositPercent: count("The deposit", 100, 2, "percent"),
  /** Labour lines (by id) that already had the lessons applied, with the multiplier used. */
  lessonsApplied: z
    .record(lineId, z.number({ error: "A multiplier must be a number." }).positive().max(1000), {
      error: "Send the lessons applied as a list of line ids and numbers.",
    })
    .optional(),
  /**
   * For lines in `lessonsApplied`: the minutes the maker typed before the lesson. Kept so
   * suggestions judge the maker's own estimate. Marks for other lines are dropped.
   */
  rawMinutes: z
    .record(
      lineId,
      z
        .number({ error: "The time must be a number of minutes." })
        .int({ error: "The time must be a whole number of minutes." })
        .min(0, { error: "The time cannot be below zero." })
        .max(QUOTE_LIMITS.minutes, { error: "That is more time than a quote can hold." }),
      { error: "Send the typed time as a list of line ids and minutes." },
    )
    .optional(),
  customerLines: z
    .array(CustomerLineBody, { error: "Send the lines as a list." })
    .max(QUOTE_LIMITS.customerLines, {
      error: `Your customer can see at most ${QUOTE_LIMITS.customerLines} lines.`,
    }),
  expectedPriceCents: z
    .number({ error: "Send the price the screen shows." })
    .int({ error: "The price must be whole cents." })
    .min(0, { error: "The price cannot be below zero." }),
});
export type DraftBody = z.output<typeof DraftBody>;

export const NewQuoteBody = z.object({
  title: Title,
  customerId: optionalId("a customer"),
  jobTypeId: optionalId("a kind of job"),
});

export const ListQuotesQuery = z.object({
  status: z
    .enum(QUOTE_STATUSES, { error: "Use a status such as draft, sent or approved." })
    .optional(),
});
