/**
 * #4888 — loads the Host realtime feeds (./hostRealtime) on first use, so the
 * orders feed and stripe-status channel code stay out of the eager web bundle.
 * Calls run in the order they were made, once the chunk has loaded.
 */
import type * as HostRealtime from "./hostRealtime";

type Realtime = typeof HostRealtime;

let loading: Promise<Realtime> | null = null;

/** `failed` runs instead when the chunk could not be loaded. */
export const withHostRealtime = (run: (rt: Realtime) => void, failed?: () => void): void => {
  loading ??= import("./hostRealtime").catch((error: unknown) => {
    loading = null; // a failed chunk load is retried by the next caller
    throw error;
  });
  loading.then(run, failed ?? (() => undefined));
};

/** Joins a feed once loaded; the returned leave works before or after that. */
export const joinHostRealtime = (join: (rt: Realtime) => () => void): (() => void) => {
  let left = false;
  let leave: (() => void) | undefined;
  withHostRealtime((rt) => {
    if (!left) leave = join(rt);
  });
  return () => {
    left = true;
    leave?.();
  };
};
