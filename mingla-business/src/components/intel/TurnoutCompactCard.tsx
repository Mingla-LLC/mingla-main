/**
 * #4856 — Ari's turnout read, compact card (design v3, comment 7653213087).
 *
 * Shared by the review-step gate (TurnoutGateSection) and the experience
 * publish sheet (PrePublishGateSheet). Hosts are never asked for a headcount:
 * the number is Ari's (server-derived, server-owned confidence). Every no-number
 * state is one slim row with at most one action; "ready" is never a spinner.
 */
import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AccessibilityInfo,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";

import Animated, {
  Easing,
  useAnimatedStyle,
  runOnJS,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withSpring,
  withTiming,
} from "react-native-reanimated";

import { color, radius, space, type } from "../../constants/designSystem";
import { HapticFeedback } from "../../utils/hapticFeedback";
import { postHogService } from "../../services/postHogService";
import type { TurnoutConfidence, TurnoutReport } from "../../types/growthTools";
import { formatRelativeTime } from "../../utils/relativeTime";
import { formatTurnoutCount } from "../../utils/turnoutDisplayCopy";
import { buildTurnoutGateRecommendations } from "../../utils/turnoutGateRecommendations";
import { GlassCard } from "../ui/GlassCard";
import { Icon, type IconName } from "../ui/Icon";
import { useTurnoutIntel, type TurnoutIntelContextValue } from "./TurnoutIntelContext";

type Focus = "name" | "date" | "city" | "price" | "capacity";
type Wizard = TurnoutIntelContextValue["wizard"];

const RUN_STAGE_MS = 7_500;
/** Design v3 §4: expand spring damping 20 / stiffness 220; shimmer 1.4 s. */
const EXPAND_SPRING = { damping: 20, stiffness: 220 } as const;
const SHIMMER_MS = 1_400;

/** Running shimmer: a highlight band sweeps only while a request is live. */
const TurnoutShimmer: React.FC<{ lightScheme?: boolean }> = ({ lightScheme = false }) => {
  const reduceMotion = useReducedMotion();
  const sweep = useSharedValue(0);
  useEffect(() => {
    if (reduceMotion) return;
    sweep.value = withRepeat(
      withTiming(1, { duration: SHIMMER_MS, easing: Easing.inOut(Easing.ease) }),
      -1,
      false,
    );
  }, [reduceMotion, sweep]);
  const band = useAnimatedStyle(() => ({
    transform: [{ translateX: -120 + sweep.value * 240 }],
  }));
  return (
    <View style={[styles.shimmer, lightScheme && light.shimmer]} accessibilityElementsHidden testID="turnout-shimmer">
      {reduceMotion ? null : <Animated.View style={[styles.shimmerBand, band]} />}
    </View>
  );
};
const SLOW_AFTER_MS = 30_000;

export const TURNOUT_PILL_NOTE = {
  MODELED: "Modeled from your own past offerings — not a promise.",
  "EARLY READ":
    "Early read from similar events and market research — not much to go on yet, not a promise.",
} as const;

const plural = (wizard: Wizard): string =>
  wizard === "rsvp" ? "RSVPs" : wizard === "experience" ? "sessions" : "events";

const unitWord = (wizard: Wizard, unit: string | undefined): string => {
  const u =
    unit ??
    (wizard === "rsvp" ? "signups" : wizard === "experience" ? "guests_per_session" : "tickets");
  return u === "signups" ? "sign-ups" : u === "guests_per_session" ? "guests per session" : "tickets";
};

const steps = (wizard: Wizard): Record<Focus, number> =>
  wizard === "experience"
    ? { name: 0, city: 1, date: 2, price: 3, capacity: 3 }
    : { name: 0, date: 1, city: 2, price: 4, capacity: 4 };

const blockedRow = (
  wizard: Wizard,
  reason: string,
): { copy: string; action: string; focus: Focus } | null => {
  switch (reason) {
    case "missing_title":
      return { copy: "Add a title to check turnout", action: "Add title", focus: "name" };
    case "missing_category":
      return { copy: "Add a category to check turnout", action: "Add category", focus: "name" };
    case "missing_city":
      return { copy: "Add a city to check turnout", action: "Add city", focus: "city" };
    case "missing_date":
      return { copy: "Add a date to check turnout", action: "Add date", focus: "date" };
    case "invalid_date":
      return { copy: "Choose a future date to check turnout", action: "Add date", focus: "date" };
    case "missing_capacity":
      return {
        copy:
          wizard === "rsvp"
            ? "Set a guest limit above 1 to check turnout"
            : "Set a limit above 1 to check turnout",
        action: "Set a limit",
        focus: "capacity",
      };
    default:
      return null;
  }
};

