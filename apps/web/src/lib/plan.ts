/**
 * What the plan is, in words and shapes the server and the screen share.
 * No database and no server code here, so a screen can import it.
 */

export type PlanState = "free" | "limit_reached" | "subscribed";

/** The two things the limit can refuse, each with a stable code the screens send back to the Plan screen. */
export type GatedAction = "start_job" | "send_quote";

export const GATED_ACTIONS: readonly GatedAction[] = ["start_job", "send_quote"];

/** The stable error code a refused action answers with. */
export const PLAN_LIMIT_CODE = "plan_limit_reached";

/** What GET /api/v1/plan answers. */
export interface PlanSummary {
  state: PlanState;
  /** Jobs closed out so far, counted from close-outs. */
  closedJobs: number;
  /** How many closed jobs are free. */
  freeLimit: number;
  /** The monthly price in whole cents. */
  priceCents: number;
  /** False means nothing is ever refused. */
  enforced: boolean;
}

export const ACTION_LABEL: Record<GatedAction, string> = {
  start_job: "start a new job",
  send_quote: "send a quote",
};

/** The one plain message a refused action gets. */
export const PLAN_LIMIT_MESSAGE =
  "You have closed all the free jobs, so starting a new job or sending a quote needs the paid plan. Everything you have is still yours, and the work already running carries on.";

export function isGatedAction(value: unknown): value is GatedAction {
  return typeof value === "string" && (GATED_ACTIONS as readonly string[]).includes(value);
}

/** The Plan screen's address, with the action that was refused if there was one. */
export function planHref(refused?: GatedAction): string {
  return refused ? `/app/more/plan?refused=${refused}` : "/app/more/plan";
}
