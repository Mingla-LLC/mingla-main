/**
 * #4599 — the Ari turn header (design contract §1.1 slots A + B, §1.2, §5.2,
 * §5.3). Replaces the boxed `AriActivity` callout and the second orb that used
 * to sit on the answer bubble.
 *
 * ONE orb per turn. The header is mounted by the turn (keyed by its client
 * turn id) at `sending` and stays mounted through working, streaming and done,
 * so the orb never remounts when the local stream draft is replaced by the
 * committed answer.
 *
 *   working   finished steps ABOVE the header (max 2 + "+N earlier"), live
 *             step label with a rise/fade swap, quiet line after 5 s with no
 *             event, seconds counter after 10 s, long-wait card 15 s after the
 *             last event, "No word from Ari yet" after 20 s, "No reply from
 *             Ari" at 45 s (the message is kept).
 *   streaming the step list folds; the header reads "Checked N things · Ns ›"
 *             (tappable, opens the trail detail) or "Answered in Ns".
 *   stopped   before any text: "Stopped. Nothing was changed." + Ask again /
 *             Ask something else. During text the body keeps its own
 *             "You stopped this answer · Continue" row.
 *
 * The pace choreography from #4637 (each real step dwells ≥ 1.2 s, the queue
 * drains before the answer is revealed) is preserved exactly: it moved here
 * from `AriActivity` unchanged.
 */

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AccessibilityInfo,
  Animated,
  Easing,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { Check, ChevronRight, Pencil, X } from "lucide-react-native";

import {
  ariThread,
  color,
  durations,
  materials,
  radius,
  space,
  type,
} from "../../constants/designSystem";
import type { AriActiveTurn } from "../../hooks/useAgentChat";
import { useReducedMotionNative } from "../../hooks/useReducedMotionNative";
import type {
  AriWorkTrailFixV1,
  AriWorkTrailV1,
} from "../../services/agentChatService";
import type { AriActivityEvent } from "../../services/ariTurnService";
import { captureAriTurnOutcome } from "../../services/ariPolishAnalytics";
import {
  ariActivityQueueDrainDelay,
  ariActivityTransitionDelay,
  nextAriActivityEvent,
} from "../../services/ariPaceChoreography";
import { AriOrb, type AriOrbState } from "./AriOrb";
import { ariWaitLabel } from "./ariWaitLabel";
import { ariOneAnswerTokens, useAriTheme, type AriTheme } from "./ariTheme";
import {
  ARI_TURN_COPY,
  ariElapsedSeconds,
  ariFinishedSteps,
  ariStepIsCounted,
  ariStepIsFixing,
  ariStepIsLookup,
  ariStepLabel,
  ariTrailAccessibilityLabel,
  ariTrailFixCounts,
  ariTrailSegments,
  ariVisibleStepRows,
  ariWaitPhase,
  type AriStepRow,
  type AriTrailFixCounts,
  type AriTrailSegment,
} from "./ariTurnModel";

const ICON_SIZE = 14;
const DONE_SETTLE_MS = 400;
const ANNOUNCE_DEBOUNCE_MS = 1_500;
const CLOCK_TICK_MS = 1_000;
const ACTION_HIT_SLOP = { top: 4, bottom: 4, left: 4, right: 4 } as const;
/** The 28 px trail line reaches the 44 px target (§7). */
const TRAIL_HIT_SLOP = { top: 8, bottom: 8, left: 4, right: 4 } as const;
/** #4599 trail motion (design motion table). */
const TRAIL_ROW_STAGGER_MS = 40;
const TRAIL_STAGGER_MAX_ROWS = 4;
const TRAIL_OPEN_MS = durations.normal;
const TRAIL_CLOSE_MS = durations.exit;
/** easings.out / easings.in, built when used (some react-native test doubles
 *  carry no Easing at module load). */
const easeOut = (): ((t: number) => number) => Easing.bezier(0.33, 1, 0.68, 1);
const easeIn = (): ((t: number) => number) => Easing.bezier(0.32, 0, 0.67, 0);
const USE_NATIVE_DRIVER = Platform.OS !== "web";

