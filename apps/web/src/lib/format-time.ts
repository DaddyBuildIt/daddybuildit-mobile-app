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
