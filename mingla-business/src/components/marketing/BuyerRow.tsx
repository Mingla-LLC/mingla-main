/**
 * BuyerRow — single shared row component (ORCH-0815-A2-ui).
 *
 * Used by THREE surfaces (per I-PROPOSED-BT single-source invariant):
 *   - Brand Customers tab (`mingla-business/app/brand/[id]/customers.tsx`)
 *   - Event Buyers tab    (`mingla-business/app/event/[id]/buyers/index.tsx`)
 *   - Marketing → Audience detail (sub-ORCH-B)
 *
 * Renders per design §7.3 + §7.7:
 *   Line 1 — display name
 *   Line 2 — masked email · order count · total spend
 *   Line 3 — last event · relative date
 *   Line 4 — consent state chips (email OK / sms OK / transactional only)
 *
 * Press feedback: 120ms background flash to glass.tint.profileElevated.
 *
 * Accessibility: ≥44pt tap (96pt row height) + `accessibilityLabel`
 * describing the buyer's identity, order count, total spend, and consent
 * state (I-38 + I-39).
 */

import React, { useMemo } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { color, space, type } from "../../constants/designSystem";
import type { BuyerRowData } from "../../types/marketing";

export interface BuyerRowProps {
  buyer: BuyerRowData;
  onPress?: (buyer: BuyerRowData) => void;
}

const ROW_HEIGHT = 96;

