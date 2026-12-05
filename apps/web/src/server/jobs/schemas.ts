import "server-only";
import { z } from "zod";
import { isRealDay } from "@/lib/jobs";

/** Input rules for expenses, shared by the create and change routes. */

const MAX_EXPENSE_CENTS = 100_000_000_000; // $1,000,000,000.00, the engine's limit

export const ExpenseKindField = z.enum(["material", "extra"], {
  error: "Pick material or extra.",
});

export const ExpenseName = z
  .string({ error: "Say what it was for." })
  .trim()
  .min(1, { error: "Say what it was for." })
  .max(200, { error: "Keep the name under 200 letters." });

export const ExpenseAmount = z
  .number({ error: "Type what it cost." })
  .int({ error: "The amount must be whole cents." })
  .min(1, { error: "Type an amount more than $0.00." })
  .max(MAX_EXPENSE_CENTS, { error: "That amount is too large. Check the number." });

export const ExpenseDay = z
  .string({ error: "Pick the day it was bought." })
  .refine(isRealDay, { error: "Pick the day it was bought." })
  .refine((d) => d >= "2000-01-01" && d <= "2100-12-31", {
    error: "Pick a day between the years 2000 and 2100.",
  });

export const ReceiptId = z.uuid({ error: "That receipt photo is not right. Add it again." });
