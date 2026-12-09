/**
 * QuantityRow — per-ticket-type stepper row for ticket cart UIs.
 *
 * Per ORCH-0847 Phase A2 — extracted from
 * `mingla-business/src/components/checkout/QuantityRow.tsx` so the consumer
 * app's `TicketCartSheet` (Phase C) can render the same UX inside
 * `ExpandedBusinessEventSheet`. Mirrors public-page J-C1 stepper exactly.
 *
 * Ports-and-adapters design — host app supplies:
 *   - `CardComponent` — the surrounding card wrapper (mingla-business: GlassCard;
 *     consumer app: equivalent in its own design system)
 *   - `renderPlusIcon` — host's "+" glyph (the "−" minus is rendered inline as
 *     Unicode U+2212 by this package, matching the original mingla-business
 *     behavior where the Icon set lacked a "minus" glyph)
 *   - `formatCurrency` — host's locale-aware money formatter
 *   - `theme` — color tokens, with sensible mingla-business defaults so callers
 *     can pass `{}` to inherit the original visual
 *
 * Logic preserved verbatim from the original (354 lines):
 *   - sale-window state (saleNotOpen / saleEnded / isDisabled)
 *   - capacity clamps (min, effectiveMax = min(remainingCapacity, maxPurchaseQty))
 *   - "X left" caption when capacity ≤ 5 AND !isUnlimited
 *   - sold-out badge when capacity === 0
 *   - first-add jumps to minPurchaseQty; subsequent adds increment by 1
 *   - decrement to 0 always allowed (deselect)
 *   - haptics.selectionAsync on every stepper tap (silent-fail on Android emulators)
 */

