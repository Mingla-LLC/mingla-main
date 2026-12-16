// issue #4921 — the native cover video's play / pause / retry brain.
//
// Import-free on purpose (I-MOR-0827-PACKAGE-ISOLATION): EventCoverNativeVideo
// owns the expo-video player and the React effects; THIS file owns the decisions,
// so they can be proven with a fake player and fake timers.
//
// What it guarantees:
//  - Source-defer (META-ORCH-1270): the source is attached to the player only the
//    first time the cover is meant to play. Pausing never releases it; coming
//    back plays from the same frame with NO second replaceAsync.
//  - One quiet retry: the first failure of an attempt (a `statusChange:error` or a
//    non-disposed `replaceAsync` rejection) waits COVER_VIDEO_RETRY_DELAY_MS, then
//    re-sets the source on the SAME player. A second signal for the same attempt
//    is ignored (attempt token), so a duplicate error never uses up the retry.
//    The failure after the retry is final: `onFinalFailure`.
//  - A released player or an unmounted component never retries.
//  - `onPlayingChange(false)` fires on a failure, during the retry wait, on a
//    final failure and on dispose; `true` only passes through while healthy.

import {
  COVER_VIDEO_RETRY_DELAY_MS,
  type CoverVideoSource,
  nextCoverVideoFailureStep,
} from "./coverVideoCache.ts";

/** The player methods the controller needs. expo-video's VideoPlayer has all three. */
export interface CoverVideoPlayerLike {
  play(): void;
  pause(): void;
  replaceAsync(source: CoverVideoSource): Promise<unknown>;
}

export const isDisposedNativeVideoPlayerError = (error: unknown): boolean => {
  const message = error instanceof Error ? error.message : String(error);
  return (
    message.includes("NativeSharedObjectNotFoundException") ||
    message.includes("Unable to find the native shared object")
  );
};

// A call on a player whose native object is already gone is not an error.
export const callNativeVideoPlayer = (action: () => void): void => {
  try {
    action();
  } catch (error) {
    if (!isDisposedNativeVideoPlayerError(error)) throw error;
  }
};

export interface CoverVideoControllerOptions {
  player: CoverVideoPlayerLike;
  /** The source to attach (read at attach time, so a hook update is honoured). */
  getSource: () => CoverVideoSource;
  /** True once an in-app restart released the player (#2107). Never touch it then. */
  isReleased: () => boolean;
  /** Called once, when the retry is spent and the video failed again. */
  onFinalFailure: (info: { retryCount: number }) => void;
  onPlayingChange?: (playing: boolean) => void;
  setTimer?: (callback: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

export interface CoverVideoController {
  /** The cover should play (true) or hold its frame (false). */
  setShouldPlay(shouldPlay: boolean): void;
  /** expo-video `statusChange` payload.status === "readyToPlay". */
  handleReadyToPlay(): void;
  /** expo-video `statusChange` payload.status === "error". */
  handleStatusError(): void;
  /** expo-video `playingChange` payload.isPlaying. */
  handlePlayingChange(isPlaying: boolean): void;
  /** Unmount (or a new url): stop the timer, report not playing, ignore later calls. */
  dispose(): void;
}

export function createCoverVideoController(
  options: CoverVideoControllerOptions,
): CoverVideoController {
  const {
    player,
    getSource,
    isReleased,
    onFinalFailure,
    onPlayingChange,
    setTimer = (callback, ms) => setTimeout(callback, ms),
    clearTimer = (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  } = options;

  let shouldPlay = false;
  let sourced = false;
  let mounted = true;
  let finalFailed = false;
  let retriesUsed = 0;
  // The attempt token: bumped on every attach; an outcome that carries an old
  // token (or a second signal for the same attempt) is ignored.
  let attempt = 0;
  let attemptFailed = false;
  let timer: unknown = null;

  const usable = (): boolean => mounted && !finalFailed && !isReleased();

  const reportPlaying = (playing: boolean): void => {
    onPlayingChange?.(playing);
  };

  const handleFailure = (): void => {
    if (!mounted || finalFailed || attemptFailed) return;
    const step = nextCoverVideoFailureStep({
      retriesUsed,
      released: isReleased(),
      mounted,
    });
    if (step === "ignore") return;
    attemptFailed = true;
    reportPlaying(false);
    if (step === "give_up") {
      finalFailed = true;
      onFinalFailure({ retryCount: retriesUsed });
      return;
    }
    retriesUsed += 1;
    timer = setTimer(() => {
      timer = null;
      if (!usable()) return;
      if (shouldPlay) {
        attach();
        return;
      }
      // Not meant to play right now: the next real play attaches a fresh source.
      sourced = false;
      attemptFailed = false;
    }, COVER_VIDEO_RETRY_DELAY_MS);
  };

  const attach = (): void => {
    sourced = true;
    attemptFailed = false;
    attempt += 1;
    const token = attempt;
    let pending: Promise<unknown>;
    try {
      pending = player.replaceAsync(getSource());
    } catch (error) {
      if (!isDisposedNativeVideoPlayerError(error)) handleFailure();
      return;
    }
    pending
      .then(() => {
        if (token !== attempt || !usable() || !shouldPlay) return;
        callNativeVideoPlayer(() => player.play());
      })
      .catch((error: unknown) => {
        if (isDisposedNativeVideoPlayerError(error)) return;
        if (token !== attempt) return;
        handleFailure();
      });
  };

  return {
    setShouldPlay(next: boolean): void {
      shouldPlay = next;
      if (!usable()) return;
      // Waiting out the retry delay: the timer decides, not the caller.
      if (timer !== null) return;
      if (next) {
        if (sourced) callNativeVideoPlayer(() => player.play());
        else attach();
        return;
      }
      if (sourced) callNativeVideoPlayer(() => player.pause());
    },
    handleReadyToPlay(): void {
      if (!usable() || !shouldPlay || timer !== null) return;
      callNativeVideoPlayer(() => player.play());
    },
    handleStatusError(): void {
      handleFailure();
    },
    handlePlayingChange(isPlaying: boolean): void {
      if (!mounted) return;
      if (isPlaying && (timer !== null || attemptFailed || finalFailed)) return;
      reportPlaying(isPlaying);
    },
    dispose(): void {
      if (!mounted) return;
      mounted = false;
      if (timer !== null) {
        clearTimer(timer);
        timer = null;
      }
      reportPlaying(false);
    },
  };
}
