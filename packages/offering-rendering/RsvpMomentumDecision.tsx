/**
 * RsvpMomentumDecision — ORCH-1157 [rsvp-public-redesign] · Direction C "Momentum".
 *
 * The ONE shared, pure-presentational RSVP hero consumed by every surface:
 *   - buyer-web + business iOS/Android via `RsvpPublicBody`
 *   - consumer iOS/Android via the `ConsumerEventDetailScreen` RSVP branch
 *   - business-web draft preview (honest goingCount=0 zero-state)
 *
 * It renders, per the approved Direction-C mockup:
 *   (1) the GOING-MOMENTUM unit — oversized going COUNT + "going", an honest
 *       derived sub-line (spots-left / open-invite / full+waitlist), a capacity
 *       METER, and a privacy-gated guest cluster (real avatar photos where the
 *       server-filtered sample provides them, honest glyph disks everywhere
 *       else) that remains a COUNT motif — never names; and
 *   (2) the GOING / MAYBE / CAN'T decision control as the thumb-zone hero
 *       (floating-dock on phone, sticky-panel on desktop, inline as fallback).
 *
 * WHY this exists (read before editing):
 *   - RSVP is TICKETLESS. There is NO price, NO "Reserve"/"Get tickets", NO cart,
 *     NO /checkout anywhere on any RSVP surface (I-PROPOSED-1157-RSVP-NO-CHECKOUT-
 *     AFFORDANCE). Do not add one.
 *   - Social proof is HONEST + PRIVACY-GATED (ORCH-1340): going COUNT +
 *     capacity meter + a guest cluster whose photos render ONLY from the
 *     server-filtered `SocialProofSummary.sample` (visibility public|friends,
 *     avatar-bearing, blocked pairs excluded per authed viewer, empty under
 *     privateGuestList — D1/D2/D9). The glyph disk is the honest loading/
 *     fallback/anonymous state, and a PRIVATE guest is INDISTINGUISHABLE from
 *     a guest with no photo or a failed photo load — deliberately. The props
 *     surface carries the avatar sample + the onSeeWhosGoing tap callback but
 *     NEVER a guest name / maybeCount / waitlistCount field — names live ONLY
 *     in the authed guest-list sheet (ORCH-1341). We store NO public maybe
 *     count and NO public waitlist count, so none is ever rendered
 *     (constitution rule 9 — missing is hidden, never faked). The cluster
 *     renders exclusively through the shared GuestAvatarCluster (the ONE
 *     photo-rendering owner) — this file still contains no <Image> of its own.
 *     (I-PROPOSED-1340-GUEST-IDENTITY-PRIVACY-GATED; the ADDRESS-privacy half
 *     of the retired 1157 invariant survives verbatim as
 *     I-PROPOSED-1157-ADDRESS-PRIVACY, untouched by this component.)
 *   - The brand THEME ACCENT is the "loudness dial": the meter, cluster, going
 *     button and kicker dot all derive their color from `palette.accent` /
 *     `palette.accentWash`, never a hardcoded hue (I-PROPOSED-1157-RSVP-USES-
 *     BRAND-THEME-DIAL) — so the same layout reads right from a corporate mixer to
 *     a club-night with no layout change.
 *   - The decision is the HERO — it is rendered docked/sticky, never buried
 *     mid-body (I-PROPOSED-1157-RSVP-DECISION-IS-HERO).
 *   - ORCH-1339 (D2 display gates): `hideRemainingCount` derives the momentum with
 *     a null DISPLAY capacity (sub-line flips to "Open invite", fixed low meter;
 *     the going count stays) and `privateGuestList` suppresses the WHOLE guest
 *     cluster block — disks AND the "See who's going" affordance (nothing
 *     replaces it). Both flags are SERVER-authoritative and forwarded
 *     per-surface via RsvpOfferingConfig; ctaState/decision math never reads them.
 *
 * Pure: react-native + react-native-svg + the shared ThemePalette/ResolvedTheme
 * only. NO data fetch, NO React Query, NO app `src/` import
 * (I-MOR-0827-PACKAGE-ISOLATION). Renders on react-native-web AND native RN.
 * Android: every card fill is OPAQUE (Platform.select, fill ≥0.92, overflow:'hidden',
 * no Android shadow under a rounded fill) per ANDROID_GLASS_USES_OPAQUE_FALLBACK.
 */

