import type { AppState, RateInputs } from "./types";

export const DEFAULT_KINDS = ["Dining table", "Bookshelf", "Cabinet", "Small piece"];
export const DEFAULT_STAGES = ["Design", "Milling", "Joinery", "Sanding", "Finish"];

export function defaultRate(): RateInputs {
  return {
    overheadMonthly: "",
    payYear: "",
    helperYear: "",
    weeks: "48",
    hours: "40",
    billable: "50",
  };
}

export function emptyState(updatedAt: string): AppState {
  return {
    shop: {
      mode: "none",
      rate: defaultRate(),
      kinds: [...DEFAULT_KINDS],
      stages: [...DEFAULT_STAGES],
      updatedAt,
    },
    misc: { timer: null, accepted: {}, dismissed: {}, updatedAt },
    quotes: {},
    jobs: {},
    deleted: {},
  };
}