function formatRelativeDate(iso: string | null): string {
  if (iso === null) return "—";
  const then = new Date(iso).getTime();
  const now = Date.now();
  const diffMs = now - then;
  const day = 24 * 60 * 60 * 1000;
  const days = Math.floor(diffMs / day);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 7) return `${days} days ago`;
  const weeks = Math.floor(days / 7);
  if (weeks < 5) return `${weeks} ${weeks === 1 ? "week" : "weeks"} ago`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months} ${months === 1 ? "month" : "months"} ago`;
  const years = Math.floor(days / 365);
  return `${years} ${years === 1 ? "year" : "years"} ago`;
}

function formatSpend(minor: number, currency: string): string {
  const major = (minor / 100).toFixed(2);
  // Honest currency display per Constitution #10 — never localize-by-guess.
  // Callers may pass currency in any ISO-4217 form; "USD" → "$"; otherwise
  // fall back to the raw code so the value is never fabricated.
  const symbolMap: Record<string, string> = {
    USD: "$",
    GBP: "£",
    EUR: "€",
  };
  const symbol = symbolMap[currency.toUpperCase()] ?? `${currency} `;
  return `${symbol}${major}`;
}

/**
 * #4596 — a guest (or pending guest) has no order: their row says "Going",
 * never an order count or an amount. Buyers and "both" keep the buyer line.
 */
export function buyerRowIsGuest(buyer: BuyerRowData): boolean {
  return buyer.audience_role === "guest" || buyer.audience_role === "pending" || buyer.audience_role === "adding";
}

/** #4596 — the second line: contact plus "Going" for a guest, orders and spend for a buyer. */
export function buyerRowMetaLine(buyer: BuyerRowData): string {
  const contact = buyer.masked_email ?? buyer.masked_phone ?? "no contact";
  if (buyerRowIsGuest(buyer)) return `${contact} · Going`;
  return `${contact} · ${buyer.order_count} ${buyer.order_count === 1 ? "order" : "orders"} · ${formatSpend(
    buyer.total_spend_minor,
    buyer.total_spend_currency,
  )}`;
}

/** #4596 — the marketing line, from the server's decision; pending review is never OK. */
export function buyerRowConsentLine(buyer: BuyerRowData): { text: string; tone: "ok" | "muted" } {
  // #4828 — not in the Book yet, and no duplicate check: the Book is adding them.
  if (buyer.consent.being_added === true) {
    return { text: "Adding to your Book · ready in a few minutes", tone: "muted" };
  }
  if (buyer.consent.pending_review === true) {
    return { text: "waiting on a duplicate check", tone: "muted" };
  }
  if (buyer.consent.email_marketing_ok && buyer.consent.sms_marketing_ok) {
    return { text: "marketing OK · SMS OK", tone: "ok" };
  }
  if (buyer.consent.email_marketing_ok) {
    return { text: "marketing OK", tone: "ok" };
  }
  if (buyer.consent.unsubscribed_global_scope) {
    return { text: "unsubscribed (all brands)", tone: "muted" };
  }
  if (buyer.consent.unsubscribed_brand_scope) {
    return { text: "unsubscribed", tone: "muted" };
  }
  // #4962 — the server says why nobody can be marketed to here.
  const reasons = [buyer.consent.email_reason, buyer.consent.sms_reason].filter(
    (reason): reason is NonNullable<typeof reason> => reason !== undefined,
  );
  // #4972 — the address bounced before, so the send skips it.
  if (!buyer.consent.sms_marketing_ok && buyer.consent.email_reason === "undeliverable") {
    return { text: "can't receive email", tone: "muted" };
  }
  if (!buyer.consent.sms_marketing_ok && reasons.includes("withheld")) {
    return { text: "said no to marketing", tone: "muted" };
  }
  if (!buyer.consent.sms_marketing_ok && reasons.length > 0 && reasons.every((reason) => reason === "no_contact")) {
    return { text: "no email or phone", tone: "muted" };
  }
  return { text: "transactional only", tone: "muted" };
}

export const BuyerRow: React.FC<BuyerRowProps> = ({ buyer, onPress }) => {
  const consentLine = useMemo(() => buyerRowConsentLine(buyer), [buyer]);
  const accessibilityLabel = useMemo(() => {
    const contact = buyer.masked_email ?? buyer.masked_phone ?? "no contact";
    const eventBit =
      buyer.last_event_name !== null
        ? `last event ${buyer.last_event_name} ${formatRelativeDate(buyer.last_purchase_at)}`
        : "no event history";
    if (buyerRowIsGuest(buyer)) {
      return `${buyer.display_name}, ${contact}, going, ${eventBit}, ${consentLine.text}`;
    }
    return `${buyer.display_name}, ${contact}, ${buyer.order_count} ${
      buyer.order_count === 1 ? "order" : "orders"
    }, ${formatSpend(buyer.total_spend_minor, buyer.total_spend_currency)} total, ${eventBit}, ${consentLine.text}`;
  }, [buyer, consentLine.text]);

  const inner = (
    <View style={styles.stack}>
      <Text style={styles.name} numberOfLines={1} ellipsizeMode="tail">
        {buyer.display_name}
      </Text>
      <Text style={styles.meta} numberOfLines={1} ellipsizeMode="tail">
        {buyerRowMetaLine(buyer)}
      </Text>
      <Text style={styles.subMeta} numberOfLines={1} ellipsizeMode="tail">
        {buyer.last_event_name !== null
          ? `Last: ${buyer.last_event_name} · ${formatRelativeDate(buyer.last_purchase_at)}`
          : "No event history"}
      </Text>
      <Text
        style={[
          styles.consent,
          consentLine.tone === "ok" ? styles.consentOk : styles.consentMuted,
        ]}
        numberOfLines={1}
      >
        {consentLine.text}
      </Text>
    </View>
  );

  // Constitution #1 (no dead taps): render plain <View> when caller passes
  // no onPress. Press-feedback affordance would lie about tappability —
  // Phase A routes (Brand Blasts, Event Blasts) don't open buyer detail
  // yet, so they don't pass onPress and we render a non-interactive row.
  // When sub-ORCH-B (or a future ORCH) wires real customer-detail
  // navigation, callers start passing onPress and the row automatically
  // becomes a real button with press feedback. No render-branch drift.
  if (onPress === undefined) {
    return (
      <View
        style={styles.row}
        accessibilityRole="none"
        accessibilityLabel={accessibilityLabel}
      >
        {inner}
      </View>
    );
  }

  return (
    <Pressable
      onPress={() => onPress(buyer)}
      style={({ pressed }) => [
        styles.row,
        pressed ? styles.rowPressed : null,
      ]}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      hitSlop={4}
    >
      {inner}
    </Pressable>
  );
};

const styles = StyleSheet.create({
  row: {
    minHeight: ROW_HEIGHT,
    paddingHorizontal: space[4],
    paddingVertical: space[2],
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: color.line,
  },
  rowPressed: {
    backgroundColor: color.fill.tile,
  },
  stack: {
    gap: space[1],
  },
  name: {
    ...type.body,
    color: color.text1,
  },
  meta: {
    ...type.small,
    color: color.text2,
  },
  subMeta: {
    ...type.small,
    color: color.text3,
  },
  consent: {
    ...type.caption,
    marginTop: space[1],
  },
  consentOk: {
    color: color.success,
  },
  consentMuted: {
    color: color.text3,
  },
});