import React, { useEffect, useRef } from "react";
import {
  Animated,
  Easing,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import Svg, { Circle, Path } from "react-native-svg";

import {
  boldFontFamily,
  opaqueAccentWashColor,
  opaqueSurfaceColor,
  type ThemePalette,
} from "./themePalette";
import { type ResolvedTheme } from "./designTokens";
import { type RsvpCtaState } from "./offeringCta";
// issue #4420 — the confirmed card's tick springs in unless motion is reduced.
import { useReduceMotionPreference } from "./useReduceMotionPreference";
import { ThemeAccentGradientLayer } from "./ThemeAccentFill";
// ORCH-1340 — the ONE shared disk system (photo|glyph|+N|see-row); the entry
// type is the 1338 frozen shape that physically cannot carry names.
import { GuestAvatarCluster } from "./GuestAvatarCluster";
import { type SocialProofSampleEntry } from "./socialProofTypes";

// Pure, dep-free momentum derivation (Deno/node-testable; no renderer).
import {
  deriveMomentum,
  rsvpCapacityChipLabel,
  rsvpMomentumSubLabel,
} from "./rsvpMomentum";
// ORCH-1292 — the party chips now resolve to CANONICAL labels (via the shared
// in-package resolver), matching the pills row — not the humanized partyTypeLabel.
import { taxonomyLabel } from "./taxonomyLabels";
import { accentFill, accentFillWithBorder, accentIcon, accentOutline, themeFontFace } from "./themeAccentStyle";
import { useAccentStroke } from "./LucideIcons";

// ───────────────────────── presentational types ─────────────────────────────

/** The guest's own resolvable RSVP state (mirror of RsvpPublicBody). */
export type RsvpGuestStatus =
  | "going"
  | "not_going"
  | "waitlisted"
  | "maybe"
  | null;
export type RsvpGuestApproval = "pending" | "approved" | null;

export type RsvpMomentumVariant = "inline" | "sticky-panel" | "floating-dock";

// ───────────────────────────── props contract ───────────────────────────────

export interface RsvpMomentumDecisionProps {
  palette: ThemePalette;
  theme: ResolvedTheme;
  /**
   * Confirmed-going headcount (each going+approved guest + their plus_count).
   * issue #3827 going-box — `null` = withheld (private list) or not known yet
   * (loading, missing row). A null count never renders and is never 0.
   */
  goingCount: number | null;
  /**
   * issue #3827 going-box — guests on the host's own list. Added to the going
   * NUMBER only; the meter, spots left and full stay on the real count.
   */
  extraGuestCount?: number;
  /**
   * issue #3827 going-box — the server's full flag (real count only). Used for
   * the capacity chip shown when the going box is absent.
   */
  capacityFull?: boolean;
  /** Capacity cap; null = unlimited (no scarcity language). */
  capacity: number | null;
  /** From resolveRsvpCta (single owner of the CTA state machine). */
  ctaState: RsvpCtaState;
  guestStatus: RsvpGuestStatus;
  guestApproval: RsvpGuestApproval;
  /** Canonical party-type slugs (chips). [] → no chip row. */
  partyTypes: string[];
  /** Plus-ones stepper (RsvpPublicBody owns the count on the contact-form path). */
  allowPlusOnes: boolean;
  plusOnesMax: number;
  plusCount: number;
  onPlusChange: (n: number) => void;
  /** Waitlist is ON for this event (drives the Going→"Join waitlist" variant). */
  waitlistEnabled: boolean;
  submitting: boolean;
  /** #3416 FINDING-1 — the guest's existing reply is still unknown: no decision is live. */
  locked?: boolean;
  /**
   * Going / Maybe both need a reachable guest. On buyer-web the contact form
   * (RsvpPublicBody) gates this; on consumer the logged-in JWT supplies it.
   * When false, tapping Going/Maybe still calls back so the host can surface the
   * "add your details" hint — the control is not disabled into a dead end.
   */
  contactReady: boolean;
  onGoing: () => void;
  onMaybe: () => void;
  onNotGoing: () => void;
  variant: RsvpMomentumVariant;
  /**
   * When true, render the host row + momentum unit ABOVE the decision (the
   * desktop sticky-panel + the consumer inline body both want the momentum here).
   * The phone floating-dock passes false (momentum lives inline in the body, the
   * dock is the decision only).
   */
  showMomentum: boolean;
  /**
   * When false, the Going / Maybe / Can't decision block is NOT rendered (the
   * momentum unit only). The phone `inline` body mount passes false — the
   * decision lives ONCE in the floating dock there (mockup line 177:
   * `.decision-host.inbody { display:none }`). Default true so the dock + the
   * desktop sticky-panel (the single mount on those surfaces) keep the decision.
   * Without this, the inline body would emit a SECOND, dead Going/Maybe/Can't row
   * with no-op handlers (Constitution rule 1 — no dead taps).
   */
  showDecision?: boolean;
  /**
   * ORCH-1163 §H.5 — when true, the built-in bare-integer plus-ones stepper is NOT
   * rendered (the shared `RsvpOfferingBody` owns the per-guest contact mini-forms +
   * its own stepper instead, since each plus-one now needs name+email+phone, not a
   * count). Default false preserves the ORCH-1157 stepper for any legacy caller.
   */
  hideStepper?: boolean;
  /**
   * issue #4508 1.7 — the unresolved Going button's text ("RSVP for 3" when
   * the guest is bringing people). Absent ⇒ "Going".
   */
  goingIdleLabel?: string;
  /**
   * The host row (avatar + "Hosted by X") for the sticky-panel. Optional —
   * RsvpPublicBody renders its own brand chip in the body on phone.
   */
  hostRow?: React.ReactNode;
  /**
   * ORCH-1339 (D2) — suppress the anonymous glyph cluster (server-authoritative
   * host gate). Count / sub-line / meter / decision are unaffected.
   */
  privateGuestList?: boolean;
  /**
   * ORCH-1339 (D2) — hide scarcity for DISPLAY: the momentum derives with a null
   * display capacity ("Open invite" sub-line + fixed low meter; count kept).
   * ctaState/decision capacity truth stays upstream in resolveRsvpCta.
   */
  hideRemainingCount?: boolean;
  /**
   * ORCH-1340 — the server-filtered avatar sample (`SocialProofSummary.sample`,
   * 1338 frozen shape: avatarUrl + isMinglaUser ONLY). Photos fill the leading
   * cluster disks; [] (default) keeps the all-glyph cluster. The payload IS the
   * privacy boundary — no guest name can ever reach this card.
   */
  guestSample?: ReadonlyArray<SocialProofSampleEntry>;
  /**
   * ORCH-1340 — present ⇒ the cluster block becomes ONE pressable group with
   * the visible "See who's going" row (ORCH-1341 wires the consumer sheet,
   * ORCH-1342 the web gate). Absent ⇒ today's inert cluster: non-pressable
   * View, no see-row, NO dead tap (Constitution #1).
   */
  onSeeWhosGoing?: () => void;
  /** Optional microcopy under the decision (e.g. "Anyone with the link can RSVP"). */
  micro?: string;
  /**
   * A short "what's still missing" message shown directly above the buttons
   * after a Going / Maybe tap could not go through (e.g. "Add your name and
   * email above to RSVP."). Rendered next to the control the guest tapped
   * because the contact fields are usually scrolled far above it. Announced on
   * web through role="alert"; native hosts announce it once themselves.
   */
  validationHint?: string | null;
  /** Duplicated controls share one recovery announcement owner. */
  announceHint?: boolean;
  /**
   * An optional secondary action under the decision — the resolved guest's
   * "View your pass". Absent ⇒ nothing renders.
   */
  secondaryAction?: { label: string; onPress: () => void; testID?: string } | null;
  /**
   * Ref to the decision block, so a surface can tell whether this inline copy
   * is on screen (the phone floating bar only shows while it is not).
   */
  decisionRef?: React.Ref<View>;
  /** testID prefix for the going / maybe / not-going buttons + nodes. */
  goingTestID?: string;
  maybeTestID?: string;
  notGoingTestID?: string;
  testID?: string;
}

// ─────────────────────────────── glyphs (SVG) ───────────────────────────────
// The faceless PersonGlyph moved INTO GuestAvatarCluster.tsx (ORCH-1340) — the
// disk system's single home. Only the decision-button glyphs remain here.

const CheckGlyph: React.FC<{ color: string }> = ({ color }) => (
  <Svg width={20} height={20} viewBox="0 0 24 24" fill="none">
    <Path d="M5 13l4 4L19 7" stroke={color} strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" />
  </Svg>
);
const MaybeGlyph: React.FC<{ color: string; gradient?: readonly [string, string] }> = ({
  color,
  gradient,
}) => {
  const { stroke, defs } = useAccentStroke(color, gradient);
  return (
    <Svg width={20} height={20} viewBox="0 0 24 24" fill="none">
      {defs}
      <Circle cx={12} cy={12} r={9} stroke={stroke} strokeWidth={2.2} />
      <Path d="M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.8.4-1 .9-1 1.7" stroke={stroke} strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" />
      <Path d="M12 17h.01" stroke={stroke} strokeWidth={2.4} strokeLinecap="round" />
    </Svg>
  );
};
const XGlyph: React.FC<{ color: string }> = ({ color }) => (
  <Svg width={20} height={20} viewBox="0 0 24 24" fill="none">
    <Path d="M6 6l12 12M18 6L6 18" stroke={color} strokeWidth={2.2} strokeLinecap="round" />
  </Svg>
);
const ClockGlyph: React.FC<{ color: string }> = ({ color }) => (
  <Svg width={20} height={20} viewBox="0 0 24 24" fill="none">
    <Circle cx={12} cy={12} r={9} stroke={color} strokeWidth={2.2} />
    <Path d="M12 7v5l3 2" stroke={color} strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" />
  </Svg>
);
// The UNRESOLVED Going glyph ("add me"). The check mark is reserved for the
// guest's own confirmed state ("You're going") so a guest who has not replied
// never sees a control that looks already selected.
const UserPlusGlyph: React.FC<{ color: string }> = ({ color }: { color: string }) => (
  <Svg width={20} height={20} viewBox="0 0 24 24" fill="none">
    <Path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" stroke={color} strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" />
    <Circle cx={9} cy={7} r={4} stroke={color} strokeWidth={2.2} />
    <Path d="M19 8v6M22 11h-6" stroke={color} strokeWidth={2.2} strokeLinecap="round" />
  </Svg>
);
const ListGlyph: React.FC<{ color: string }> = ({ color }) => (
  <Svg width={20} height={20} viewBox="0 0 24 24" fill="none">
    <Path d="M4 6h16M4 12h16M4 18h10" stroke={color} strokeWidth={2.2} strokeLinecap="round" />
  </Svg>
);

// Opaque neutral card fill on EVERY platform (ORCH-1163 R4 — was opaque only on
// Android). The translucent `palette.card` rgba bled the page/content through on
// a real web page (no backdrop-filter) and on Android; `opaqueSurfaceColor`
// alpha-composites that token over `palette.page` to a SOLID hex (same tone, no
// see-through). Android keeps its raw opaque `palette.page` (already solid).
// `overflow:'hidden'` still clips the fill under the rounded corners.
// (ANDROID_GLASS_USES_OPAQUE_FALLBACK + the R3.1 web-opaque rationale.)
const opaqueCardFill = (palette: ThemePalette): string =>
  Platform.OS === "android" ? palette.page : opaqueSurfaceColor(palette);

// Opaque accent-TINTED fill (the "Maybe" button + the microcopy pill). The
// opaque equivalent of `palette.accentWash` — a SOLID hex on web/iOS/Android
// (composited over the page) so the accent tint survives AND there is no
// see-through. Used on every platform so "Maybe" stays visually distinct from
// the neutral "Can't go" everywhere (a bare page fill would collapse them).
const opaqueAccentFill = (palette: ThemePalette): string =>
  opaqueAccentWashColor(palette);

// ─────────────────────────────── component ──────────────────────────────────

export const RsvpMomentumDecision: React.FC<RsvpMomentumDecisionProps> = ({
  palette,
  theme,
  goingCount,
  capacity,
  ctaState,
  guestStatus,
  guestApproval,
  partyTypes,
  allowPlusOnes,
  plusOnesMax,
  plusCount,
  onPlusChange,
  waitlistEnabled,
  submitting,
  locked = false,
  contactReady,
  onGoing,
  onMaybe,
  onNotGoing,
  variant,
  showMomentum,
  showDecision = true,
  hideStepper = false,
  goingIdleLabel = "Going",
  privateGuestList = false,
  hideRemainingCount = false,
  extraGuestCount = 0,
  capacityFull = false,
  guestSample = [],
  onSeeWhosGoing,
  hostRow,
  micro,
  validationHint = null,
  announceHint = true,
  secondaryAction = null,
  decisionRef = undefined,
  goingTestID,
  maybeTestID,
  notGoingTestID,
  testID,
}) => {
  const boldFamily = boldFontFamily(theme);
  const boldFace = themeFontFace(boldFamily);
  // Explicitly typed: a `= null` default alone narrows these to `null` in
  // hosts whose type-check cannot resolve react (mingla-business's tsconfig).
  const hintText = validationHint as string | null;
  const passAction = secondaryAction as RsvpMomentumDecisionProps["secondaryAction"];
  // ORCH-1339 (D2) — hideRemainingCount nulls the DISPLAY capacity only.
  // issue #3827 going-box — a withheld (null) count derives as 0 here, but
  // `unitVisible` below never renders the unit for it; extras ride beside it.
  const momentum = deriveMomentum(goingCount ?? 0, hideRemainingCount ? null : capacity, extraGuestCount);
  // The rendered sub-line adds the real capacity to the zero-state ("Be the
  // first to RSVP · 80 spots") and says "Full" when the waitlist is off. The
  // same DISPLAY capacity rule applies, so "Hide the spots-left count" hides it.
  const momentumSubLabel = rsvpMomentumSubLabel(
    goingCount ?? 0,
    hideRemainingCount ? null : capacity,
    { waitlistEnabled, extraGuestCount },
  );
  // issue #3827 going-box — R-1/R-2: the going box renders only when the list
  // is not private, the count is known, and somebody (real or on the host's
  // own list) is going. Never "0 going", never "Be the first to RSVP".
  const unitVisible =
    !privateGuestList && goingCount !== null && momentum.displayCount > 0;
  // issue #3827 going-box — R-4: with no box, one capacity chip carries the
  // total or the full state. It never reveals how many are going.
  const capacityChipLabel = unitVisible
    ? null
    : rsvpCapacityChipLabel({
        displayCapacity: hideRemainingCount ? null : capacity,
        capacityFull,
        waitlistEnabled,
      });

  // Kicker dot pulse (1.8s) + meter fill width transition (0.5s ease) — subtle.
  // isInteraction:false — a looping/animating timing on the RSVP page must NOT hold an
  // InteractionManager handle, or runAfterInteractions starves page-wide on web: react-native-web
  // nullifies useNativeDriver (no native module) → isInteraction defaults TRUE → the never-ending
  // loop keeps a handle open forever and the interaction queue never drains. isInteraction is
  // scheduling-only (NOT visual) — the pulse looks identical. Ref ORCH-1299/1300/1303.
  const pulse = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 1, duration: 900, easing: Easing.inOut(Easing.ease), useNativeDriver: true, isInteraction: false }),
        Animated.timing(pulse, { toValue: 0, duration: 900, easing: Easing.inOut(Easing.ease), useNativeDriver: true, isInteraction: false }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [pulse]);
  const dotScale = pulse.interpolate({ inputRange: [0, 1], outputRange: [1, 1.6] });
  const dotOpacity = pulse.interpolate({ inputRange: [0, 1], outputRange: [1, 0.5] });

  const meterWidth = useRef(new Animated.Value(momentum.meterPercent)).current;
  useEffect(() => {
    Animated.timing(meterWidth, {
      toValue: momentum.meterPercent,
      duration: 500,
      easing: Easing.out(Easing.ease),
      useNativeDriver: false,
      // isInteraction:false — this timing re-fires on every going-count change; without it each
      // run holds a ~500ms InteractionManager handle (useNativeDriver:false ⇒ isInteraction TRUE
      // on ALL platforms), transiently re-starving runAfterInteractions. Scheduling-only, not
      // visual — the meter fill is identical. Ref ORCH-1303.
      isInteraction: false,
    }).start();
  }, [meterWidth, momentum.meterPercent]);
  const meterFillWidth = meterWidth.interpolate({
    inputRange: [0, 100],
    outputRange: ["0%", "100%"],
  });

  // ── resolved guest states (mirror RsvpPublicBody) ──
  const goingResolved = guestStatus === "going" && guestApproval === "approved";
  const pendingResolved = guestApproval === "pending";
  const notGoingResolved = guestStatus === "not_going";
  const waitlistedResolved = guestStatus === "waitlisted";
  const maybeResolved = guestStatus === "maybe";

  const goingIsWaitlist = ctaState === "waitlist" && !waitlistedResolved && !goingResolved;
  // Missing contact details do NOT disable Going / Maybe: the tap is how the
  // guest is shown what is missing (the host scrolls to the first unfinished
  // field and shows `validationHint`). Painting them disabled while they still
  // respond was both misleading and announced as "dimmed" to screen readers.
  const goingDisabled =
    submitting ||
    locked ||
    goingResolved ||
    pendingResolved ||
    waitlistedResolved ||
    (ctaState === "full" && !waitlistEnabled);
  const maybeDisabled =
    submitting || locked || goingResolved || pendingResolved || waitlistedResolved || maybeResolved;
  const needsDetailsHint = contactReady ? undefined : "Add your details above first";
  // The guest's OWN confirmed "going" is the only selected state: accent fill +
  // check mark. An unresolved Going is a primary action with an "add me" glyph.
  const goingFilled = goingResolved || !goingDisabled;

  const goingLabel = goingResolved
    ? "You're going"
    : goingIsWaitlist
      ? submitting
        ? "Joining…"
        : "Join waitlist"
      : pendingResolved
        ? "Awaiting approval"
        : waitlistedResolved
          ? "On the waitlist"
          : submitting
            ? "Saving…"
            : goingIdleLabel;

  // issue #4420 — the inline mount (with the momentum) gets the roomy big
  // answers; the compact floating card keeps its one-row three buttons.
  const roomy = showMomentum;
  const goingSub = goingResolved || pendingResolved || waitlistedResolved
    ? null
    : goingIsWaitlist
      ? "Get the next spot"
      : ctaState === "full" && !waitlistEnabled
        ? "This one is full"
        : plusCount > 0
          ? "Hold our spots"
          : "Hold my spot";
  const reduceMotion = useReduceMotionPreference();
  const tickIn = useRef(new Animated.Value(reduceMotion ? 1 : 0)).current;
  useEffect(() => {
    if (!goingResolved) return undefined;
    if (reduceMotion) {
      tickIn.setValue(1);
      return undefined;
    }
    tickIn.setValue(0);
    const anim = Animated.timing(tickIn, {
      toValue: 1,
      duration: 480,
      delay: 120,
      easing: Easing.out(Easing.ease),
      useNativeDriver: true,
      isInteraction: false,
    });
    anim.start();
    return () => anim.stop();
  }, [goingResolved, reduceMotion, tickIn]);
  const tickScale = tickIn.interpolate({ inputRange: [0, 1], outputRange: [0.55, 1] });

  // ── party-type vibe chips (accent-wash pills; glyph-free, per the mockup) ──
  const chips =
    partyTypes.length > 0 || capacityChipLabel !== null ? (
      <View style={styles.chips} testID="orch-1157-rsvp-chips">
        {partyTypes.map((slug) => (
          <View
            key={slug}
            style={[
              styles.chip,
              {
                backgroundColor: palette.accentWash,
                borderColor: palette.panelBorder,
              },
            ]}
          >
            <Text style={[styles.chipText, { color: palette.primaryText }]}>
              {taxonomyLabel(slug)}
            </Text>
          </View>
        ))}
        {capacityChipLabel !== null ? (
          <View
            style={[
              styles.chip,
              {
                backgroundColor: palette.accentWash,
                borderColor: palette.panelBorder,
              },
            ]}
            testID="issue-3827-rsvp-capacity-chip"
          >
            <Text style={[styles.chipText, { color: palette.primaryText }]}>
              {capacityChipLabel}
            </Text>
          </View>
        ) : null}
      </View>
    ) : null;

  // ── the momentum unit (count + meter + faceless cluster) ──
  const momentumUnit = (
    <View
      style={[
        styles.momentum,
        { backgroundColor: opaqueCardFill(palette), borderColor: palette.panelBorder },
      ]}
      testID="orch-1157-rsvp-momentum"
    >
      <View style={styles.momTop}>
        <Text
          style={[styles.momCount, { color: palette.primaryText, ...boldFace }]}
          testID="orch-1157-rsvp-going-count"
          accessibilityLabel={`${momentum.displayCount} people going`}
        >
          {momentum.displayCount}
        </Text>
        <Text style={[styles.momLabel, { color: palette.secondaryText }]}>going</Text>
      </View>
      <Text style={[styles.momSub, { color: palette.tertiaryText }]} testID="orch-1157-rsvp-momentum-sub">
        {momentumSubLabel}
      </Text>
      {/* capacity meter — accent-gradient fill (theme dial). issue #3827
          going-box — the fill is the REAL count only, and no empty track is
          drawn beside a shown capacity when nobody real is going yet. */}
      {momentum.showMeter ? (
        <View style={[styles.meterTrack, { backgroundColor: palette.panelBorder }]}>
          <Animated.View
            style={[
              styles.meterFill,
              { width: meterFillWidth, ...accentFill(palette) },
            ]}
            testID="orch-1157-rsvp-meter"
          />
        </View>
      ) : null}
      {/* guest cluster (ORCH-1340) — photos ONLY from the server-filtered
          sample; the glyph disk is the loading/fallback/anonymous state and
          private ≡ no-photo ≡ failed-photo by design. Rendered exclusively
          through the shared GuestAvatarCluster (single photo owner). Hidden
          entirely at goingCount=0. ORCH-1339 (D2) — privateGuestList
          suppresses the WHOLE block, see-who's-going affordance included. */}
      {momentum.hasGoing && !privateGuestList ? (
        <GuestAvatarCluster
          palette={palette}
          theme={theme}
          shownCount={momentum.shownAvatars}
          overflowCount={momentum.overflowCount}
          goingCount={momentum.displayCount}
          guestSample={guestSample}
          clusterNote="are pulling up"
          chipFill={opaqueCardFill(palette)}
          onSeeWhosGoing={onSeeWhosGoing}
          testID="orch-1157-rsvp-cluster"
        />
      ) : null}
    </View>
  );

  // ── the decision control (Going / Maybe / Can't) ──
  // Each button is a glyph + label column, equal width, theme-accent driven.
  const dbtnBase = [styles.dbtn, { backgroundColor: opaqueCardFill(palette), borderColor: palette.panelBorder }];

  const goingGlyph = (
goingIsWaitlist || waitlistedResolved ? (
        <ListGlyph color={goingFilled ? palette.accentText : palette.tertiaryText} />
      ) : pendingResolved ? (
        <ClockGlyph color={goingFilled ? palette.accentText : palette.tertiaryText} />
      ) : goingResolved ? (
        <CheckGlyph color={palette.accentText} />
      ) : (
        <UserPlusGlyph color={goingFilled ? palette.accentText : palette.tertiaryText} />
      )
  );
  const GoingButton = (
    <Pressable
      onPress={onGoing}
      disabled={submitting || goingResolved || pendingResolved || waitlistedResolved || (ctaState === "full" && !waitlistEnabled)}
      accessibilityRole="button"
      accessibilityState={{ disabled: goingDisabled, selected: goingResolved }}
      accessibilityLabel={goingLabel}
      accessibilityHint={goingDisabled ? undefined : needsDetailsHint}
      style={[
        roomy ? styles.bigBtn : styles.dbtn,
        goingFilled
          ? accentFillWithBorder(palette)
          : { backgroundColor: opaqueCardFill(palette), borderColor: palette.panelBorder },
      ]}
      testID={goingTestID ?? "orch-1157-rsvp-going"}
    >
      {roomy ? null : goingGlyph}
      <View style={roomy ? styles.bigLabelRow : styles.compactLabel}>
        {roomy ? goingGlyph : null}
        <Text
          style={[roomy ? styles.bigText : styles.dbtnText, { color: goingFilled ? palette.accentText : palette.tertiaryText, ...boldFace }]}
          numberOfLines={1}
        >
          {goingLabel}
        </Text>
      </View>
      {roomy && goingSub !== null ? (
        <Text
          style={[styles.bigSub, { color: goingFilled ? palette.accentText : palette.tertiaryText }]}
          numberOfLines={1}
        >
          {goingSub}
        </Text>
      ) : null}
    </Pressable>
  );

  const maybeGlyph = (
    <MaybeGlyph {...(maybeDisabled ? { color: palette.tertiaryText } : accentIcon(palette))} />
  );
  const MaybeButton = (
    <Pressable
      onPress={onMaybe}
      disabled={submitting || maybeResolved || goingResolved || pendingResolved || waitlistedResolved}
      accessibilityRole="button"
      accessibilityState={{ disabled: maybeDisabled }}
      accessibilityLabel="Maybe"
      accessibilityHint={maybeDisabled ? undefined : needsDetailsHint}
      style={[
        roomy ? styles.bigBtn : styles.dbtn,
        maybeDisabled
          ? // disabled: OPAQUE neutral surface + dimmed text/border (no see-through).
            { backgroundColor: opaqueCardFill(palette), borderColor: palette.panelBorder }
          : // active: OPAQUE accent-tinted fill + accent border + accent text.
            accentOutline(palette, {
              background: opaqueAccentFill(palette),
              opaqueBackground: opaqueAccentFill(palette),
            }),
      ]}
      testID={maybeTestID ?? "orch-1157-rsvp-maybe"}
    >
      {roomy ? null : maybeGlyph}
      <View style={roomy ? styles.bigLabelRow : styles.compactLabel}>
      {roomy ? maybeGlyph : null}
      <Text
        style={[
          roomy ? styles.bigText : styles.dbtnText,
          { color: maybeDisabled ? palette.tertiaryText : palette.accent, ...boldFace },
        ]}
        numberOfLines={1}
      >
        Maybe
      </Text>
      </View>
      {roomy && !maybeResolved ? (
        <Text style={[styles.bigSub, { color: palette.secondaryText }]} numberOfLines={1}>
          Remind me
        </Text>
      ) : null}
    </Pressable>
  );

  // issue #4420 — in the roomy inline mount "Can't go" is a quiet text
  // button under the two big answers (design file → P.rsvp); the compact
  // floating card keeps it as the third button.
  const NotGoingButton = (
    <Pressable
      onPress={onNotGoing}
      disabled={submitting || locked}
      accessibilityRole="button"
      accessibilityLabel="Can't go"
      style={roomy ? styles.linkBtn : [...dbtnBase]}
      testID={notGoingTestID ?? "orch-1157-rsvp-not-going"}
    >
      {roomy ? null : <XGlyph color={palette.secondaryText} />}
      <Text
        style={[
          roomy ? styles.linkText : styles.dbtnText,
          { color: palette.secondaryText, ...boldFace },
        ]}
        numberOfLines={1}
      >
        Can't go
      </Text>
    </Pressable>
  );

  // The button set depends on the resolved guest state (no dead ends):
  //  - pending → single disabled "Awaiting approval"
  //  - waitlisted → single "On the waitlist" (no maybe/can't toggle on a waitlist row)
  //  - going → "You're going" + Maybe(switch) + Can't (change reply)
  //  - maybe → switch-to-Going + Can't
  //  - not_going → switch-to-Going
  //  - open / full+waitlist → Going(/Join waitlist) + Maybe + Can't
  // issue #4420 — the roomy inline mount lays the answers out as two big
  // buttons with "Can't go" under them, and a confirmed "going" becomes the
  // calm confirmed card (tick, "You're going", change your reply). The set of
  // controls per state is unchanged; only their arrangement is.
  const row = (...buttons: React.ReactNode[]): React.ReactNode => (
    <View style={styles.decisionRow}>{buttons}</View>
  );
  const withNotGoing = (...buttons: React.ReactNode[]): React.ReactNode =>
    roomy ? (
      <View style={styles.roomyStack}>
        {row(...buttons)}
        {NotGoingButton}
      </View>
    ) : (
      row(...buttons, NotGoingButton)
    );
  let decisionButtons: React.ReactNode;
  if (pendingResolved) {
    decisionButtons = row(GoingButton);
  } else if (waitlistedResolved) {
    decisionButtons = row(GoingButton);
  } else if (notGoingResolved) {
    decisionButtons = row(GoingButton);
  } else if (maybeResolved) {
    decisionButtons = withNotGoing(GoingButton);
  } else if (goingResolved) {
    decisionButtons = roomy ? (
      <View
        style={[
          styles.doneCard,
          { backgroundColor: opaqueCardFill(palette), borderColor: palette.panelBorder },
        ]}
        testID="issue-4420-rsvp-confirmed-card"
      >
        <View
          accessible
          accessibilityRole="text"
          accessibilityLabel={goingLabel}
          accessibilityState={{ disabled: true, selected: true }}
          style={styles.doneHead}
          testID={goingTestID ?? "orch-1157-rsvp-going"}
        >
          <View style={[styles.doneTick, accentFill(palette)]}>
            <ThemeAccentGradientLayer theme={theme} palette={palette} borderRadius={27} />
            <Animated.View style={{ opacity: tickIn, transform: [{ scale: tickScale }] }}>
              <CheckGlyph color={palette.accentText} />
            </Animated.View>
          </View>
          <Text style={[styles.doneTitle, { color: palette.primaryText, ...boldFace }]}>
            {goingLabel}
          </Text>
          {plusCount > 0 ? (
            <Text style={[styles.doneSub, { color: palette.secondaryText }]}>
              {plusCount === 1 ? "You and 1 guest." : `You and ${plusCount} guests.`}
            </Text>
          ) : null}
        </View>
        <Text style={[styles.doneChangeLabel, { color: palette.tertiaryText }]}>
          Change your reply
        </Text>
        {/* Maybe stays offered only while it can still be chosen. */}
        {maybeDisabled ? (
          NotGoingButton
        ) : (
          <View style={styles.decisionRow}>
            {MaybeButton}
            {NotGoingButton}
          </View>
        )}
      </View>
    ) : (
      row(GoingButton, MaybeButton, NotGoingButton)
    );
  } else if (ctaState === "full" && !waitlistEnabled) {
    // Hard-full, no waitlist → Going disabled (informational) + Can't.
    decisionButtons = withNotGoing(GoingButton);
  } else if (goingIsWaitlist) {
    // Full + waitlist → "Join waitlist" + Can't (no Maybe on a full waitlist).
    decisionButtons = withNotGoing(GoingButton);
  } else {
    decisionButtons = withNotGoing(GoingButton, MaybeButton);
  }

  // Plus-ones stepper (only in an unresolved, non-binding state). ORCH-1163: the
  // shared RsvpOfferingBody hides this and renders per-guest contact mini-forms.
  const showStepper =
    allowPlusOnes &&
    !hideStepper &&
    !goingResolved &&
    !pendingResolved &&
    !waitlistedResolved &&
    !maybeResolved &&
    !(ctaState === "full" && !waitlistEnabled);
  const stepper = showStepper ? (
    <View style={[styles.plusRow, { backgroundColor: opaqueCardFill(palette), borderColor: palette.panelBorder }]}>
      <Text style={[styles.plusLabel, { color: palette.secondaryText }]}>Bringing extras?</Text>
      <View style={styles.stepper}>
        <Pressable
          onPress={() => onPlusChange(Math.max(0, plusCount - 1))}
          disabled={plusCount <= 0}
          accessibilityRole="button"
          accessibilityLabel="Remove one extra guest"
          style={[styles.stepBtn, { borderColor: palette.panelBorder }]}
          testID="orch-1157-rsvp-plus-minus"
        >
          <Text style={[styles.stepGlyph, { color: palette.accent }]}>–</Text>
        </Pressable>
        <Text style={[styles.stepCount, { color: palette.primaryText, ...boldFace }]}>+{plusCount}</Text>
        <Pressable
          onPress={() => onPlusChange(Math.min(plusOnesMax, plusCount + 1))}
          disabled={plusCount >= plusOnesMax}
          accessibilityRole="button"
          accessibilityLabel="Add one extra guest"
          style={[styles.stepBtn, { borderColor: palette.panelBorder }]}
          testID="orch-1157-rsvp-plus-plus"
        >
          <Text style={[styles.stepGlyph, { color: palette.accent }]}>+</Text>
        </Pressable>
      </View>
    </View>
  ) : null;

  const decisionBlock = (
    // The ref is spread so hosts that type-check this file without react's JSX
    // types (no `ref` on ViewProps there) see no new diagnostic.
    <View testID="orch-1157-rsvp-decision" {...{ ref: decisionRef }}>
      {stepper}
      {hintText !== null && hintText !== undefined && hintText.length > 0 ? (
        <Text
          style={[
            styles.validationHint,
            { color: palette.primaryText },
            accentOutline(palette, { opaqueBackground: palette.page }),
          ]}
          accessibilityRole={Platform.OS === "web" && announceHint ? "alert" : undefined}
          accessibilityLiveRegion={announceHint ? "polite" : "none"}
          testID="rsvp-decision-validation-hint"
        >
          {hintText}
        </Text>
      ) : null}
      {decisionButtons}
      {micro !== undefined && micro.length > 0 ? (
        // ORCH-1163 R4 — the microcopy sits in a thin self-sizing PILL that HUGS
        // the text (alignSelf:'center', no fixed width), opaque accent-tinted
        // fill + panelBorder, readable on-fill text. Not full-width.
        <View
          style={[
            styles.microPill,
            { backgroundColor: opaqueAccentFill(palette), borderColor: palette.panelBorder },
          ]}
          testID="orch-1163-rsvp-micro-pill"
        >
          <Text style={[styles.micro, { color: palette.secondaryText }]}>{micro}</Text>
        </View>
      ) : null}
      {passAction !== null && passAction !== undefined ? (
        <Pressable
          onPress={passAction.onPress}
          accessibilityRole="button"
          accessibilityLabel={passAction.label}
          style={styles.secondaryAction}
          testID={passAction.testID ?? "rsvp-decision-secondary-action"}
        >
          <Text style={[styles.secondaryActionText, { color: palette.accent, ...boldFace }]}>
            {passAction.label}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );

  // Kicker — "You're invited" (color: inherit = SAME as the title color =
  // palette.primaryText). The pulsing dot stays accent (Seth's approved tweak).
  const kicker = (
    <View style={styles.kickerRow} testID="orch-1157-rsvp-kicker">
      <Animated.View
        style={[
          styles.kickerDot,
          { ...accentFill(palette), transform: [{ scale: dotScale }], opacity: dotOpacity },
        ]}
      />
      <Text style={[styles.kickerText, { color: palette.primaryText, ...boldFace }]}>
        YOU'RE INVITED
      </Text>
    </View>
  );

  return (
    <View
      style={variant === "floating-dock" ? styles.dockWrap : styles.wrap}
      testID={testID ?? "orch-1157-rsvp-momentum-decision"}
    >
      {hostRow}
      {showMomentum ? kicker : null}
      {showMomentum ? chips : null}
      {showMomentum && unitVisible ? momentumUnit : null}
      {showDecision ? decisionBlock : null}
    </View>
  );
};

// Exposed so RsvpPublicBody can render the kicker + chips inline in the body on
// phone (they are part of the momentum unit but visually lead the body).
RsvpMomentumDecision.displayName = "RsvpMomentumDecision";

const styles = StyleSheet.create({
  wrap: { width: "100%" },
  dockWrap: { width: "100%" },

  kickerRow: { flexDirection: "row", alignItems: "center", gap: 7, marginBottom: 8 },
  kickerDot: { width: 7, height: 7, borderRadius: 999 },
  kickerText: { fontSize: 11, fontWeight: "900", letterSpacing: 1.8 },

  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 14 },
  chip: { borderRadius: 999, borderWidth: 1, paddingHorizontal: 13, paddingVertical: 8 },
  chipText: { fontSize: 13, fontWeight: "700" },

  momentum: {
    borderRadius: 20,
    borderWidth: 1,
    padding: 18,
    // ORCH-1358 — momentum card needs top breathing room from the pill
    // cluster; do not remove marginTop.
    marginTop: 16,
    marginBottom: 16,
    overflow: "hidden",
  },
  momTop: { flexDirection: "row", alignItems: "baseline", gap: 8 },
  momCount: { fontSize: 40, fontWeight: "900", letterSpacing: -1.5 },
  momLabel: { fontSize: 14, fontWeight: "700" },
  momSub: { fontSize: 12, fontWeight: "600", marginTop: 4 },
  meterTrack: { height: 8, borderRadius: 999, marginTop: 14, overflow: "hidden" },
  meterFill: { height: "100%", borderRadius: 999 },
  // cluster disk/chip/note styles moved INTO GuestAvatarCluster.tsx (ORCH-1340).

  decisionRow: { flexDirection: "row", gap: 10 },
  dbtn: {
    flex: 1,
    minWidth: 0,
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
    borderRadius: 16,
    borderWidth: 1,
    paddingVertical: 14,
    paddingHorizontal: 6,
    overflow: "hidden",
  },
  dbtnText: { fontSize: 13, fontWeight: "900" },
  // issue #4420 — the roomy inline answers (design file → .duo .big).
  bigBtn: {
    flex: 1,
    minWidth: 0,
    minHeight: 68,
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    borderRadius: 16,
    borderWidth: 1,
    paddingVertical: 14,
    paddingHorizontal: 10,
    overflow: "hidden",
  },
  bigLabelRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  compactLabel: {},
  bigText: { fontSize: 16, fontWeight: "800" },
  bigSub: { fontSize: 12, fontWeight: "500", opacity: 0.85 },
  roomyStack: { gap: 6 },
  linkBtn: {
    alignSelf: "center",
    minHeight: 44,
    paddingHorizontal: 16,
    alignItems: "center",
    justifyContent: "center",
  },
  linkText: { fontSize: 14, fontWeight: "700" },
  doneCard: {
    borderRadius: 18,
    borderWidth: 1,
    padding: 22,
    gap: 12,
    overflow: "hidden",
  },
  doneHead: { alignItems: "center", gap: 8 },
  doneTick: {
    width: 54,
    height: 54,
    borderRadius: 27,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  doneTitle: { fontSize: 18, fontWeight: "800", textAlign: "center" },
  doneSub: { fontSize: 13, lineHeight: 19, textAlign: "center" },
  doneChangeLabel: {
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 1.1,
    textTransform: "uppercase",
    textAlign: "center",
    marginTop: 4,
  },
  // ORCH-1163 R4 — self-sizing pill (hugs the text), centered under the buttons.
  microPill: {
    alignSelf: "center",
    marginTop: 10,
    borderRadius: 999,
    borderWidth: 1,
    paddingHorizontal: 11,
    paddingVertical: 5,
    overflow: "hidden",
  },
  micro: { textAlign: "center", fontSize: 11 },
  validationHint: {
    fontSize: 13,
    fontWeight: "700",
    lineHeight: 18,
    borderLeftWidth: 3,
    paddingLeft: 10,
    marginBottom: 10,
  },
  secondaryAction: {
    alignSelf: "center",
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: 12,
    marginTop: 4,
  },
  secondaryActionText: { fontSize: 14, fontWeight: "800", textDecorationLine: "underline" },

  plusRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderRadius: 14,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 12,
    marginBottom: 10,
    overflow: "hidden",
  },
  plusLabel: { fontSize: 14, fontWeight: "600" },
  stepper: { flexDirection: "row", alignItems: "center" },
  stepBtn: {
    width: 44,
    height: 44,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  stepGlyph: { fontSize: 20, fontWeight: "800", lineHeight: 22 },
  stepCount: { fontSize: 16, fontWeight: "800", minWidth: 40, textAlign: "center" },
});

export default RsvpMomentumDecision;
