/**
 * Kinds of job (job types) and their stages: the rules and wording shared by
 * the screen and the server. Stage keys are the plain words a maker types.
 */

export const NAME_MAX = 80;
export const STAGE_KEY_MAX = 40;
export const STAGES_MAX = 30;

/** What a new kind starts with. */
export const DEFAULT_STAGES = ["Design", "Milling", "Joinery", "Sanding", "Finish", "Install"];

/** One tap each on an empty list. */
export const STARTER_KINDS: { name: string; stages: string[] }[] = [
  {
    name: "Dining table",
    stages: ["Design", "Milling", "Joinery", "Sanding", "Finish", "Delivery"],
  },
  { name: "Cutting board", stages: ["Milling", "Glue up", "Sanding", "Finish"] },
  { name: "Built-in cabinet", stages: DEFAULT_STAGES },
  { name: "Bookshelf", stages: DEFAULT_STAGES },
];

/** A kind of job, as the API sends it. */
export interface JobTypeView {
  id: string;
  name: string;
  stages: string[];
  /** Set by suggestions later; this API never changes it. */
  stageMultipliers: Record<string, number>;
  archived: boolean;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export function nameProblem(name: string): string | undefined {
  const t = name.trim();
  if (t === "") return "Give this kind of job a name.";
  if (t.length > NAME_MAX) return `Keep the name to ${NAME_MAX} characters or fewer.`;
  return undefined;
}

/**
 * What is wrong with each stage, by position (undefined when it is fine).
 * Empty, too long, only digits (the engine would reorder those), and a
 * repeat of an earlier stage ignoring case.
 */
export function stageProblems(stages: readonly string[]): (string | undefined)[] {
  const seen = new Set<string>();
  return stages.map((raw) => {
    const key = raw.trim();
    if (key === "") return "Give this stage a name.";
    if (key.length > STAGE_KEY_MAX)
      return `Keep a stage name to ${STAGE_KEY_MAX} characters or fewer.`;
    if (/^\d+$/.test(key)) return "A stage name cannot be only a number. Add a word, like Step 2.";
    const folded = key.toLowerCase();
    if (seen.has(folded)) {
      return "You already have a stage called that. Each stage needs its own name.";
    }
    seen.add(folded);
    return undefined;
  });
}

export const tooManyStages = (count: number): string | undefined =>
  count > STAGES_MAX ? `A kind of job can have at most ${STAGES_MAX} stages.` : undefined;
