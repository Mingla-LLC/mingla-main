import { useCallback, useState } from "react";

/**
 * State that belongs to one thing (an open order, an open booking): it starts
 * again when the owner's id changes or goes away, and keeps its value while a
 * refresh hands over the same id. The reset happens during render, not in an
 * effect, so nothing is ever drawn, or tapped, with the last owner's value; a
 * setter kept from the last owner does nothing.
 */
export function useStateFor<T>(owner: string | null, initial: T): [T, (value: T) => void] {
  const [held, setHeld] = useState({ owner, value: initial });
  if (held.owner !== owner) setHeld({ owner, value: initial });
  const set = useCallback(
    (value: T): void => setHeld((now) => (owner !== null && now.owner === owner ? { owner, value } : now)),
    [owner],
  );
  return [held.owner === owner ? held.value : initial, set];
}
