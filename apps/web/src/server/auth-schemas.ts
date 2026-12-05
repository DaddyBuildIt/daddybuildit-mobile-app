import "server-only";
import { z } from "zod";
import { isTimeZone } from "@/lib/time-zones";

/** Input shapes for the sign-in and first-shop routes, with plain messages. */

export const Email = z
  .string({ error: "Type your email address." })
  .trim()
  .toLowerCase()
  .pipe(
    z
      .email({ error: "That does not look like an email address. Check it and try again." })
      .max(254, { error: "That email address is too long." }),
  );

export const Code = z
  .string({ error: "Type the 6-number code from the email." })
  .transform((s) => s.replace(/\s+/g, ""))
  .pipe(z.string().regex(/^\d{6}$/, { error: "The code is 6 numbers. Check it and try again." }));

export const RequestCodeBody = z.object({ email: Email });

export const VerifyCodeBody = z.object({ email: Email, code: Code });

export const CreateShopBody = z.object({
  shopName: z
    .string({ error: "Type your shop's name." })
    .trim()
    .min(1, { error: "Type your shop's name." })
    .max(120, { error: "Keep the shop name under 120 letters." }),
  yourName: z
    .string({ error: "Type your name." })
    .trim()
    .min(1, { error: "Type your name." })
    .max(120, { error: "Keep your name under 120 letters." }),
  timeZone: z
    .string({ error: "Pick your time zone." })
    .refine(isTimeZone, { error: "Pick a time zone from the list." }),
});
