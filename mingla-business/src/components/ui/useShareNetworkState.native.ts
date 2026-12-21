import { useNetInfoSafe } from '../../lib/netinfoSafe';

export function useShareNetworkState(): boolean {
  const state = useNetInfoSafe();
  if (state === null) {
    // #1758: this binary predates the netinfo dependency (#1719) — degrade to
    // "online" so sharing stays usable; the share flow's own transient/terminal
    // error states surface real network failures. Real offline detection
    // returns with the next native build (netinfo autolinks).
    return true;
  }
  // NetInfo's first state is unknown (isConnected null): that is not offline.
  // Only an explicit false from either field means offline.
  return state.isConnected !== false && state.isInternetReachable !== false;
}
