/**
 * #4764 F13 (PR review) — one owner for the order of "take the sign-in steps
 * out of history" and "go to the signed-in page".
 *
 * Supabase can report the new session before `verifyOtp` resolves, so the
 * routes that redirect a signed-in user (`/auth`, `/`) could replace the code
 * entry before or during the rewind; the rewind then lands on an older sign-in
 * entry and the destination is lost. The sign-in screen holds the redirect
 * from the moment a code is being checked until the browser has landed on the
 * first step's entry; the routes wait while it is held.
 *
 * Web only in practice (native has no step entries); a no-op elsewhere.
 */
import { useSyncExternalStore } from "react";

/** If the browser never reports the move (it always should), let go anyway. */
export const REWIND_SETTLE_FALLBACK_MS = 1000;

let holds = 0;
const listeners = new Set<() => void>();
const notify = (): void => {
  for (const listener of [...listeners]) listener();
};

/** Holds the signed-in redirect; the returned release is safe to call twice. */
export function holdSignedInRedirect(): () => void {
  holds += 1;
  notify();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    holds -= 1;
    notify();
  };
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const ready = (): boolean => holds === 0;

/** For the routes: false while the sign-in screen holds the redirect. */
export function useSignedInRedirectReady(): boolean {
  return useSyncExternalStore(subscribe, ready, ready);
}

/**
 * Releases once the browser has landed after `history.go`: on the next
 * popstate (one task later, so the router has taken the move in first), or
 * after REWIND_SETTLE_FALLBACK_MS.
 */
export function releaseAfterHistoryMove(release: () => void): void {
  if (typeof window === "undefined") {
    release();
    return;
  }
  let timer: ReturnType<typeof setTimeout> | null = null;
  const landed = (): void => {
    window.removeEventListener("popstate", landed);
    if (timer !== null) clearTimeout(timer);
    setTimeout(release, 0);
  };
  window.addEventListener("popstate", landed);
  timer = setTimeout(landed, REWIND_SETTLE_FALLBACK_MS);
}

export function resetSignedInRedirectHoldForTests(): void {
  holds = 0;
  notify();
}
