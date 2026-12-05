let counter = 0;

/** A short id of lowercase letters and digits: safe in a web address and a database path. */
export function newId(prefix: string): string {
  counter += 1;
  const rand = Math.random().toString(36).slice(2, 6);
  return `${prefix}${Date.now().toString(36)}${counter.toString(36)}${rand}`;
}

export function isId(value: unknown): value is string {
  return typeof value === "string" && /^[a-z][a-z0-9]{1,60}$/.test(value);
}

export function deepClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Today as yyyy-mm-dd in the phone's own time. */
export function todayText(now: Date = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** Hours and minutes in plain words: "2 h 5 min". */
export function describeSeconds(seconds: number): string {
  const total = Math.max(0, Math.round(seconds / 60));
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h === 0) return `${m} min`;
  return `${h} h ${m} min`;
}

/** A clock for a running timer: 1:02:03. */
export function clockText(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
}

/** Seconds as the engine's minutes (3 places at most). */
export function secondsToMinutes(seconds: number): number {
  return Math.round((seconds / 60) * 1000) / 1000;
}

/** Hours to 3 places, for the job check. */
export function secondsToHours(seconds: number): number {
  return Math.round((seconds / 3600) * 1000) / 1000;
}

/** A multiplier in plain words: 1.4, 1.18. */
export function plainMultiplier(value: number): string {
  return String(Number(value.toFixed(2)));
}

export function formatWhen(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export function formatDay(day: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return day;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}
