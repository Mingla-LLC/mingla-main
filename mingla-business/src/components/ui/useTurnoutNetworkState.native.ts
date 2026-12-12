import { useNetInfoSafe } from "../../lib/netinfoSafe";

/**
 * #4856 H-4 — tri-state network signal for the turnout forecast only (the share
 * flow keeps its boolean `useShareNetworkState`). NetInfo starts at
 * `isConnected: null` and its reachability probe can fail on some networks, so
 * only an explicit `isConnected === false` counts as offline; unknown is
 * treated as online for starting a run (a real failure still lands in the
 * hook's error path).
 */
export type TurnoutNetworkState = "online" | "offline" | "unknown";

export function useTurnoutNetworkState(): TurnoutNetworkState {
  const state = useNetInfoSafe();
  if (state === null) return "unknown";
  if (state.isConnected === false) return "offline";
  if (state.isConnected === null || state.isConnected === undefined) return "unknown";
  return "online";
}