export interface AriTurnHeaderProps {
  /** The live turn when this turn is the one Ari is working on, else null. */
  live: AriActiveTurn | null;
  /** First words have arrived (streamed draft or committed answer). */
  hasText: boolean;
  /** The answer is still streaming in. */
  streaming: boolean;
  /** The committed answer's durable trail, when it has one. */
  persistedTrail: AriWorkTrailV1 | null;
  /** Send → answer, for a committed answer read from history. */
  persistedElapsedMs: number | null;
  surface?: "main" | "website";
  onStop?: (clientTurnId: string) => Promise<void> | void;
  onRetry?: (clientTurnId: string) => Promise<unknown> | void;
  /** Re-check a quiet turn without cancelling it on the server. */
  onCheckAgain?: () => Promise<void> | void;
  onPlaybackComplete?: (clientTurnId: string) => void;
  onAskSomethingElse?: () => void;
}

/** #4637 pace choreography, moved verbatim from the retired AriActivity. */
function useActivityPlayback(
  live: AriActiveTurn | null,
  onPlaybackComplete: ((clientTurnId: string) => void) | undefined,
): { ordered: AriActivityEvent[]; displayed: AriActivityEvent | null } {
  const turnEvents = live?.events;
  const turnEvent = live?.event ?? null;
  const ordered = useMemo(
    () =>
      turnEvents?.length
        ? [...turnEvents].sort((left, right) => left.sequence - right.sequence)
        : turnEvent
          ? [turnEvent]
          : [],
    [turnEvent, turnEvents],
  );
  const [displayed, setDisplayed] = useState<AriActivityEvent | null>(
    ordered[0] ?? null,
  );
  const clientTurnId = live?.clientTurnId ?? null;
  const displayedTurnId = useRef(clientTurnId);
  const displayedAt = useRef(Date.now());
  const playbackCompleted = useRef(false);
  useEffect(() => {
    if (displayedTurnId.current !== clientTurnId) {
      displayedTurnId.current = clientTurnId;
      displayedAt.current = Date.now();
      playbackCompleted.current = false;
      setDisplayed(ordered[0] ?? null);
      return undefined;
    }
    if (!displayed) {
      displayedAt.current = Date.now();
      setDisplayed(ordered[0] ?? null);
      return undefined;
    }
    const nextEvent = nextAriActivityEvent(ordered, displayed);
    if (!nextEvent) return undefined;
    const delay = ariActivityTransitionDelay({
      current: displayed,
      next: nextEvent,
      currentShownAtMs: displayedAt.current,
      nowMs: Date.now(),
      sameTurn: true,
    });
    const apply = (): void => {
      displayedAt.current = Date.now();
      setDisplayed(nextEvent);
    };
    if (delay === 0) {
      apply();
      return undefined;
    }
    const timer = setTimeout(apply, delay);
    return () => clearTimeout(timer);
  }, [clientTurnId, displayed, ordered]);
  const presentationTerminal = live?.presentationTerminal === true;
  useEffect(() => {
    if (!clientTurnId || !presentationTerminal || playbackCompleted.current) {
      return undefined;
    }
    if (nextAriActivityEvent(ordered, displayed)) return undefined;
    const delay = ariActivityQueueDrainDelay({
      current: displayed,
      currentShownAtMs: displayedAt.current,
      nowMs: Date.now(),
      terminal: true,
    });
    const complete = (): void => {
      if (playbackCompleted.current) return;
      playbackCompleted.current = true;
      onPlaybackComplete?.(clientTurnId);
    };
    if (!delay) {
      complete();
      return undefined;
    }
    const timer = setTimeout(complete, delay);
    return () => clearTimeout(timer);
  }, [
    clientTurnId,
    displayed,
    onPlaybackComplete,
    ordered,
    presentationTerminal,
  ]);
  return { ordered, displayed };
}

/** §5.2 label swap: the new label rises in (reduced motion: crossfade). */
const SwapLabel: React.FC<{
  text: string;
  style: object;
  reduced: boolean;
  numberOfLines?: number;
}> = ({ text, style, reduced, numberOfLines = 1 }) => {
  const progress = useRef(new Animated.Value(1)).current;
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    progress.setValue(0);
    Animated.timing(progress, {
      toValue: 1,
      duration: reduced ? durations.fast : durations.normal,
      useNativeDriver: Platform.OS !== "web",
    }).start();
  }, [progress, reduced, text]);
  const translateY = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [reduced ? 0 : 6, 0],
  });
  return (
    <Animated.Text
      style={[style, { opacity: progress, transform: [{ translateY }] }]}
      numberOfLines={numberOfLines}
    >
      {text}
    </Animated.Text>
  );
};

