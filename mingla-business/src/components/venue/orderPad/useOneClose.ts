/**
 * Issue #5022 — one close at a time. A button is switched off only once the
 * screen redraws, so two taps in the same instant would send two closes.
 */
import { useCallback, useRef } from "react";

import type { CloseVenueTabVars, useCloseVenueTab } from "../../../hooks/useVenueOrderTabs";

type Mutate = ReturnType<typeof useCloseVenueTab>["mutate"];
type OnSuccess = NonNullable<NonNullable<Parameters<Mutate>[1]>["onSuccess"]>;

export function useOneClose(
  mutate: Mutate,
): (vars: CloseVenueTabVars, options: { onSuccess: OnSuccess }) => void {
  const busy = useRef(false);
  return useCallback((vars, options) => {
    if (busy.current) return;
    busy.current = true;
    mutate(vars, { ...options, onSettled: () => { busy.current = false; } });
  }, [mutate]);
}
