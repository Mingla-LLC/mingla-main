/**
 * #4764 F13 — browser Back steps through sign-in (code → email → choices).
 *
 * Each forward step adds a history entry that carries ONLY the step, on top of
 * the router's own state: the URL does not change, so `?next=` stays, and the
 * router's entry `id` is kept, so expo-router still finds its place in its own
 * history (a bare `pushState({step}, "", "?step=…")` loses that id and the
 * router then resets its stack, remounting this screen and losing the email).
 * The email address is never written to history or the URL.
 *
 * Web only; every function is a no-op without `window.history`.
 */
import type { WelcomeStep } from "./welcomeNotices";

export const WELCOME_STEP_KEY = "minglaWelcomeStep";

type StepState = Record<string, unknown> | null | undefined;

const browserHistory = (): History | null =>
  typeof window !== "undefined" && window.history ? window.history : null;

/** The step a history entry's state points at; anything else is the first step. */
export function stepFromHistoryState(state: unknown): WelcomeStep {
  const value = state && typeof state === "object" ? (state as Record<string, unknown>)[WELCOME_STEP_KEY] : null;
  return value === "email" || value === "code" ? value : "choices";
}

export function pushWelcomeStep(step: WelcomeStep): void {
  const history = browserHistory();
  if (!history) return;
  history.pushState({ ...((history.state as StepState) ?? {}), [WELCOME_STEP_KEY]: step }, "");
}

/**
 * expo-router rewrites the entry it lands on after a Back (`replaceState({ id })`),
 * which drops the step. Put it back once the router is done, so Forward lands
 * on the step again. Only writes when the step is missing.
 */
export function restampWelcomeStep(step: WelcomeStep): void {
  const history = browserHistory();
  if (!history || step === "choices" || stepFromHistoryState(history.state) === step) return;
  history.replaceState({ ...((history.state as StepState) ?? {}), [WELCOME_STEP_KEY]: step }, "");
}

export function popWelcomeStep(): void {
  browserHistory()?.back();
}

/**
 * A reload restarts sign-in at the first step (the email lived in memory), so
 * forget a step a previous page load left on the current entry.
 */
export function clearWelcomeStepOnLoad(): void {
  const history = browserHistory();
  if (!history || stepFromHistoryState(history.state) === "choices") return;
  const rest = { ...((history.state as Record<string, unknown>) ?? {}) };
  delete rest[WELCOME_STEP_KEY];
  history.replaceState(rest, "");
}
