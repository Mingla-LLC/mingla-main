import { useShareNetworkState } from "./useShareNetworkState";

/** #4856 H-4 — web: `navigator.onLine` (true unless the browser says offline). */
export type TurnoutNetworkState = "online" | "offline" | "unknown";

export const useTurnoutNetworkState = (): TurnoutNetworkState => (useShareNetworkState() ? "online" : "offline");