type TrailRow =
  | { kind: "step"; id: string; label: string; failed: boolean }
  | { kind: "fix"; id: string; label: string };

/**
 * #4599 — the trail detail opens with its rows rising in (opacity, translateY
 * −4 → 0, 40 ms stagger over at most 4 rows, 200 ms out) and closes in 180 ms
 * with no stagger. Reduced motion: one 120 ms fade. It stays mounted while it
 * closes, then unmounts.
 */
const TrailDetail: React.FC<{
  open: boolean;
  reduced: boolean;
  rows: TrailRow[];
  theme: AriTheme;
}> = ({ open, reduced, rows, theme }) => {
  const progress = useRef(new Animated.Value(0)).current;
  const [mounted, setMounted] = useState(open);
  const [closing, setClosing] = useState(false);
  const staggerSteps = Math.min(rows.length, TRAIL_STAGGER_MAX_ROWS) - 1;
  const openTotal =
    TRAIL_OPEN_MS +
    (reduced ? 0 : TRAIL_ROW_STAGGER_MS * Math.max(0, staggerSteps));
  useEffect(() => {
    if (open) {
      setMounted(true);
      setClosing(false);
      Animated.timing(progress, {
        toValue: 1,
        duration: reduced ? durations.fast : openTotal,
        easing: Easing.linear,
        useNativeDriver: USE_NATIVE_DRIVER,
      }).start();
      return undefined;
    }
    setClosing(true);
    const animation = Animated.timing(progress, {
      toValue: 0,
      duration: reduced ? durations.fast : TRAIL_CLOSE_MS,
      easing: reduced ? Easing.linear : easeIn(),
      useNativeDriver: USE_NATIVE_DRIVER,
    });
    animation.start(({ finished }) => {
      if (finished) setMounted(false);
    });
    return () => animation.stop();
  }, [open, openTotal, progress, reduced]);
  if (!mounted) return null;
  const rowMotion = (index: number): object => {
    if (reduced) return { opacity: progress };
    if (closing) {
      return {
        opacity: progress,
        transform: [
          {
            translateY: progress.interpolate({
              inputRange: [0, 1],
              outputRange: [-4, 0],
            }),
          },
        ],
      };
    }
    const start =
      (Math.min(index, TRAIL_STAGGER_MAX_ROWS - 1) * TRAIL_ROW_STAGGER_MS) /
      openTotal;
    const end = Math.min(1, start + TRAIL_OPEN_MS / openTotal);
    const range = {
      inputRange: [start, end],
      extrapolate: "clamp" as const,
      easing: easeOut(),
    };
    return {
      opacity: progress.interpolate({ ...range, outputRange: [0, 1] }),
      transform: [
        {
          translateY: progress.interpolate({ ...range, outputRange: [-4, 0] }),
        },
      ],
    };
  };
  return (
    <View style={[styles.trailDetail, { borderLeftColor: theme.line }]}>
      {rows.map((row, index) => (
        <Animated.View
          key={row.id}
          style={[styles.stepRowDetail, rowMotion(index)]}
        >
          {row.kind === "fix" ? (
            <Pencil
              size={ariOneAnswerTokens.fixIcon}
              color={theme.fixText}
              strokeWidth={2.2}
            />
          ) : row.failed ? (
            <X size={ICON_SIZE} color={theme.text3} strokeWidth={2.25} />
          ) : (
            <Check size={ICON_SIZE} color={theme.text3} strokeWidth={2.25} />
          )}
          <Text
            style={[
              styles.stepText,
              { color: row.kind === "fix" ? theme.fixText : theme.text3 },
            ]}
            numberOfLines={2}
          >
            {row.label}
          </Text>
        </Animated.View>
      ))}
    </View>
  );
};

/** #4599 — the trail chevron turns 0 → 90° (200 ms out, close 180 ms in);
 *  reduced motion swaps it without rotating. */
