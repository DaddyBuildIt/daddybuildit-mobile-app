/**
 * Which jobs the phone keeps for the timer page, with no browser APIs so every
 * branch is easy to test. Only a job that can still take time is kept (not
 * closed, not cancelled), and only its id, title and stages.
 */

export interface KeptJobShape {
  id: string;
  title: string;
  stages: string[];
}

/** More than this is not a shop's working list; the rest is left out. */
export const MAX_KEPT_JOBS = 200;
const MAX_STAGES = 50;

const isText = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.trim() !== "" && value.length <= max;

function cleanJob(raw: unknown): KeptJobShape | null {
  if (!raw || typeof raw !== "object") return null;
  const { id, title, stages } = raw as Record<string, unknown>;
  if (!isText(id, 64) || typeof title !== "string" || !Array.isArray(stages)) return null;
  const keys = stages.filter((s): s is string => isText(s, 40));
  if (keys.length === 0) return null;
  return { id, title: title.slice(0, 200), stages: [...new Set(keys)].slice(0, MAX_STAGES) };
}

/**
 * From the answer of GET /api/v1/jobs: the jobs that can take time, those in
 * progress first, then those ready to work, then those marked done. Anything
 * that does not look right is left out, never guessed.
 */
export function keepableJobs(answer: unknown): KeptJobShape[] {
  const jobs = (answer as { jobs?: unknown } | null)?.jobs;
  if (!jobs || typeof jobs !== "object") return [];
  const out: KeptJobShape[] = [];
  const seen = new Set<string>();
  for (const group of ["inProgress", "readyToWork", "done"] as const) {
    const list = (jobs as Record<string, unknown>)[group];
    if (!Array.isArray(list)) continue;
    for (const raw of list) {
      const job = cleanJob(raw);
      if (!job || seen.has(job.id)) continue;
      seen.add(job.id);
      out.push(job);
      if (out.length >= MAX_KEPT_JOBS) return out;
    }
  }
  return out;
}

/** What is read back from the phone: the same checks, so a damaged row shows nothing odd. */
export function cleanKeptJobs(raw: unknown): KeptJobShape[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((r) => {
    const job = cleanJob(r);
    return job ? [job] : [];
  });
}

/**
 * Does a call that worked change which jobs the phone should keep? Starting a
 * job, changing its state (status) and closing it out do, and so does
 * settling a quote by hand (it can approve a change to a job, which moves the
 * job to the new version's stages). Nothing else here changes the list
 * (money, photos and entries leave a job's stages alone, and so does writing
 * or dropping a change that the customer has not approved).
 */
export function changesKeptJobs(method: string, path: string): boolean {
  if (method !== "POST") return false;
  const clean = path.split("?")[0]!.replace(/\/+$/, "");
  return (
    clean === "/api/v1/jobs" ||
    /^\/api\/v1\/jobs\/[^/]+\/(status|close-out)$/.test(clean) ||
    // Settling a quote by hand can approve a change, which moves its job to new stages.
    /^\/api\/v1\/quotes\/[^/]+\/close$/.test(clean)
  );
}
