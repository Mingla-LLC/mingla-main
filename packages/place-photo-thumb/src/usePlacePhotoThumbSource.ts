import { useCallback, useMemo, useState } from "react";
import {
  pickPlacePhotoUri,
  resolvePlacePhotoThumbSource,
  shouldRetryWithOriginal,
} from "./index.ts";

/**
 * Thumb-first source for a small image, with one retry on the original.
 *
 * `uri` is null when there is no usable URL (render a placeholder). Call
 * `onError` from the image's error event: the first failure of a thumb swaps to
 * the original; any later failure returns false so the caller can show its own
 * placeholder. The original is never retried, so there is no loop.
 */
export function usePlacePhotoThumbSource(url: string | null | undefined): {
  uri: string | null;
  /** Returns true when it swapped to the original (the caller has nothing to do). */
  onError: () => boolean;
} {
  const source = useMemo(() => resolvePlacePhotoThumbSource(url), [url]);
  // Remember WHICH url failed so a recycled row with a new url starts on its thumb.
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const thumbFailed = failedUrl !== null && failedUrl === (url ?? null);

  const onError = useCallback((): boolean => {
    if (!shouldRetryWithOriginal(source, thumbFailed)) return false;
    setFailedUrl(url ?? null);
    return true;
  }, [source, thumbFailed, url]);

  return { uri: pickPlacePhotoUri(source, thumbFailed), onError };
}