const TrailChevron: React.FC<{
  open: boolean;
  reduced: boolean;
  color: string;
}> = ({ open, reduced, color: tint }) => {
  const turn = useRef(new Animated.Value(open ? 1 : 0)).current;
  useEffect(() => {
    if (reduced) {
      turn.setValue(open ? 1 : 0);
      return undefined;
    }
    const animation = Animated.timing(turn, {
      toValue: open ? 1 : 0,
      duration: open ? TRAIL_OPEN_MS : TRAIL_CLOSE_MS,
      easing: open ? easeOut() : easeIn(),
      useNativeDriver: USE_NATIVE_DRIVER,
    });
    animation.start();
    return () => animation.stop();
  }, [open, reduced, turn]);
  const rotate = turn.interpolate({
    inputRange: [0, 1],
    outputRange: ["0deg", "90deg"],
  });
  return (
    <Animated.View style={{ transform: [{ rotate }] }}>
      <ChevronRight size={ICON_SIZE} color={tint} strokeWidth={2.25} />
    </Animated.View>
  );
};

/** Joins neighbouring plain pieces so the plain line stays one string. */
function mergeTrailRuns(segments: AriTrailSegment[]): AriTrailSegment[] {
  return segments.reduce<AriTrailSegment[]>((runs, segment) => {
    const last = runs[runs.length - 1];
    if (last && !last.fix && !segment.fix) {
      runs[runs.length - 1] = { text: last.text + segment.text, fix: false };
    } else {
      runs.push(segment);
    }
    return runs;
  }, []);
}

/** #4599 — "Checked N things · fixed F · Ns": fix pieces in fixText, 600. */
const TrailLine: React.FC<{
  count: number;
  seconds: number;
  fixes: AriTrailFixCounts;
  theme: AriTheme;
  accessibilityLabel?: string;
}> = ({ count, seconds, fixes, theme, accessibilityLabel }) => (
  <Text
    style={[styles.trailText, { color: theme.text3 }]}
    numberOfLines={1}
    accessibilityLabel={accessibilityLabel}
  >
    {mergeTrailRuns(ariTrailSegments(count, seconds, fixes)).map(
      (segment, index) =>
        segment.fix ? (
          <Text key={index} style={[styles.trailFix, { color: theme.fixText }]}>
            {segment.text}
          </Text>
        ) : (
          <React.Fragment key={index}>{segment.text}</React.Fragment>
        ),
    )}
  </Text>
);