const confidenceBars = (c: TurnoutConfidence | undefined): number =>
  c === "high" ? 3 : c === "medium" ? 2 : 1;

const leadDays = (date: string | undefined): number | null => {
  if (date === undefined || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const target = new Date(`${date}T00:00:00`);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const days = Math.round((target.getTime() - today.getTime()) / 86_400_000);
  return Number.isFinite(days) && days >= 0 ? days : null;
};

const weekdayOf = (date: string | undefined): string | null => {
  if (date === undefined) return null;
  const d = new Date(`${date}T00:00:00`);
  return Number.isFinite(d.getTime())
    ? d.toLocaleDateString("en-GB", { weekday: "long" })
    : null;
};

const timingFactor = (report: TurnoutReport) =>
  report.factors?.find(
    (f) =>
      (f.status === "watch" || f.status === "hurt") &&
      /lead|runway|day|week|timing|date/i.test(`${f.key ?? ""} ${f.label ?? ""}`),
  );

export interface TurnoutCompactCardProps {
  /** Called before navigating to a field (the sheet closes itself first). */
  onBeforeNavigate?: () => void;
  /** The sheet opens the report after it closes. */
  onOpenReport?: (open: () => void) => void;
  /** L-4: the gate reports every rendered state once per input key. */
  trackShown?: boolean;
  testID?: string;
  /**
   * Design v3 light theme (paper/ink, #4764 tokens). The card follows its
   * host page: creator review steps are not themed yet (they stay dark), so
   * they pass nothing; a light-themed page passes useHostTheme().scheme.
   */
  scheme?: "light" | "dark";
}

export const TurnoutCompactCard: React.FC<TurnoutCompactCardProps> = ({
  onBeforeNavigate,
  onOpenReport,
  trackShown = true,
  testID = "turnout-gate-section",
  scheme = "dark",
}) => {
  const L = scheme === "light";
  const intel = useTurnoutIntel();
  const [expanded, setExpanded] = useState(false);
  const reduceMotion = useReducedMotion();
  const open = useSharedValue(0);
  // Keeps the details mounted until the collapse spring settles.
  const [showDetails, setShowDetails] = useState(false);
  useEffect(() => {
    if (expanded) setShowDetails(true);
    if (reduceMotion) {
      open.value = expanded ? 1 : 0;
      if (!expanded) setShowDetails(false);
      return;
    }
    open.value = withSpring(expanded ? 1 : 0, EXPAND_SPRING, (finished) => {
      if (finished === true && !expanded) runOnJS(setShowDetails)(false);
    });
  }, [expanded, open, reduceMotion]);
  const chevronStyle = useAnimatedStyle(() => ({
    transform: [{ rotate: `${open.value * 180}deg` }],
  }));
  const expandedStyle = useAnimatedStyle(() => ({
    opacity: open.value,
    transform: [{ translateY: (1 - open.value) * -4 }],
  }));
  const [pillNote, setPillNote] = useState(false);
  const [runMs, setRunMs] = useState(0);
  const shownKey = useRef<string | null>(null);
  const running = intel?.state === "running";

  useEffect(() => {
    if (!running) {
      setRunMs(0);
      return;
    }
    const started = Date.now();
    AccessibilityInfo.announceForAccessibility("Turnout check started");
    const timer = setInterval(() => setRunMs(Date.now() - started), 1_000);
    return () => clearInterval(timer);
  }, [running]);

  const recommendations = useMemo(
    () =>
      intel === null
        ? []
        : buildTurnoutGateRecommendations(intel.report, intel.input, intel.wizard),
    [intel],
  );

  const gateState = intel?.gateState?.() ?? null;
  useEffect(() => {
    if (!trackShown || intel === null || gateState === null) return;
    if (intel.blockReason === "online_event") return;
    const key = `${gateState}:${intel.inputKey ?? intel.blockReason ?? ""}`;
    if (shownKey.current === key) return;
    shownKey.current = key;
    postHogService.capture(
      "intel_gate_shown",
      intel.gateAnalyticsProps?.() ?? { wizard: intel.wizard, gate_state: gateState },
    );
  }, [gateState, intel, trackShown]);

  if (intel === null || intel.blockReason === "online_event") return null;

  const navigate = (focus: Focus): void => {
    if (intel.navigateTo === undefined) return;
    onBeforeNavigate?.();
    intel.navigateTo(steps(intel.wizard)[focus], focus);
  };
  const openReport = (): void => {
    const open = (): void => intel.openReport(undefined, "gate");
    if (onOpenReport !== undefined) onOpenReport(open);
    else open();
  };

  const slim = (
    icon: IconName,
    copy: string,
    action?: { label: string; onPress: () => void },
    rowTestID?: string,
  ): React.ReactElement => (
    <View style={styles.slimRow} testID={rowTestID}>
      <Icon name={icon} size={18} color={L ? color.paperUi.text2 : color.text2} />
      <Text style={[styles.slimText, L && light.slimText]} numberOfLines={2}>
        {copy}
      </Text>
      {action !== undefined ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={action.label}
          hitSlop={8}
          onPress={action.onPress}
          style={[styles.slimAction, L && light.slimAction]}
        >
          <Text style={[styles.slimActionText, L && light.slimActionText]}>{action.label}</Text>
        </Pressable>
      ) : null}
    </View>
  );

  const wrap = (body: React.ReactNode): React.ReactElement => L ? (
    <View style={[styles.card, light.card]} testID={testID}>
      <View accessible={false} accessibilityLabel="Pre-publish intelligence" style={styles.content}>
        {body}
      </View>
    </View>
  ) : (
    <GlassCard
      variant="base"
      radius="lg"
      padding={space[3]}
      style={styles.card}
      contentStyle={styles.content}
      testID={testID}
    >
      <View accessible={false} accessibilityLabel="Pre-publish intelligence" style={styles.content}>
        {body}
      </View>
    </GlassCard>
  );

  // ── blocked ──
  if (intel.blockReason !== null) {
    const row = blockedRow(intel.wizard, intel.blockReason);
    if (row === null) return null;
    return wrap(
      slim(
        "location",
        row.copy,
        intel.navigateTo !== undefined
          ? { label: row.action, onPress: () => navigate(row.focus) }
          : undefined,
        "turnout-gate-blocked",
      ),
    );
  }

  const hasResult =
    intel.report !== null && (intel.state === "result" || intel.state === "stale");

  if (!hasResult) {
    switch (intel.state) {
      case "running": {
        const step = Math.min(4, 1 + Math.floor(runMs / RUN_STAGE_MS));
        const slow = runMs >= SLOW_AFTER_MS ? " · live research can take a minute" : "";
        return wrap(
          <View style={styles.stack} testID="turnout-gate-running">
            <TurnoutShimmer lightScheme={L} />
            {slim("sparkle", `Ari is checking turnout · step ${step} of 4${slow}`)}
          </View>,
        );
      }
      case "offline":
        return wrap(slim("wifiOff", "Offline · checks when you're back", undefined, "turnout-gate-offline"));
      case "rate_limited":
        return wrap(slim("clock", "Today's checks used · back tomorrow", undefined, "turnout-gate-rate-limited"));
      case "unsupported":
        return wrap(
          slim(
            "sparkle",
            `Turnout for open-ended ${intel.wizard === "experience" ? "experiences" : plural(intel.wizard)} · on its way`,
            undefined,
            "turnout-gate-unsupported",
          ),
        );
      case "error-hidden":
        return wrap(
          slim(
            "sparkle",
            "Check didn't finish · publish anyway",
            intel.gateFailureCount < 2
              ? { label: "Retry", onPress: () => void intel.run("gate") }
              : undefined,
            "turnout-gate-error",
          ),
        );
      case "ready":
        return wrap(
          slim(
            "sparkle",
            "Turnout check ready",
            { label: "Check", onPress: () => void intel.run("gate") },
            "turnout-gate-ready",
          ),
        );
      default:
        return null;
    }
  }

  // ── result ──
  const report = intel.report as TurnoutReport;
  const forecast = report.forecast ?? null;
  const openEnded = intel.input?.capacity === undefined;
  const canSetLimit = openEnded && intel.wizard !== "experience" && intel.navigateTo !== undefined;
  const capacity = typeof forecast?.capacity === "number" ? forecast.capacity : null;
  const low = forecast?.total_low ?? forecast?.expected_low;
  const high = forecast?.total_high ?? forecast?.expected_high;
  const hasNumber = forecast !== null && typeof low === "number" && typeof high === "number";
  const early =
    forecast?.confidence === "low" ||
    (forecast?.basis === undefined && report.meta?.research_source === "fallback");
  const pill: keyof typeof TURNOUT_PILL_NOTE = early ? "EARLY READ" : "MODELED";
  const unit = unitWord(intel.wizard, forecast?.unit);
  const city = intel.input?.city ?? "";
  const basisLine =
    forecast?.basis === "brand_history"
      ? `Based on your last ${forecast.history?.n ?? ""} ${plural(intel.wizard)}`.replace("  ", " ")
      : forecast?.basis === "comparables"
        ? `Based on similar events in ${city}`
        : forecast?.basis === "benchmark"
          ? "Based on market research"
          : null;
  const outlook = forecast?.capacity_outlook ?? null;
  const bestFix = recommendations[0] ?? null;
  const competitors = report.competitors ?? [];
  const timing = timingFactor(report);
  const days = leadDays(intel.input?.date);
  const weekday = weekdayOf(intel.input?.date);
  const checkinPct = forecast?.past_checkin_pct;
  const fixes = report.fixes ?? [];
  const generatedAt = report.meta?.generated_at;

  const headline = !hasNumber ? (
    <View style={styles.headRow}>
      <Icon name="sparkle" size={18} color={color.accent} />
      <Text style={[styles.insufficient, L && light.insufficient]} testID="turnout-gate-insufficient">
        Not enough to go on yet
      </Text>
    </View>
  ) : (
    <View style={styles.headRow}>
      <Text
        style={[styles.range, L && light.range]}
        testID="turnout-gate-band"
        accessibilityLabel={
          capacity !== null
            ? `${low} to ${high} of ${capacity} ${unit}`
            : `about ${low} to ${high} ${unit}`
        }
      >
        {capacity !== null
          ? `${formatTurnoutCount(low)}–${formatTurnoutCount(high)}`
          : `~${formatTurnoutCount(low)}–${formatTurnoutCount(high)}`}
      </Text>
      <Text style={[styles.unit, L && light.unit]} numberOfLines={1}>
        {capacity !== null
          ? `of ${formatTurnoutCount(capacity)}${forecast?.unit !== undefined ? ` ${unit}` : ""}`
          : unit}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${pill}. ${TURNOUT_PILL_NOTE[pill]}`}
        hitSlop={8}
        onPress={() => setPillNote((v) => !v)}
        style={[styles.pill, L && light.pill, early ? (L ? light.pillEarly : styles.pillEarly) : null]}
        testID="turnout-gate-pill"
      >
        <Text style={[styles.pillText, L && light.pillText]}>{pill}</Text>
      </Pressable>
      <View
        style={styles.meter}
        accessible
        accessibilityLabel={`${forecast?.confidence ?? "low"} confidence`}
      >
        {[6, 10, 14].map((h, i) => (
          <View
            key={h}
            style={[
              styles.bar,
              L && light.bar,
              { height: h },
              i < confidenceBars(forecast?.confidence) ? (L ? light.barOn : styles.barOn) : null,
            ]}
          />
        ))}
      </View>
    </View>
  );

  const fitChip =
    capacity !== null && outlook !== null ? (
      <View
        style={[styles.fit, L && light.fit, outlook === "likely_full" ? (L ? light.fitFull : styles.fitFull) : null]}
        testID="turnout-gate-fit"
      >
        <Text
          style={[
            styles.fitText,
            L && light.fitText,
            outlook === "likely_full"
              ? (L ? light.fitTextFull : styles.fitTextFull)
              : outlook === "room_to_spare"
                ? styles.fitTextSpare
                : null,
          ]}
        >
          {outlook === "likely_full"
            ? "Likely to fill up"
            : outlook === "room_to_spare"
              ? "Room to spare"
              : "Could get close to full"}
        </Text>
      </View>
    ) : null;

  const setLimit = canSetLimit ? (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Set a limit"
      hitSlop={10}
      onPress={() => navigate("capacity")}
      testID="turnout-gate-set-limit"
    >
      <Text style={[styles.tinyAction, L && light.tinyAction]}>Set a limit</Text>
    </Pressable>
  ) : null;

  const basisRowText = !hasNumber
    ? `Ari learns from your first few ${plural(intel.wizard)}`
    : basisLine;

  const chips: Array<{ icon: IconName; label: string; warn?: boolean }> = [
    {
      icon: "users",
      label:
        competitors.length === 0
          ? "No clashes"
          : `${competitors.length} clash${competitors.length === 1 ? "" : "es"}`,
    },
    typeof checkinPct === "number"
      ? { icon: "scan", label: `~${checkinPct}% came` }
      : { icon: "clock", label: days !== null ? `${days} days` : "Timing", warn: timing !== undefined },
    { icon: "target", label: `${fixes.length} fix${fixes.length === 1 ? "" : "es"}` },
  ];

  return wrap(
    <View style={styles.stack}>
      {headline}
      {pillNote && hasNumber ? <Text style={[styles.note, L && light.note]}>{TURNOUT_PILL_NOTE[pill]}</Text> : null}
      {basisRowText !== null || fitChip !== null || setLimit !== null ? (
        <View style={styles.basisRow}>
          {basisRowText !== null ? (
            <Text style={[styles.basis, L && light.basis]} numberOfLines={1}>
              {basisRowText}
            </Text>
          ) : (
            <View style={styles.flex} />
          )}
          {fitChip ?? setLimit}
        </View>
      ) : null}
      {bestFix !== null ? (
        <View style={styles.fixRow} testID={`turnout-gate-reco-${bestFix.id}`}>
          <Icon name="target" size={16} color={L ? color.onPaper.link : color.infoText} />
          <Text
            style={[styles.fixText, L && light.fixText]}
            numberOfLines={1}
            accessibilityLabel={`${bestFix.severityWord}: ${bestFix.copy}`}
          >
            {bestFix.copy}
          </Text>
          {bestFix.target !== null && intel.navigateTo !== undefined ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={bestFix.target.label}
              hitSlop={8}
              onPress={() => {
                postHogService.capture("intel_reco_followed", {
                  ...(intel.gateAnalyticsProps?.() ?? { wizard: intel.wizard }),
                  door: "gate",
                  target_step: bestFix.target?.step,
                });
                onBeforeNavigate?.();
                if (bestFix.target !== null) intel.navigateTo?.(bestFix.target.step, bestFix.target.focus);
              }}
              style={styles.fixAction}
            >
              <Text style={[styles.tinyAction, L && light.tinyAction]}>Review</Text>
              <Icon name="chevR" size={14} color={L ? color.paperUi.text2 : color.text2} />
            </Pressable>
          ) : null}
        </View>
      ) : null}
      <View style={[styles.divider, L && light.divider]} />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Details: competing that night, timing, top fix"
        accessibilityState={{ expanded }}
        onPress={() => {
          if (!expanded) HapticFeedback.buttonPress();
          setExpanded((v) => !v);
        }}
        style={styles.detailsRow}
        testID="turnout-gate-details"
      >
        <View style={styles.chips}>
          {chips.map((chip) => (
            <View key={chip.label} style={[styles.chip, L && light.chip, chip.warn === true ? (L ? light.chipWarn : styles.chipWarn) : null]}>
              <Icon name={chip.icon} size={12} color={chip.warn === true ? (L ? color.onPaper.accent : color.warningText) : L ? color.paperUi.text2 : color.text2} />
              <Text style={[styles.chipText, L && light.chipText, chip.warn === true ? (L ? light.chipTextWarn : styles.chipTextWarn) : null]}>
                {chip.label}
              </Text>
            </View>
          ))}
        </View>
        <Animated.View style={chevronStyle}>
          <Icon name="chevD" size={16} color={L ? color.paperUi.text2 : color.text2} />
        </Animated.View>
      </Pressable>
      {expanded || showDetails ? (
        <Animated.View style={[styles.expanded, expandedStyle]} testID="turnout-gate-expanded">
          {hasNumber && forecast?.why !== undefined && forecast.why.length > 0 ? (
            <Text style={[styles.why, L && light.why]}>{forecast.why}</Text>
          ) : null}
          <ExpandedLine
            L={L}
            icon="users"
            label="Competing"
            text={
              competitors.length === 0
                ? "No clashes found that night"
                : competitors
                    .slice(0, 3)
                    .map((c) => [c.name, c.platform].filter(Boolean).join(" · "))
                    .join("; ")
            }
          />
          <ExpandedLine
            L={L}
            icon="clock"
            label="Timing"
            text={
              timing !== undefined
                ? `${timing.label ?? ""} — ${timing.detail ?? ""}`
                : [days !== null ? `${days} days to promote` : null, weekday]
                    .filter(Boolean)
                    .join(" · ")
            }
          />
          {typeof checkinPct === "number" ? (
            <ExpandedLine
            L={L}
              icon="scan"
              label="No-shows"
              text={`Your past RSVPs: about ${checkinPct}% checked in`}
            />
          ) : null}
          {fixes.map((fix, i) => (
            <ExpandedLine L={L} key={`${fix.title ?? ""}-${i}`} icon="target" label="Fix" text={fix.title ?? ""} />
          ))}
          {intel.sessionHonesty != null ? <Text style={[styles.note, L && light.note]}>{intel.sessionHonesty}</Text> : null}
          <View style={styles.footer}>
            <Text style={[styles.note, L && light.note]}>
              {hasNumber
                ? generatedAt !== undefined
                  ? `Checked ${formatRelativeTime(generatedAt)}`
                  : ""
                : "No headcount yet"}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="See full forecast"
              hitSlop={8}
              onPress={openReport}
              style={styles.fixAction}
            >
              <Text style={[styles.tinyAction, L && light.tinyAction]}>See full forecast</Text>
              <Icon name="chevR" size={14} color={L ? color.paperUi.text2 : color.text2} />
            </Pressable>
          </View>
        </Animated.View>
      ) : null}
    </View>,
  );
};

const ExpandedLine: React.FC<{ icon: IconName; label: string; text: string; L?: boolean }> = ({
  icon,
  label,
  text,
  L = false,
}) =>
  text.trim().length === 0 ? null : (
    <View style={styles.line}>
      <Icon name={icon} size={16} color={L ? color.paperUi.text2 : color.text2} />
      <Text style={[styles.lineLabel, L && light.lineLabel]}>{label}</Text>
      <Text style={[styles.lineText, L && light.lineText]} numberOfLines={1}>
        {text}
      </Text>
    </View>
  );

const styles = StyleSheet.create({
  card: { marginBottom: space[4] },
  content: { gap: 6 },
  stack: { gap: 6 },
  flex: { flex: 1 },
  slimRow: { flexDirection: "row", alignItems: "center", gap: space[2], minHeight: 36 },
  slimText: { ...type.small, color: color.text1, flex: 1 },
  slimAction: {
    paddingHorizontal: space[3],
    minHeight: 32,
    borderRadius: radius.full,
    backgroundColor: color.fill.status,
    alignItems: "center",
    justifyContent: "center",
  },
  slimActionText: { ...type.caption, fontWeight: "600", color: color.text1 },
  shimmer: {
    height: 28,
    width: "55%",
    borderRadius: radius.sm,
    backgroundColor: color.fill.tile,
    overflow: "hidden",
  },
  shimmerBand: { width: 120, height: "100%", backgroundColor: color.fill.quietHover },
  headRow: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: space[2], minHeight: 32 },
  range: { ...type.h1, fontWeight: "700", color: color.text1, fontVariant: ["tabular-nums"] },
  unit: { ...type.small, color: color.text2, flexShrink: 1 },
  insufficient: { fontSize: 17, lineHeight: 24, fontWeight: "600", color: color.text1 },
  pill: {
    paddingVertical: 4,
    paddingHorizontal: space[2],
    borderRadius: radius.full,
    backgroundColor: color.fill.status,
  },
  pillEarly: { backgroundColor: color.warningTint },
  pillText: { fontSize: 11, lineHeight: 14, fontWeight: "600", letterSpacing: 0.6, color: color.text2 },
  meter: { flexDirection: "row", alignItems: "flex-end", gap: 2, marginLeft: "auto" },
  bar: { width: 3, borderRadius: 1, backgroundColor: color.text4 },
  barOn: { backgroundColor: color.text1 },
  basisRow: { flexDirection: "row", alignItems: "center", gap: space[2] },
  basis: { fontSize: 12, lineHeight: 16, color: color.text3, flex: 1 },
  fit: {
    paddingVertical: 3,
    paddingHorizontal: space[2],
    borderRadius: radius.full,
    backgroundColor: color.fill.status,
  },
  fitFull: { backgroundColor: color.successTint },
  fitText: { fontSize: 12, lineHeight: 16, fontWeight: "600", color: color.text1 },
  fitTextFull: { color: color.successText },
  fitTextSpare: { color: color.text2 },
  tinyAction: { fontSize: 12, lineHeight: 16, fontWeight: "600", color: color.text1 },
  fixRow: { flexDirection: "row", alignItems: "center", gap: space[2], minHeight: 36 },
  fixText: { ...type.small, color: color.text1, flex: 1 },
  fixAction: { flexDirection: "row", alignItems: "center", gap: 2, minHeight: 32 },
  divider: { height: StyleSheet.hairlineWidth, backgroundColor: color.line },
  detailsRow: { flexDirection: "row", alignItems: "center", gap: space[2], minHeight: 36 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 6, flex: 1 },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingVertical: 3,
    paddingLeft: 5,
    paddingRight: 7,
    borderRadius: radius.full,
    backgroundColor: color.fill.status,
  },
  chipWarn: { backgroundColor: color.warningTint },
  chipText: { fontSize: 12, lineHeight: 16, fontWeight: "600", color: color.text2 },
  chipTextWarn: { color: color.warningText },
  expanded: { gap: 6 },
  why: { ...type.caption, color: color.text2 },
  line: { flexDirection: "row", alignItems: "center", gap: space[2] },
  lineLabel: { ...type.caption, color: color.text2, width: 70 },
  lineText: { ...type.small, color: color.text1, flex: 1 },
  footer: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space[2] },
  note: { fontSize: 12, lineHeight: 16, color: color.text3 },
});

/** Light (paper/ink) overrides from designSystem's #4764 paper tokens. */
const light = StyleSheet.create({
  card: {
    backgroundColor: color.paperUi.card,
    borderRadius: radius.lg,
    padding: space[3],
    shadowColor: color.paperUi.text1,
    shadowOpacity: 0.06,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
  },
  slimText: { color: color.paperUi.text1 },
  slimAction: { backgroundColor: color.paperUi.canvas },
  slimActionText: { color: color.paperUi.text1 },
  shimmer: { backgroundColor: color.paperUi.canvas },
  range: { color: color.paperUi.text1 },
  unit: { color: color.paperUi.text2 },
  insufficient: { color: color.paperUi.text1 },
  pill: { backgroundColor: color.paperUi.canvas },
  pillEarly: { backgroundColor: color.onPaper.warningFill },
  pillText: { color: color.paperUi.text2 },
  bar: { backgroundColor: color.paperUi.line },
  barOn: { backgroundColor: color.paperUi.text1 },
  // Seth 12 Dec: light-theme notes use the darker grey (text3 fails AA on white).
  basis: { color: color.paperUi.text2 },
  fit: { backgroundColor: color.paperUi.canvas },
  fitFull: { backgroundColor: color.paperUi.successFill },
  fitText: { color: color.paperUi.text1 },
  fitTextFull: { color: color.onPaper.success },
  fitTextSpare: { color: color.paperUi.text2 },
  tinyAction: { color: color.paperUi.text1 },
  fixText: { color: color.paperUi.text1 },
  divider: { backgroundColor: color.paperUi.line },
  chip: { backgroundColor: color.paperUi.canvas },
  chipWarn: { backgroundColor: color.onPaper.warningFill },
  chipText: { color: color.paperUi.text2 },
  chipTextWarn: { color: color.onPaper.accent },
  why: { color: color.paperUi.text2 },
  lineLabel: { color: color.paperUi.text2 },
  lineText: { color: color.paperUi.text1 },
  note: { color: color.paperUi.text2 },
});

export default TurnoutCompactCard;
