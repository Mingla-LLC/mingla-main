import { useEffect, useState } from "react";

/** #4856 H-4 — web: `navigator.onLine` (true unless the browser says offline). */
export type TurnoutNetworkState = "online" | "offline" | "unknown";

export function useTurnoutNetworkState(): TurnoutNetworkState {
  const [online, setOnline] = useState(() => globalThis.navigator?.onLine !== false);
  useEffect(() => {
    const handleOnline = (): void => setOnline(true);
    const handleOffline = (): void => setOnline(false);
    globalThis.addEventListener?.("online", handleOnline);
    globalThis.addEventListener?.("offline", handleOffline);
    return () => {
      globalThis.removeEventListener?.("online", handleOnline);
      globalThis.removeEventListener?.("offline", handleOffline);
    };
  }, []);
  return online ? "online" : "offline";
}