export const AriTurnHeader: React.FC<AriTurnHeaderProps> = ({
  live,
  hasText,
  streaming,
  persistedTrail,
  persistedElapsedMs,
  surface = "main",
  onStop,
  onRetry,
  onCheckAgain,
  onPlaybackComplete,
  onAskSomethingElse,
}) => {
  const reduced = useReducedMotionNative();
  const theme = useAriTheme();
  const { ordered, displayed } = useActivityPlayback(live, onPlaybackComplete);
  const [expanded, setExpanded] = useState(false);
  const [stopRequested, setStopRequested] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [longWaitDismissedAt, setLongWaitDismissedAt] = useState<number | null>(
    null,
  );
  const [settling, setSettling] = useState(false);

  // ── what the live turn is doing ──
  const delivery = live?.delivery ?? null;
  const terminalStopped = delivery === "stopped";
  const terminalFailed =
    delivery === "failed" ||
    (!!live?.accepted && !!live?.errorMessage && delivery === "sent");
  const terminal = terminalStopped || terminalFailed;
  const working = !!live && !terminal && !hasText;

  // A1.2 — quiet / long wait / no word count from the LAST real event.
  const eventCount = live?.events?.length ?? (live?.event ? 1 : 0);
  const lastEventAt = useRef<number>(live?.startedAt ?? Date.now());
  useEffect(() => {
    lastEventAt.current = Date.now();
  }, [eventCount, live?.accepted]);
  useEffect(() => {
    if (live)
      lastEventAt.current = Math.max(lastEventAt.current, live.startedAt);
    setStopRequested(false);
    setLongWaitDismissedAt(null);
  }, [live?.clientTurnId, live?.startedAt]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!working) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), CLOCK_TICK_MS);
    return () => clearInterval(timer);
  }, [working]);

  const wait = working
    ? ariWaitPhase({
        nowMs: now,
        sentAtMs: live.startedAt,
        lastEventAtMs: lastEventAt.current,
        longWaitDismissedAtMs: longWaitDismissedAt,
      })
    : null;
  const timedOut = wait?.timedOut === true;

  // ── the trail: snapshot the live steps at the first word ──
  const liveCounted = useMemo(() => {
    if (!displayed) return [] as AriStepRow[];
    const index = ordered.findIndex((event) => event.id === displayed.id);
    const shown = index < 0 ? ordered : ordered.slice(0, index + 1);
    return shown.filter(ariStepIsCounted).flatMap((event) => {
      const label = ariStepLabel(event);
      return label
        ? [{ id: event.id, label, failed: event.detail?.outcome === "failed" }]
        : [];
    });
  }, [displayed, ordered]);
  const snapshot = useRef<{ rows: AriStepRow[]; seconds: number } | null>(null);
  if (live && hasText && !snapshot.current) {
    snapshot.current = {
      rows: liveCounted,
      seconds: ariElapsedSeconds(Date.now() - live.startedAt),
    };
  }

  const trailRows: AriStepRow[] =
    snapshot.current?.rows ??
    (persistedTrail?.steps ?? []).map((step, index) => ({
      id: `${step.label_key}:${index}`,
      label: step.label,
      failed: step.outcome === "failed",
    }));
  const trailCount =
    snapshot.current?.rows.length ?? persistedTrail?.checked_count ?? 0;
  const trailSeconds =
    snapshot.current?.seconds ??
    (persistedElapsedMs !== null
      ? ariElapsedSeconds(persistedElapsedMs)
      : persistedTrail
        ? ariElapsedSeconds(persistedTrail.elapsed_ms)
        : null);

  // #4599 — fixes: the committed trail's counts; before it lands, the live
  // fix step's issue total (a live turn cannot yet know a fix was left out).
  const persistedFixes = ariTrailFixCounts(persistedTrail);
  const liveFixEvent = [...ordered].reverse().find(ariStepIsFixing) ?? null;
  const trailFixes: AriTrailFixCounts =
    persistedFixes.fixed > 0 || persistedFixes.leftOut > 0 || !liveFixEvent
      ? persistedFixes
      : {
          fixed:
            typeof liveFixEvent.detail?.total === "number" &&
            liveFixEvent.detail.total > 1
              ? liveFixEvent.detail.total
              : 1,
          leftOut: 0,
        };
  const fixRows: AriWorkTrailFixV1[] = persistedTrail?.fixes ?? [];
  const detailRows: TrailRow[] = [
    ...trailRows.map((row) => ({ kind: "step" as const, ...row })),
    ...fixRows.map((fix, index) => ({
      kind: "fix" as const,
      id: `fix:${index}`,
      label: fix.label,
    })),
  ];
  const hasFixes = trailFixes.fixed > 0 || trailFixes.leftOut > 0;

  // ── done: the orb settles once, then rests ──
  const wasLive = useRef(!!live);
  useEffect(() => {
    if (wasLive.current && !live && hasText) {
      setSettling(true);
      if (Platform.OS !== "web") {
        void import("expo-haptics")
          .then((Haptics) =>
            Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Soft),
          )
          .catch(() => undefined);
      }
      const timer = setTimeout(() => setSettling(false), DONE_SETTLE_MS);
      wasLive.current = false;
      return () => clearTimeout(timer);
    }
    wasLive.current = !!live;
    return undefined;
  }, [hasText, live]);

  // ── label + orb ──
  let liveLabel: string | null = null;
  if (live && working) {
    if (timedOut) liveLabel = ARI_TURN_COPY.noReplyTitle;
    else if (wait?.noWord) liveLabel = ARI_TURN_COPY.noWord;
    else if (!live.accepted) liveLabel = ARI_TURN_COPY.sending;
    else
      liveLabel = ariWaitLabel(
        live,
        ariStepLabel(displayed) ?? ARI_TURN_COPY.accepted,
      );
  } else if (live && terminalStopped && !hasText) {
    liveLabel = ARI_TURN_COPY.stoppedBeforeText;
  } else if (live && terminalFailed && !hasText) {
    liveLabel = live.errorMessage ?? ARI_TURN_COPY.noReplyTitle;
  }

  let orbState: AriOrbState = "idle";
  if (live) {
    if (terminalFailed || timedOut) orbState = "error";
    else if (terminalStopped) orbState = "stopped";
    else if (hasText) orbState = streaming ? "write" : "idle";
    else if (!live.accepted) orbState = "listen";
    else
      orbState = ariStepIsFixing(displayed)
        ? "revise"
        : ariStepIsLookup(displayed)
          ? "read"
          : "think";
  } else if (settling) {
    orbState = "done";
  }

  // ── accessibility: one polite announcement per state change ──
  const spoken =
    liveLabel ?? (hasText && live ? ARI_TURN_COPY.answering : null);
  useEffect(() => {
    if (!spoken || Platform.OS !== "ios") return undefined;
    const timer = setTimeout(
      () => AccessibilityInfo.announceForAccessibility(spoken),
      ANNOUNCE_DEBOUNCE_MS,
    );
    return () => clearTimeout(timer);
  }, [spoken]);

  const finished = working ? ariFinishedSteps(ordered, displayed) : [];
  const visibleSteps = ariVisibleStepRows(finished);
  const showTrail = !liveLabel && trailSeconds !== null && (hasText || !live);
  const trailTappable =
    showTrail &&
    ((trailCount > 0 && trailRows.length > 0) || fixRows.length > 0);
  const clientTurnId = live?.clientTurnId ?? null;

  const stop = (): void => {
    if (!clientTurnId || stopRequested) return;
    setStopRequested(true);
    captureAriTurnOutcome({ surface, outcome: "cancelled" });
    void onStop?.(clientTurnId);
  };

  return (
    <View style={styles.wrap}>
      {visibleSteps.rows.length > 0 ? (
        <View style={styles.steps} accessibilityRole="list">
          {visibleSteps.earlier > 0 ? (
            <Text
              style={[styles.stepText, styles.stepMore, { color: theme.text3 }]}
            >
              +{visibleSteps.earlier} earlier
            </Text>
          ) : null}
          {visibleSteps.rows.map((row) => (
            <View key={row.id} style={styles.stepRow}>
              {row.failed ? (
                <X size={ICON_SIZE} color={theme.text3} strokeWidth={2.25} />
              ) : (
                <Check
                  size={ICON_SIZE}
                  color={theme.text3}
                  strokeWidth={2.25}
                />
              )}
              <Text
                style={[styles.stepText, { color: theme.text3 }]}
                numberOfLines={1}
              >
                {row.label}
              </Text>
            </View>
          ))}
        </View>
      ) : null}

      <View style={styles.headerRow}>
        <View
          accessible={false}
          importantForAccessibility="no-hide-descendants"
        >
          <AriOrb
            size="sm"
            state={orbState}
            dimmed={wait?.noWord === true}
            decorative
          />
        </View>
        <View style={styles.labelSlot} accessibilityLiveRegion="polite">
          {liveLabel ? (
            <SwapLabel
              text={liveLabel}
              reduced={reduced}
              numberOfLines={terminalFailed ? 2 : 1}
              style={[
                styles.liveLabel,
                { color: theme.text1 },
                (wait?.noWord || terminalStopped) && { color: theme.text2 },
              ]}
            />
          ) : showTrail && trailSeconds !== null ? (
            trailTappable ? (
              <Pressable
                onPress={() => {
                  setExpanded((value) => !value);
                  // #4599: a selection tick on open only, native only.
                  if (!expanded && Platform.OS !== "web") {
                    void import("expo-haptics")
                      .then((Haptics) => Haptics.selectionAsync())
                      .catch(() => undefined);
                  }
                }}
                accessibilityRole="button"
                accessibilityState={{ expanded }}
                accessibilityLabel={ariTrailAccessibilityLabel(
                  trailCount,
                  trailSeconds,
                  expanded,
                  trailFixes,
                )}
                hitSlop={TRAIL_HIT_SLOP}
                style={styles.trailButton}
              >
                <TrailLine
                  count={trailCount}
                  seconds={trailSeconds}
                  fixes={trailFixes}
                  theme={theme}
                />
                <TrailChevron
                  open={expanded}
                  reduced={reduced}
                  color={theme.text3}
                />
              </Pressable>
            ) : (
              <TrailLine
                count={hasFixes ? trailCount : 0}
                seconds={trailSeconds}
                fixes={trailFixes}
                theme={theme}
                accessibilityLabel={
                  hasFixes
                    ? ariTrailAccessibilityLabel(
                        trailCount,
                        trailSeconds,
                        false,
                        trailFixes,
                      ).replace(/\. Show steps$/, "")
                    : ariTrailAccessibilityLabel(0, trailSeconds, false)
                }
              />
            )
          ) : null}
        </View>
        {wait?.elapsedSeconds != null && !timedOut ? (
          <Text
            style={[styles.elapsed, { color: theme.text3 }]}
            accessibilityElementsHidden
            importantForAccessibility="no"
          >
            {wait.elapsedSeconds} s
          </Text>
        ) : null}
      </View>

      {wait?.quiet ? (
        <Text
          style={[styles.quiet, { color: theme.text3 }]}
          accessibilityElementsHidden
        >
          {ARI_TURN_COPY.quiet}
        </Text>
      ) : null}

      {trailTappable ? (
        <TrailDetail
          open={expanded}
          reduced={reduced}
          rows={detailRows}
          theme={theme}
        />
      ) : null}

      {wait?.noWord && clientTurnId ? (
        <View style={styles.inlineActions}>
          <Pressable
            onPress={() => void onCheckAgain?.()}
            accessibilityRole="button"
            accessibilityLabel={ARI_TURN_COPY.tryAgain}
            style={styles.secondaryButton}
          >
            <Text style={styles.secondaryText} numberOfLines={1}>
              {ARI_TURN_COPY.tryAgain}
            </Text>
          </Pressable>
        </View>
      ) : null}

      {wait?.longWait && live?.stoppable ? (
        <View style={styles.longWait} accessibilityRole="summary">
          <Text style={styles.longWaitTitle}>
            {ARI_TURN_COPY.longWaitTitle}
          </Text>
          <Text style={styles.longWaitBody}>{ARI_TURN_COPY.longWaitBody}</Text>
          <View style={styles.buttonRow}>
            <Pressable
              onPress={() => setLongWaitDismissedAt(Date.now())}
              accessibilityRole="button"
              accessibilityLabel={ARI_TURN_COPY.keepWaiting}
              style={styles.secondaryButton}
            >
              <Text style={styles.secondaryText} numberOfLines={1}>
                {ARI_TURN_COPY.keepWaiting}
              </Text>
            </Pressable>
            <Pressable
              onPress={stop}
              disabled={stopRequested}
              accessibilityRole="button"
              accessibilityLabel={stopRequested ? "Stop requested" : "Stop Ari"}
              accessibilityState={{ disabled: stopRequested }}
              style={[styles.primaryButton, stopRequested && styles.disabled]}
            >
              <Text style={styles.primaryText} numberOfLines={1}>
                {ARI_TURN_COPY.stop}
              </Text>
            </Pressable>
          </View>
        </View>
      ) : null}

      {(timedOut || (terminalFailed && !hasText)) && clientTurnId ? (
        <View style={styles.errorBox} accessibilityRole="alert">
          {timedOut ? (
            <Text style={styles.errorBody}>{ARI_TURN_COPY.noReplyBody}</Text>
          ) : null}
          <View style={styles.buttonRow}>
            <Pressable
              onPress={() => {
                // A turn still running on the server is stopped first, so the
                // retry path (stopped/failed turns only) can take it.
                if (timedOut) {
                  void Promise.resolve(onStop?.(clientTurnId)).then(() =>
                    onRetry?.(clientTurnId),
                  );
                  return;
                }
                void onRetry?.(clientTurnId);
              }}
              accessibilityRole="button"
              accessibilityLabel={ARI_TURN_COPY.tryAgain}
              style={styles.primaryButton}
            >
              <Text style={styles.primaryText} numberOfLines={1}>
                {ARI_TURN_COPY.tryAgain}
              </Text>
            </Pressable>
          </View>
        </View>
      ) : null}

      {terminalStopped && !hasText && clientTurnId ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.chipRow}
          style={styles.chipScroller}
        >
          <Pressable
            onPress={() => void onRetry?.(clientTurnId)}
            accessibilityRole="button"
            accessibilityLabel={ARI_TURN_COPY.askAgain}
            hitSlop={ACTION_HIT_SLOP}
            style={styles.chip}
          >
            <Text style={styles.chipText} numberOfLines={1}>
              {ARI_TURN_COPY.askAgain}
            </Text>
          </Pressable>
          <Pressable
            onPress={onAskSomethingElse}
            accessibilityRole="button"
            accessibilityLabel={ARI_TURN_COPY.askSomethingElse}
            hitSlop={ACTION_HIT_SLOP}
            style={styles.chip}
          >
            <Text style={styles.chipText} numberOfLines={1}>
              {ARI_TURN_COPY.askSomethingElse}
            </Text>
          </Pressable>
        </ScrollView>
      ) : null}
    </View>
  );
};

