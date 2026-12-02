/** The three steps a member sees while one intention searches. */
export const SEARCH_STEPS = ["Planning", "Searching", "Checking fit"] as const;

/** Folds a run's stage into the index of the step in progress. */
export function searchStep(stage?: string | null) {
  if (!stage || stage === "created" || stage === "solution_planning") return 0;
  return stage === "discovery" ? 1 : 2;
}
