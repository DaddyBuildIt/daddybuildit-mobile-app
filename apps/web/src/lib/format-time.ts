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

/** "Dec 5, 2026, 3:04 PM EST": a time with its zone named, for people who may be elsewhere. */
export function formatWithZone(iso: string, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("en-US", {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone,
      timeZoneName: "short",
    })
      .format(new Date(iso))
      .replace(/ /g, " ");
  } catch {
    return new Date(iso).toUTCString();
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
