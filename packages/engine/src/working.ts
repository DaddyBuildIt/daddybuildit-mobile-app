/** The version of the math. Stored with every quote version. */
export const ENGINE_VERSION = "1.0.1";

/**
 * One step of the working, in plain words and numbers a shop owner can follow.
 * Example: { label: "Shop rate", formula: "($13,200.00 overhead + $55,000.00 pay) / 960 hours",
 * value: "$71.04 an hour" }.
 */
export interface WorkingStep {
  label: string;
  formula: string;
  value: string;
}

export type Working = WorkingStep[];

export function step(label: string, formula: string, value: string): WorkingStep {
  return { label, formula, value };
}
