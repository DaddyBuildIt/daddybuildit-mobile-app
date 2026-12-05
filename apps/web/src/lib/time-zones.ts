/**
 * Time zones the runtime knows (IANA names such as America/New_York), plus
 * UTC. The shop's time zone must be one of these; the database checks again
 * that Postgres knows it.
 */
export function timeZones(): string[] {
  const list = Intl.supportedValuesOf("timeZone");
  return list.includes("UTC") ? list : [...list, "UTC"];
}

let known: Set<string> | undefined;

export function isTimeZone(value: string): boolean {
  known ??= new Set(timeZones());
  return known.has(value);
}

/** "America/New_York" as "America / New York", for a picker. */
export function timeZoneLabel(zone: string): string {
  return zone.replace(/_/g, " ").replace(/\//g, " / ");
}
