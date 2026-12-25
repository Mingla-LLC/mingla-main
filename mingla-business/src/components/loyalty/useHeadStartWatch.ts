/**
 * #5022 — keeps a head start's count fresh while a host watches it, then lets go.
 * Every 5 s for 2 minutes, every 30 s after that, and no more after 15 minutes.
 * It looks only while this screen is in front and the app is open. Coming back
 * looks once, then carries on with whatever is left of the 15 minutes.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { useFocusEffect } from "expo-router";

import { useRefreshOnFocus } from "../programs/useScreenLifecycle";

export const LOOK_OFTEN_MS = 5_000;
export const LOOK_SELDOM_MS = 30_000;
export const OFTEN_FOR_MS = 2 * 60_000;
export const LOOK_LIMIT_MS = 15 * 60_000;
/** A timer can fire a touch early. */
const SLACK_MS = 500;

/** What to do now. Pure, so every stage is tested. */
export function nextLook(startedAt: number, lookedAt: number, now: number): "look" | "wait" | "stop" {
  const watched = now - startedAt;
  if (watched >= LOOK_LIMIT_MS) return "stop";
  const every = watched <= OFTEN_FOR_MS ? LOOK_OFTEN_MS : LOOK_SELDOM_MS;
  return now - lookedAt >= every - SLACK_MS ? "look" : "wait";
}

/**
 * `asked` names the head start being given; null when there is none, it is
 * finished, or the last look failed.
 */
export function useHeadStartWatch(
  asked: string | null,
  refetch: (options: { cancelRefetch: boolean }) => Promise<unknown>,
): {
  stopped: boolean;
  /** Which button's check is still waiting for its answer. */
  checking: "again" | "retry" | null;
  checkAgain: () => void;
  retry: () => void;
} {
  const inFront = useRef(false);
  const lookedAt = useRef(0);
  const watch = useRef<{ asked: string; at: number } | null>(null);
  const [stoppedFor, setStoppedFor] = useState<string | null>(null);

  useFocusEffect(
    useCallback(() => {
      inFront.current = true;
      return () => {
        inFront.current = false;
      };
    }, []),
  );

  const look = useCallback((): Promise<unknown> => {
    lookedAt.current = Date.now();
    // A slow answer is waited for, never dropped for a newer question.
    return refetch({ cancelRefetch: false });
  }, [refetch]);
  useRefreshOnFocus(look);

  const stopped = asked !== null && stoppedFor === asked;
  useEffect(() => {
    if (asked === null || stopped) return;
    if (watch.current?.asked !== asked) {
      watch.current = { asked, at: Date.now() };
      lookedAt.current = Date.now();
    }
    const startedAt = watch.current.at;
    const timer = setInterval(() => {
      const next = nextLook(startedAt, lookedAt.current, Date.now());
      if (next === "stop") setStoppedFor(asked);
      else if (next === "look" && inFront.current && AppState.currentState === "active") void look();
    }, LOOK_OFTEN_MS);
    return () => clearInterval(timer);
  }, [asked, stopped, look]);

  const [checking, setChecking] = useState<"again" | "retry" | null>(null);
  const check = useCallback(
    (which: "again" | "retry") => {
      setChecking(which);
      void look().finally(() => setChecking(null));
    },
    [look],
  );
  const checkAgain = useCallback(() => {
    watch.current = null;
    setStoppedFor(null);
    check("again");
  }, [check]);
  const retry = useCallback(() => check("retry"), [check]);

  return { stopped, checking, checkAgain, retry };
}
