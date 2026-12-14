// Optional, public selection from the pricing page. Never store the query string itself.
const KEY = "overmark:plan";
export function rememberPlan(plan: string | null) {
  if (plan !== "studio" && plan !== "agency") return;
  try {
    sessionStorage.setItem(KEY, plan);
  } catch {
    /* Storage may be disabled. */
  }
}
export function clearPlanHint() {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    /* Storage may be disabled. */
  }
}
export function planHint() {
  try {
    return sessionStorage.getItem(KEY) === "agency" ? "agency" : "studio";
  } catch {
    return "studio";
  }
}
