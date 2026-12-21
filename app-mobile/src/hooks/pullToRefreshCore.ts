/**
 * #4969 (item 8) — the pure core of `usePullToRefresh` (import-free so the
 * Deno unit lane runs it). A pull turns the spinner on; the refresh settling
 * (resolve OR reject, or a synchronous throw) turns it off; nothing is
 * written after unmount. Nothing else can turn it on.
 */
export function runPullRefresh(
  refresh: () => Promise<unknown>,
  setRefreshing: (value: boolean) => void,
  isMounted: () => boolean,
  onError: (error: unknown) => void,
): Promise<void> {
  setRefreshing(true);
  let pending: Promise<unknown>;
  try {
    pending = Promise.resolve(refresh());
  } catch (error) {
    pending = Promise.reject(error);
  }
  return pending
    .then(
      () => undefined,
      (error: unknown) => {
        onError(error);
      },
    )
    .finally(() => {
      if (isMounted()) setRefreshing(false);
    });
}
