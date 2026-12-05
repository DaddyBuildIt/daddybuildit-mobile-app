import { formatCents } from "../calc";
import type { Job, Quote } from "../types";
import { formatDay, formatWhen } from "../util";

export function signed(cents: number): string {
  return `${cents > 0 ? "+" : ""}${formatCents(cents)}`;
}

/** Minutes as "2 h 5 min". */
export function minutesText(minutes: number): string {
  const total = Math.round(minutes);
  const sign = total < 0 ? "-" : "";
  const a = Math.abs(total);
  const h = Math.floor(a / 60);
  const m = a % 60;
  return h === 0 ? `${sign}${m} min` : `${sign}${h} h ${m} min`;
}

export function quoteStatus(q: Quote): string {
  if (q.draft) return q.versions.length > 0 ? `Draft of version ${q.versions.length + 1}` : "Draft";
  if (q.jobId) return "Job started";
  if (q.approvedAt) return `Approved ${formatDay(q.approvedAt.slice(0, 10))}`;
  if (q.lostAt) return "The customer said no";
  const last = q.versions[q.versions.length - 1];
  return last ? `Locked, version ${last.n}` : "Draft";
}

export function quotePrice(q: Quote): string | null {
  const last = q.versions[q.versions.length - 1];
  return last ? formatCents(last.result.priceCents) : null;
}

export function jobStages(job: Job, shopStages: string[]): string[] {
  const out = job.quotedStages.map((s) => s.stage);
  for (const s of shopStages) if (!out.includes(s)) out.push(s);
  for (const e of job.entries) if (!out.includes(e.stage)) out.push(e.stage);
  return out;
}

export { formatDay, formatWhen };

/** Which input a field name from an error belongs to. */
export function rateFieldKey(field: string | undefined): string | undefined {
  switch (field) {
    case "weeksPerYear":
      return "weeks";
    case "hoursPerWeek":
      return "hours";
    case "billablePercent":
      return "billable";
    case "payWantedYearCents":
      return "payYear";
    case "helperWagesYearCents":
      return "helperYear";
    case "overheadLines[0].monthlyCents":
      return "overheadMonthly";
    default:
      return field;
  }
}
