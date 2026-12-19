import { useMemo } from "react";
import { placePhotoThumbUri } from "./index.ts";

/**
 * The thumb uri for a small image (null when there is no usable URL). Thumb only: no alternate request on
 * error, so the caller keeps its normal image error state.
 */
export function usePlacePhotoThumbSource(url: string | null | undefined): { uri: string | null } {
  return useMemo(() => ({ uri: placePhotoThumbUri(url) }), [url]);
}
