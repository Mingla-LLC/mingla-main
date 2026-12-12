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

/** How many entries a step sits above the first step's own entry. */
export function welcomeStepDepth(step: WelcomeStep): number {
  return step === "code" ? 2 : step === "email" ? 1 : 0;
}

/**
 * Go back to the first step's own entry, leaving the step entries above it:
 * - after a reload on a step (the email lived in memory, so sign-in starts
 *   over, and Back from there must leave sign-in, not reopen an empty step;
 *   see takeReloadedWelcomeStep);
 * - once the code is accepted, before the signed-in redirect, so Back from
 *   home leaves instead of bouncing off the step entries back to home.
 * Returns whether it moved.
 */
export function rewindWelcomeSteps(from: WelcomeStep): boolean {
  const history = browserHistory();
  const depth = welcomeStepDepth(from);
  if (!history || depth === 0) return false;
  history.go(-depth);
  return true;
}

/**
 * The step of the entry the screen is on, kept for one purpose: a reload. The
 * router rewrites the entry it loads on (`replaceState({ id })`) before this
 * screen mounts, so the entry itself no longer says which step it was. Only
 * the step is kept (never the email); the screen clears it when it unmounts.
 */
export const WELCOME_STEP_STORAGE_KEY = "mingla.biz.welcome.step";

const sessionStore = (): Storage | null => {
  try {
    return typeof window !== "undefined" ? window.sessionStorage ?? null : null;
  } catch {
    return null;
  }
};

export function rememberWelcomeStep(step: WelcomeStep): void {
  const storage = sessionStore();
  if (!storage) return;
  try {
    if (step === "choices") storage.removeItem(WELCOME_STEP_STORAGE_KEY);
    else storage.setItem(WELCOME_STEP_STORAGE_KEY, step);
  } catch {
    // No storage: a reload on a step just starts over where it stands.
  }
}

let reloadChecked = false;

const pageWasReloaded = (): boolean => {
  try {
    const [entry] = performance.getEntriesByType("navigation") as PerformanceNavigationTiming[];
    return entry?.type === "reload";
  } catch {
    return false;
  }
};

/**
 * Once per page load: the step the page was reloaded on ("choices" for any
 * other load), and forget it. Pass the result to rewindWelcomeSteps.
 */
export function takeReloadedWelcomeStep(): WelcomeStep {
  if (reloadChecked) return "choices";
  reloadChecked = true;
  const storage = sessionStore();
  let stored: string | null = null;
  try {
    stored = storage?.getItem(WELCOME_STEP_STORAGE_KEY) ?? null;
    storage?.removeItem(WELCOME_STEP_STORAGE_KEY);
  } catch {
    stored = null;
  }
  if (!pageWasReloaded()) return "choices";
  return stored === "email" || stored === "code" ? stored : "choices";
}

/** Tests only: allow takeReloadedWelcomeStep to run again. */
export function resetReloadCheckForTests(): void {
  reloadChecked = false;
}

