/**
 * #4969 (item 9) — Explorer's "Open in maps", asked once in one place.
 *
 * Every "Open in maps" / "Directions" control calls the function this returns.
 * It goes through the shared `useMapsChooser` (I-4969-MAPS-ASK-THEN-OPEN):
 * iPhone asks Apple Maps or Google Maps (the system sheet, which presents over
 * any sheet the button sits in), Android hands the `geo:` intent to the OS
 * chooser, web opens Google Maps. The link itself is still opened by the one
 * host effect, `openMapsTarget`, with the call site's own failure toast and
 * pre-flight.
 */
import { useCallback } from "react";

// Deep paths, not the barrel (the barrel pulls the video stack into tests).
import { useMapsChooser } from "@mingla/offering-rendering/VenueMapsActions";
import type { MapsOpenTarget } from "@mingla/offering-rendering/mapsDeepLink";

import { openMapsTarget, type OpenMapsOptions } from "../utils/openMapsTarget";

export type OpenInMaps = (
  target: MapsOpenTarget | null,
  options?: Omit<OpenMapsOptions, "app">,
) => void;

export function useOpenInMaps(): OpenInMaps {
  const { requestOpen } = useMapsChooser({
    openTarget: (target, app) => openMapsTarget(target, { app }),
  });
  return useCallback<OpenInMaps>(
    (target, options) =>
      requestOpen(target, (chosen, app) => openMapsTarget(chosen, { ...options, app })),
    [requestOpen],
  );
}