import { offerBadgeSubline, type FreeHint, type PublicTicketOffer } from "./ticketOffer";
import React, { useCallback, useMemo } from "react";
import {
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import * as Haptics from "expo-haptics";
// ORCH-1162 Bug 1 — the pre-sale "Sales open …" date formatter, extracted to a
// pure (unit-testable) module; en-US + hour12 so a meridiem appears.
import { formatSaleDate } from "./quantityRowFormat";

const STEPPER_BTN = 44;
const PLUS_ICON_SIZE = 18;

/**
 * Minimal ticket shape consumed by QuantityRow. Mingla-business's `TicketStub`
 * and the consumer app's ticket DTO are both structurally assignable.
 *
 * `visibility` accepts any string; only the literal `"disabled"` is checked
 * to render the "Sales paused" banner + hide the stepper. Mingla-business
 * uses `"public" | "hidden" | "disabled"`; this package's
 * other types use `"visible" | "hidden" | "disabled"` — both are accepted
 * because the relevant check is `=== "disabled"`.
 */
export interface QuantityRowTicket {
  id: string;
  name: string;
  description?: string | null;
  /** issue #3281 — "Fri 2 Oct" on a day-limited ticket, null otherwise. */
  dayScopeLabel?: string | null;
  /** Major-unit price (e.g., 12.50 for £12.50). Null when isFree. */
  priceGbp: number | null;
  /**
   * ORCH-1006 Slice 3: server-computed all-in (tax/fee-inclusive) major-unit
   * price. When present and > priceGbp, the row shows the all-in number plus a
   * quiet "incl. VAT & fees" line. Falls back to priceGbp when absent/null.
   */
  priceAllInGbp?: number | null;
  saleAllInGbp?: number | null;
  /** ISO 4217 code. Falls back to caller-supplied default. issue #1014: may
   *  be null on a NULL-currency (free-only) event — such tickets are always
   *  0-priced, so the "Free" branch renders before any currency formatting. */
  currency?: string | null;
  /** Remaining capacity. NaN/null treated as "no capacity info". */
  capacity: number | null;
  isFree: boolean;
  isUnlimited: boolean;
  visibility: string;
  minPurchaseQty?: number | null;
  maxPurchaseQty?: number | null;
  saleStartAt?: string | null;
  saleEndAt?: string | null;
  waitlistEnabled?: boolean;
}

/**
 * Color tokens with mingla-business defaults so callers passing `{}` get the
 * original visual exactly. Consumer app can override individual keys.
 */
export interface QuantityRowTheme {
  accent?: string;
  textPrimary?: string;
  textSecondary?: string;
  textTertiary?: string;
  textQuaternary?: string;
  stepperBg?: string;
  stepperBorder?: string;
  semanticWarning?: string;
  semanticError?: string;
  saleBannerBg?: string;
  saleBannerBorder?: string;
  soldOutBg?: string;
  soldOutBorder?: string;
}

const DEFAULT_THEME: Required<QuantityRowTheme> = {
  accent: "#eb7825",
  textPrimary: "rgba(255, 255, 255, 0.96)",
  textSecondary: "rgba(255, 255, 255, 0.78)",
  textTertiary: "rgba(255, 255, 255, 0.58)",
  textQuaternary: "rgba(255, 255, 255, 0.38)",
  stepperBg: "rgba(255, 255, 255, 0.06)",
  stepperBorder: "rgba(255, 255, 255, 0.12)",
  semanticWarning: "#f59e0b",
  semanticError: "#ef4444",
  saleBannerBg: "rgba(245, 158, 11, 0.12)",
  saleBannerBorder: "rgba(245, 158, 11, 0.32)",
  soldOutBg: "rgba(239, 68, 68, 0.16)",
  soldOutBorder: "rgba(239, 68, 68, 0.32)",
};

export interface QuantityRowProps {
  ticket: QuantityRowTicket;
  /** Currently selected quantity for this ticket type (0 = none). */
  quantity: number;
  /** Caller dispatches; this component is fully controlled. */
  onQuantityChange: (next: number) => void;
  /** Host card wrapper. Receives `children` and `style`. */
  CardComponent: React.ComponentType<{
    children?: React.ReactNode;
    style?: StyleProp<ViewStyle>;
  }>;
  /** Host's "+" icon renderer. The minus glyph is U+2212 (no icon needed). */
  renderPlusIcon: (props: {
    size: number;
    color: string;
  }) => React.ReactElement;
  /** Host's locale-aware money formatter (value in major units, ISO 4217 code). */
  formatCurrency: (value: number, currency: string) => string;
  /** Color tokens. Defaults mirror the mingla-business public buyer page. */
  theme?: QuantityRowTheme;
  /**
   * Optional fallback when `ticket.currency` is unset. `null` (the default,
   * issue #962) means NO established currency — a priced tier renders "—" and
   * `formatCurrency` is NEVER called with a fabricated code. Pass a real ISO
   * 4217 code only when one is genuinely established for the brand.
   */
  fallbackCurrency?: string | null;
  /** Called when a sold-out waitlist-enabled row is tapped. */
  onJoinWaitlist?: (ticketId: string) => void;
  /**
   * ORCH-1181 — an optional, READY-FORMATTED installment sub-line shown directly
   * under the price block (e.g. "From $125.00 today · pay over time"). The caller
   * passes it ONLY for a trip package on a payment plan when pay-over-time is the
   * active cart choice (via the shared `formatTripTierInstallmentNote`). Null /
   * undefined → nothing renders (byte-identical for events & no-plan tiers). This
   * component stays pure-presentational: it never computes the deposit (I-MOR-0827).
   */
  installmentNote?: string | null;
  /**
   * #2230 — allow the ticket name to use as many lines as Dynamic Type needs.
   * Default false preserves the existing two-line cap for every shared caller;
   * only the Consumer native ticket sheet opts in.
   */
  allowUnboundedNameWrap?: boolean;
  /**
   * issue #3314 — true ⇒ the "· N left" scarcity caption never renders (the
   * organiser turned on "Hide remaining count"). The quantity clamp still uses
   * the real capacity. Default false keeps every existing caller unchanged.
   */
  hideRemainingCount?: boolean;
  /**
   * #4830 — the tier's display-only Buy X, get Y offer (server
   * `offer`). Absent or null: nothing renders (flag off is unchanged).
   */
  offer?: PublicTicketOffer | null;
  /** #4830 — the hint from the server quote's `free` (see ticketOffer.freeHint). */
  freeHint?: FreeHint | null;
}

export const QuantityRow: React.FC<QuantityRowProps> = ({
  ticket,
  quantity,
  onQuantityChange,
  CardComponent,
  renderPlusIcon,
  formatCurrency,
  theme,
  fallbackCurrency = null,
  onJoinWaitlist,
  installmentNote,
  allowUnboundedNameWrap = false,
  hideRemainingCount = false,
  offer = null,
  freeHint = null,
}) => {
  const t: Required<QuantityRowTheme> = useMemo(
    () => ({ ...DEFAULT_THEME, ...(theme ?? {}) }),
    [theme],
  );

  // Sale-window state -------------------------------------------------------
  const saleNotOpen = useMemo<boolean>(() => {
    if (!ticket.saleStartAt) return false;
    const start = new Date(ticket.saleStartAt).getTime();
    return Number.isFinite(start) && start > Date.now();
  }, [ticket.saleStartAt]);

  const saleEnded = useMemo<boolean>(() => {
    if (!ticket.saleEndAt) return false;
    const end = new Date(ticket.saleEndAt).getTime();
    return Number.isFinite(end) && end < Date.now();
  }, [ticket.saleEndAt]);

  const isDisabled =
    saleNotOpen || saleEnded || ticket.visibility === "disabled";

  // Quantity clamps ---------------------------------------------------------
  const min = ticket.minPurchaseQty ?? 1;
  const remainingCapacity = ticket.isUnlimited
    ? Number.POSITIVE_INFINITY
    : (ticket.capacity ?? 0);
  const effectiveMax = Math.min(
    remainingCapacity,
    ticket.maxPurchaseQty ?? Number.POSITIVE_INFINITY,
  );
  const showXLeft =
    !hideRemainingCount &&
    !ticket.isUnlimited &&
    remainingCapacity > 0 &&
    remainingCapacity <= 5;
  const isSoldOut = !ticket.isUnlimited && remainingCapacity === 0;
  const canJoinWaitlist =
    isSoldOut &&
    ticket.waitlistEnabled === true &&
    onJoinWaitlist !== undefined;

  const canDecrement = quantity > 0 && !isDisabled;
  const canIncrement = quantity < effectiveMax && !isDisabled && !isSoldOut;

  // Handlers ----------------------------------------------------------------
  const triggerHaptic = useCallback((): void => {
    if (Platform.OS === "web") return;
    Haptics.selectionAsync().catch(() => {
      // selection haptics throw on Android emulators without hardware
      // haptics — silently swallow
    });
  }, []);

  const handleDecrement = useCallback((): void => {
    if (!canDecrement) return;
    triggerHaptic();
    onQuantityChange(quantity - 1);
  }, [canDecrement, quantity, onQuantityChange, triggerHaptic]);

  const handleIncrement = useCallback((): void => {
    if (!canIncrement) return;
    triggerHaptic();
    const next = quantity === 0 ? Math.max(1, min) : quantity + 1;
    onQuantityChange(Math.min(next, effectiveMax));
  }, [
    canIncrement,
    quantity,
    min,
    effectiveMax,
    onQuantityChange,
    triggerHaptic,
  ]);

  const handleJoinWaitlist = useCallback((): void => {
    if (!canJoinWaitlist || onJoinWaitlist === undefined) return;
    triggerHaptic();
    onJoinWaitlist(ticket.id);
  }, [canJoinWaitlist, onJoinWaitlist, ticket.id, triggerHaptic]);

  // Render ------------------------------------------------------------------
  // ORCH-1006: show the server-computed all-in price; never recompute fees here.
  // cents/100 was already done in the service layer. Fall back to base price.
  // issue #1014: the free branch triggers on price === 0 OR isFree so a
  // 0-priced ticket on a NULL-currency event NEVER reaches the formatter with
  // a fabricated fallback code (free renders before any currency formatting).
  const effectivePrice =
    ticket.saleAllInGbp ?? ticket.priceAllInGbp ?? ticket.priceGbp ?? 0;
  // issue #962 — a priced tier with NO established currency (ticket.currency null
  // AND fallbackCurrency null, e.g. a pre-bank brand) renders "—" and NEVER calls
  // formatCurrency with a fabricated code. Free tiers still render "Free" before
  // any currency resolution (issue #1014).
  const resolvedCurrency = ticket.currency ?? fallbackCurrency;
  const priceText = ticket.isFree || effectivePrice === 0
    ? "Free"
    : resolvedCurrency === null
      ? "—"
      : formatCurrency(effectivePrice, resolvedCurrency);
  // Quiet "incl. VAT & fees" treatment ONLY when all-in differs from base
  // (a passed switch grossed it up). All-absorb / free => plain price, no suffix.
  const showInclusive =
    !ticket.isFree &&
    ticket.priceAllInGbp != null &&
    ticket.priceGbp != null &&
    ticket.priceAllInGbp > ticket.priceGbp;

  const nameStyle: TextStyle = { ...styles.name, color: t.textPrimary };
  const qtyStyle: TextStyle = { ...styles.qty, color: t.textPrimary };
  const stepperBtnStyle: ViewStyle = {
    ...styles.stepperBtn,
    backgroundColor: t.stepperBg,
    borderColor: t.stepperBorder,
  };
  const stepperGlyphStyle: TextStyle = {
    ...styles.stepperGlyph,
    color: t.accent,
  };
  const stepperGlyphDisabledStyle: TextStyle = { color: t.textQuaternary };
  const priceTextStyle: TextStyle = {
    ...styles.priceText,
    color: t.textSecondary,
  };
  const xLeftStyle: TextStyle = {
    ...styles.xLeftText,
    color: t.semanticWarning,
  };
  // ORCH-1006: quiet, tertiary "incl. VAT & fees" caption under the price.
  const inclusiveTextStyle: TextStyle = {
    ...styles.inclusiveText,
    color: t.textTertiary,
  };
  // ORCH-1181 — secondary installment sub-line under the price block. Only
  // rendered when the caller passes a non-empty note (trip plan + pay-over-time).
  const installmentTextStyle: TextStyle = {
    ...styles.installmentText,
    color: t.textSecondary,
  };
  const showInstallmentNote =
    typeof installmentNote === "string" && installmentNote.trim().length > 0;
  const descriptionStyle: TextStyle = {
    ...styles.description,
    color: t.textTertiary,
  };
  const saleBannerStyle: ViewStyle = {
    ...styles.saleBanner,
    backgroundColor: t.saleBannerBg,
    borderColor: t.saleBannerBorder,
  };
  const saleBannerTextStyle: TextStyle = {
    ...styles.saleBannerText,
    color: t.semanticWarning,
  };
  const soldOutBadgeStyle: ViewStyle = {
    ...styles.soldOutBadge,
    backgroundColor: t.soldOutBg,
    borderColor: t.soldOutBorder,
  };
  const soldOutTextStyle: TextStyle = {
    ...styles.soldOutText,
    color: t.semanticError,
  };

  return (
    <CardComponent style={[styles.host, isDisabled && styles.hostDisabled]}>
      <View style={styles.headerRow}>
        <View style={styles.nameCol}>
          <Text
            style={nameStyle}
            numberOfLines={allowUnboundedNameWrap ? undefined : 2}
          >
            {ticket.name}
          </Text>
          {ticket.dayScopeLabel != null ? (
            <Text
              style={descriptionStyle}
              testID={`issue-3281-cart-scope-${ticket.id}`}
            >
              {`For ${ticket.dayScopeLabel}`}
            </Text>
          ) : null}
        </View>
        {isSoldOut ? (
          canJoinWaitlist ? (
            <Pressable
              onPress={handleJoinWaitlist}
              accessibilityRole="button"
              accessibilityLabel={`Join waitlist for ${ticket.name}`}
              style={({ pressed }) => [
                soldOutBadgeStyle,
                styles.waitlistBadge,
                pressed && styles.waitlistBadgePressed,
              ]}
              hitSlop={4}
            >
              <Text style={[soldOutTextStyle, { color: t.accent }]}>
                Join waitlist
              </Text>
            </Pressable>
          ) : (
            <View style={soldOutBadgeStyle}>
              <Text style={soldOutTextStyle}>Sold out</Text>
            </View>
          )
        ) : isDisabled ? null : (
          <View style={styles.stepperRow}>
            <Pressable
              onPress={handleDecrement}
              disabled={!canDecrement}
              accessibilityRole="button"
              accessibilityLabel={`Decrease ${ticket.name} quantity`}
              accessibilityState={{ disabled: !canDecrement }}
              style={({ pressed }) => [
                stepperBtnStyle,
                !canDecrement && styles.stepperBtnDisabled,
                pressed && canDecrement && styles.stepperBtnPressed,
              ]}
              hitSlop={4}
            >
              <Text
                style={[
                  stepperGlyphStyle,
                  !canDecrement && stepperGlyphDisabledStyle,
                ]}
                accessible={false}
              >
                {/* U+2212 minus sign — the mingla-business Icon set lacked a "minus" glyph */}
                {"−"}
              </Text>
            </Pressable>
            <Text
              style={qtyStyle}
              accessibilityLabel={`${quantity} ${ticket.name} selected`}
              accessibilityLiveRegion="polite"
            >
              {quantity}
            </Text>
            <Pressable
              onPress={handleIncrement}
              disabled={!canIncrement}
              accessibilityRole="button"
              accessibilityLabel={`Increase ${ticket.name} quantity`}
              accessibilityState={{ disabled: !canIncrement }}
              style={({ pressed }) => [
                stepperBtnStyle,
                !canIncrement && styles.stepperBtnDisabled,
                pressed && canIncrement && styles.stepperBtnPressed,
              ]}
              hitSlop={4}
            >
              {renderPlusIcon({
                size: PLUS_ICON_SIZE,
                color: canIncrement ? t.accent : t.textQuaternary,
              })}
            </Pressable>
          </View>
        )}
      </View>

      <View style={styles.priceRow}>
        <Text style={priceTextStyle}>{priceText}</Text>
        {showXLeft ? (
          <Text style={xLeftStyle}>
            {" · "}
            {remainingCapacity} left
          </Text>
        ) : null}
      </View>
      {showInclusive ? (
        <Text style={inclusiveTextStyle}>incl. VAT &amp; fees</Text>
      ) : null}
      {showInstallmentNote ? (
        <Text style={installmentTextStyle}>{installmentNote}</Text>
      ) : null}

      {ticket.description && ticket.description.trim().length > 0 ? (
        <Text style={descriptionStyle} numberOfLines={2}>
          {ticket.description}
        </Text>
      ) : null}

      {offer !== null && !saleNotOpen ? (
        <View style={styles.offerWrap} testID="issue-4830-offer-badge">
          <View style={[styles.offerBadge, { backgroundColor: t.saleBannerBg }]}>
            <Text style={[styles.offerBadgeText, { color: t.accent }]} numberOfLines={1}>
              {offer.name}
            </Text>
          </View>
          {offerBadgeSubline(offer) !== null ? (
            <Text style={[styles.offerSub, { color: t.textSecondary }]}>
              {offerBadgeSubline(offer)}
            </Text>
          ) : null}
        </View>
      ) : null}
      {freeHint !== null && quantity > 0 ? (
        <Text
          style={[
            styles.offerHint,
            {
              color:
                freeHint.tone === "accent"
                  ? t.accent
                  : freeHint.tone === "warning"
                    ? t.semanticWarning
                    : freeHint.tone === "error"
                      ? t.semanticError
                      : t.textSecondary,
            },
            freeHint.tone === "neutral" && styles.offerHintNeutral,
          ]}
          accessibilityLiveRegion="polite"
          testID="issue-4830-free-hint"
        >
          {freeHint.text}
        </Text>
      ) : null}

      {saleNotOpen && ticket.saleStartAt ? (
        <View style={saleBannerStyle}>
          <Text style={saleBannerTextStyle}>
            Sales open {formatSaleDate(ticket.saleStartAt)}
          </Text>
        </View>
      ) : null}
      {saleEnded ? (
        <View style={saleBannerStyle}>
          <Text style={saleBannerTextStyle}>Sales ended</Text>
        </View>
      ) : null}
      {ticket.visibility === "disabled" ? (
        <View style={saleBannerStyle}>
          <Text style={saleBannerTextStyle}>Sales paused</Text>
        </View>
      ) : null}
    </CardComponent>
  );
};

const styles = StyleSheet.create({
  offerWrap: { marginTop: 8, alignItems: "flex-start", gap: 4 },
  offerBadge: {
    borderRadius: 999,
    paddingHorizontal: 9,
    paddingVertical: 3,
  },
  offerBadgeText: { fontSize: 12, fontWeight: "700" },
  offerSub: { fontSize: 12, fontWeight: "400" },
  offerHint: { marginTop: 8, minHeight: 18, fontSize: 13, fontWeight: "600" },
  offerHintNeutral: { fontWeight: "500" },
  host: {
    marginBottom: 8,
  },
  hostDisabled: {
    opacity: 0.55,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  nameCol: {
    flex: 1,
  },
  name: {
    fontSize: 15,
    fontWeight: "600",
    letterSpacing: -0.2,
  },
  stepperRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  stepperBtn: {
    width: STEPPER_BTN,
    height: STEPPER_BTN,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
  },
  stepperBtnDisabled: {
    opacity: 0.32,
  },
  stepperBtnPressed: {
    opacity: 0.7,
  },
  stepperGlyph: {
    fontSize: 22,
    lineHeight: 22,
    fontWeight: "500",
    marginTop: -2, // optical centre — minus sign sits low at this size
  },
  qty: {
    minWidth: 32,
    textAlign: "center",
    fontSize: 17,
    fontWeight: "600",
  },
  priceRow: {
    flexDirection: "row",
    alignItems: "baseline",
    marginTop: 4,
  },
  priceText: {
    fontSize: 14,
    fontWeight: "500",
  },
  xLeftText: {
    fontSize: 13,
    fontWeight: "500",
  },
  inclusiveText: {
    fontSize: 11,
    fontWeight: "400",
    marginTop: 2,
  },
  // ORCH-1181 — installment sub-line; slightly stronger than the VAT caption
  // (secondary, not tertiary) since it carries an actionable money figure.
  installmentText: {
    fontSize: 12,
    fontWeight: "500",
    marginTop: 3,
  },
  description: {
    marginTop: 4,
    fontSize: 13,
    lineHeight: 18,
  },
  saleBanner: {
    marginTop: 8,
    paddingVertical: 6,
    paddingHorizontal: 8,
    borderRadius: 8,
    borderWidth: 1,
  },
  saleBannerText: {
    fontSize: 12,
    fontWeight: "500",
  },
  soldOutBadge: {
    paddingVertical: 4,
    paddingHorizontal: 8,
    borderRadius: 8,
    borderWidth: 1,
  },
  soldOutText: {
    fontSize: 12,
    fontWeight: "600",
    letterSpacing: 0.4,
  },
  waitlistBadge: {
    backgroundColor: "rgba(235, 120, 37, 0.14)",
    borderColor: "rgba(235, 120, 37, 0.36)",
  },
  waitlistBadgePressed: {
    opacity: 0.72,
  },
});

export default QuantityRow;