const styles = StyleSheet.create({
  wrap: {
    alignSelf: "stretch",
  },
  steps: {
    paddingLeft: ariThread.stepIndent,
    paddingBottom: space[1],
  },
  stepRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[2],
    paddingVertical: 2,
  },
  stepRowDetail: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[2],
    paddingVertical: 2,
  },
  stepText: {
    flexShrink: 1,
    color: color.text3,
    fontSize: type.small.fontSize,
    lineHeight: type.small.lineHeight,
  },
  stepMore: {
    fontSize: type.label.fontSize,
    lineHeight: type.label.lineHeight,
    paddingVertical: 2,
  },
  headerRow: {
    minHeight: ariThread.headerH,
    flexDirection: "row",
    alignItems: "center",
    gap: ariThread.orbHeaderGap,
  },
  labelSlot: {
    flex: 1,
    minWidth: 0,
    justifyContent: "center",
  },
  liveLabel: {
    color: color.text1,
    fontSize: ariThread.labelFont,
    lineHeight: ariThread.headerLabelLine,
    fontWeight: "500",
  },
  trailButton: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: space[1],
    minHeight: ariThread.headerH,
  },
  trailText: {
    color: color.text3,
    fontSize: ariThread.trailFont,
    lineHeight: ariThread.headerLabelLine,
    fontWeight: "500",
  },
  trailFix: {
    fontWeight: "600",
  },
  elapsed: {
    color: color.text3,
    fontSize: type.label.fontSize,
    lineHeight: type.label.lineHeight,
    fontVariant: ["tabular-nums"],
  },
  quiet: {
    marginTop: 2,
    marginLeft: ariThread.stepIndent,
    color: color.text3,
    fontSize: type.caption.fontSize,
    lineHeight: type.caption.lineHeight,
  },
  trailDetail: {
    marginTop: ariThread.headerToBody,
    marginLeft: ariThread.stepIndent,
    borderLeftWidth: ariThread.trailRule,
    borderLeftColor: color.line,
    paddingVertical: space[2],
    paddingHorizontal: space[3],
  },
  inlineActions: {
    marginTop: space[2],
    marginLeft: ariThread.stepIndent,
    flexDirection: "row",
  },
  longWait: {
    marginTop: space[2],
    marginLeft: ariThread.stepIndent,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
    backgroundColor:
      Platform.OS === "android" ? materials.pane.solidFill : color.fill.tile,
    overflow: "hidden",
    padding: space[3],
    gap: space[1],
  },
  longWaitTitle: {
    color: color.text1,
    fontSize: type.small.fontSize,
    lineHeight: type.small.lineHeight,
    fontWeight: "600",
  },
  longWaitBody: {
    color: color.text2,
    fontSize: type.caption.fontSize,
    lineHeight: type.caption.lineHeight,
  },
  errorBox: {
    marginTop: space[2],
    marginLeft: ariThread.stepIndent,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.errorLine,
    backgroundColor: color.errorTint,
    overflow: "hidden",
    padding: space[3],
    gap: space[2],
  },
  errorBody: {
    color: color.text1,
    fontSize: type.small.fontSize,
    lineHeight: type.small.lineHeight,
  },
  buttonRow: {
    marginTop: space[2],
    flexDirection: "row",
    gap: space[2],
  },
  secondaryButton: {
    minHeight: ariThread.btnHeight,
    justifyContent: "center",
    paddingHorizontal: space[4],
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.lineStrong,
  },
  secondaryText: {
    color: color.text1,
    fontSize: type.small.fontSize,
    fontWeight: "600",
  },
  primaryButton: {
    flex: 1,
    minWidth: 0,
    minHeight: ariThread.btnHeight,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: space[4],
    borderRadius: radius.md,
    backgroundColor: color.paper,
  },
  primaryText: {
    color: color.ink,
    fontSize: type.small.fontSize,
    fontWeight: "700",
  },
  disabled: {
    opacity: 0.45,
  },
  chipScroller: {
    marginTop: ariThread.actionsToChips,
  },
  chipRow: {
    flexDirection: "row",
    gap: space[2],
    paddingLeft: ariThread.stepIndent,
  },
  chip: {
    height: ariThread.chipH,
    justifyContent: "center",
    paddingHorizontal: ariThread.chipPadH,
    borderRadius: radius.full,
    borderWidth: 1,
    borderColor: color.line,
    backgroundColor: color.fill.tile,
  },
  chipText: {
    color: color.text1,
    fontSize: ariThread.chipFont,
    lineHeight: ariThread.chipLine,
    fontWeight: "500",
  },
});

export default AriTurnHeader;
