// issue #4921 (addendum) — "is the cover video really playing?" for a sheet's
// sound circle. EventCoverMedia reports it through `onPlayingChange`; the circle
// shows only while it is true. It holds its last value for 300 ms before hiding,
// so a loop restart (a one-frame false) never makes the circle flicker. It
// appears at once when playing starts.

import { useCallback, useEffect, useRef, useState } from "react";

export const COVER_PLAYING_HIDE_HOLD_MS = 300;

export function useCoverPlaying(): readonly [boolean, (playing: boolean) => void] {
  const [coverPlaying, setCoverPlaying] = useState<boolean>(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clear = useCallback((): void => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const onPlayingChange = useCallback(
    (playing: boolean): void => {
      clear();
      if (playing) {
        setCoverPlaying(true);
        return;
      }
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        setCoverPlaying(false);
      }, COVER_PLAYING_HIDE_HOLD_MS);
    },
    [clear],
  );

  useEffect(() => clear, [clear]);

  return [coverPlaying, onPlayingChange] as const;
}
