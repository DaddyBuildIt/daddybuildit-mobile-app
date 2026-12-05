import "server-only";
import {
  computeQuote,
  isEngineError,
  type EngineError,
  type QuoteInput,
  type QuoteResult,
} from "@benchbook/engine";
import { ApiError } from "@/server/api";
import type { StoredQuoteInput } from "@/lib/quotes";
import type { DraftBody } from "./schema";

/** The engine's input for a draft: the maker's lines plus the shop's CURRENT rate, set here. */
export function buildInput(
  body: Pick<
    DraftBody,
    "materials" | "labour" | "extras" | "marginPercent" | "finalRounding" | "depositPercent"
  > &
    Pick<Partial<DraftBody>, "lessonsApplied" | "rawMinutes">,
  shopRateCents: number,
): StoredQuoteInput {
  // Only lines still on the quote keep their mark, so a removed line leaves nothing behind.
  const ids = new Set(body.labour.map((l) => l.id));
  const lessonsApplied = Object.fromEntries(
    Object.entries(body.lessonsApplied ?? {}).filter(([id]) => ids.has(id)),
  );
  // The typed time is kept only for a line that still has its lesson mark.
  const rawMinutes = Object.fromEntries(
    Object.entries(body.rawMinutes ?? {}).filter(([id]) => id in lessonsApplied),
  );
  return {
    shopRateCents,
    materials: body.materials.map((m) => ({
      id: m.id,
      name: m.name,
      quantity: m.quantity,
      unit: m.unit as QuoteInput["materials"][number]["unit"],
      unitCostCents: m.unitCostCents,
      wastePercent: m.wastePercent,
    })),
    labour: body.labour.map((l) => ({ id: l.id, stage: l.stage, minutes: l.minutes })),
    extras: body.extras.map((e) => ({ id: e.id, name: e.name, amountCents: e.amountCents })),
    marginPercent: body.marginPercent,
    finalRounding: body.finalRounding,
    depositPercent: body.depositPercent,
    ...(Object.keys(lessonsApplied).length > 0 ? { lessonsApplied } : {}),
    ...(Object.keys(rawMinutes).length > 0 ? { rawMinutes } : {}),
  };
}

/** An engine refusal as a 400, with its plain message next to the right field (`materials.2.quantity`). */
export function engineProblem(e: EngineError): ApiError {
  // The engine names an input by its path (`materials[2].quantity`). A result that grew too big
  // names a line in words ("material line m1"); that goes under `price`.
  const path = e.field && /^[A-Za-z]+(\[\d+\]|\.[A-Za-z]+)*$/.test(e.field) ? e.field : "price";
  const field = path.replace(/\[(\d+)\]/g, ".$1");
  return new ApiError(400, "invalid", e.message, { [field]: e.message });
}

/** Runs the engine, turning its refusals into plain 400s. The only way a route prices a quote. */
export function priceQuote(input: QuoteInput): QuoteResult {
  try {
    return computeQuote(input);
  } catch (e) {
    if (isEngineError(e)) throw engineProblem(e);
    throw e;
  }
}
