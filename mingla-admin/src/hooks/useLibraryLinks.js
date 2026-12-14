// #4847 B3: every open list of a card's upload and share links refreshes when a link is made or stopped anywhere
// (the Library tab, the library panel, the file preview panel).
import { useEffect, useState } from "react";

const listeners = new Set();
export function linksChanged(recordId) { for (const fn of listeners) fn(recordId); }

export function useLinksTick(recordId) {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const fn = (id) => { if (!id || id === recordId) setTick((n) => n + 1); };
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  }, [recordId]);
  return [tick, () => setTick((n) => n + 1)];
}
