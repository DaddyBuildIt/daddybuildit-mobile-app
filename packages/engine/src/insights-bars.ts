import { EngineError } from "./errors";
import { requireArray, roundDiv } from "./numbers";

/**
 * How wide to draw each bar of a simple bar list, as a whole percent from 0 to
 * 100 of the widest one. The sign is ignored (the figure is shown in text, with
 * its sign). A value that is not zero never draws narrower than 2 so it can be
 * seen. Works on whole cents or minutes, or on hours to 3 places. Draw widths
 * only: the figure shown is never rounded from this.
 */
export function scaleBars(values: number[]): number[] {
  const list = requireArray(values, "values").map((v, i) => {
    if (typeof v !== "number" || !Number.isFinite(v)) {
      throw new EngineError("NOT_A_NUMBER", `values[${i}] must be a number.`, `values[${i}]`);
    }
    return BigInt(Math.round(Math.abs(v) * 1000));
  });
  const widest = list.reduce((a, b) => (b > a ? b : a), 0n);
  if (widest === 0n) return list.map(() => 0);
  return list.map((v) => {
    if (v === 0n) return 0;
    const w = Number(roundDiv(v * 100n, widest));
    return w < 2 ? 2 : w;
  });
}
