/**
 * #4969 (item 8) — the ONE owner of a pull-to-refresh spinner.
 *
 * MINGLA-INVARIANT: I-4969-PULL-ONLY-SPINNER | issue #4969 | a RefreshControl's
 * `refreshing` is true only between a user's pull and that refresh settling;
 * a background refetch (React Query `isFetching` / `isRefetching`) never drives
 * it. Enforced by
 * `src/hooks/__tests__/issue_4969_pull_only_spinner.implementor.test.ts`.
 *
 * Why: on iOS a UIRefreshControl set to refreshing at first layout (a warm
 * cache refetching as the screen mounts) insets the scroll content by the
 * spinner's height, and React Native can leave that inset behind when
 * `refreshing` flips back, so Purchases opened with a big empty gap on top.
 *
 * `refreshing` also clears when the refresh rejects, and never updates after
 * unmount.
 */
import { useCallback, useEffect, useRef, useState } from "react";

import { runPullRefresh } from "./pullToRefreshCore";

export interface PullToRefresh {
  refreshing: boolean;
  onRefresh: () => void;
}

export function usePullToRefresh(refresh: () => Promise<unknown>): PullToRefresh {
  const [refreshing, setRefreshing] = useState(false);
  const mounted = useRef(true);
  const latest = useRef(refresh);
  latest.current = refresh;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const onRefresh = useCallback((): void => {
    void runPullRefresh(
      () => latest.current(),
      setRefreshing,
      () => mounted.current,
      (error) => {
        // The screen's own query surfaces the failure (its error state);
        // the spinner just has to stop.
        if (__DEV__) console.warn("[usePullToRefresh] refresh failed", error);
      },
    );
  }, []);
  return { refreshing, onRefresh };
}
