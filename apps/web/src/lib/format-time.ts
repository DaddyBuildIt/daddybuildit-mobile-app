/** "Dec 5, 2026, 3:04 PM" in the shop's own time zone. */
export function formatSavedAt(iso: string, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("en-US", {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone,
    }).format(new Date(iso));
  } catch {
    return new Date(iso).toDateString();
  }
}

/**
 * The parts of "Dec 5, 2026, 3:04 PM EST". They are named one by one because
 * dateStyle and timeStyle cannot be combined with timeZoneName: asking for
 * both throws.
 */
const WITH_ZONE = {
  year: "numeric",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  timeZoneName: "short",
} as const;

/**
 * "Dec 5, 2026, 3:04 PM EST": a time with its zone named, for people who may
 * be elsewhere. A zone this device does not know is shown in UTC, still named.
 */
export function formatWithZone(iso: string, timeZone: string): string {
  const at = new Date(iso);
  const plain = (text: string) => text.replace(/[\u202f\u00a0]/g, " ");
  try {
    return plain(new Intl.DateTimeFormat("en-US", { ...WITH_ZONE, timeZone }).format(at));
  } catch {
    try {
      return plain(new Intl.DateTimeFormat("en-US", { ...WITH_ZONE, timeZone: "UTC" }).format(at));
    } catch {
      return at.toUTCString();
    }
  }
}

/** "Jan 4, 2027" in the given time zone. */
export function formatDay(iso: string, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone }).format(
      new Date(iso),
    );
  } catch {
    return new Date(iso).toDateString();
  }
}
