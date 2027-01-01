/**
 * OrderListCard — row in the Orders list (J-M1).
 *
 * Mirrors design-package screens-ops.jsx:204-227. Avatar with hsl bg
 * (per memory rule — translates design-package oklch); buyer name +
 * order ID (mono) + qty×ticket name + relative time + total + status
 * pill on the right.
 *
 * Per Cycle 9c spec §3.4.1.
 */

import React, { useMemo } from "react";
import type { OrderMoneyLines } from "@mingla/offering-rendering/orderMoneyLines";
import { Pressable, StyleSheet, View } from "react-native";
import { RowText, WordRow } from "@mingla/offering-rendering/WordRow";

import { radius as radiusTokens, color, space } from "../../constants/designSystem";
import type { OrderRecord } from "../../store/orderStore";
import { buyerOrderReference } from "../../constants/buyerClaimCopy";
import { formatPrice } from "../../utils/currency";

import { Pill } from "../ui/Pill";
import { AvatarLetters } from "../ui/AvatarLetters";

export interface OrderListCardProps {
  order: OrderRecord;
  onPress: () => void;
  /**
   * issue #3281 3e — an "I'll send it" experience booking: "needs" shows the
   * amber "Needs meeting point" pill under the buyer line, "sent" the quiet
   * "Meeting point sent" one. Absent → nothing (every other order).
   */
  meetingPoint?: "needs" | "sent" | null;
  /** Issue #5022 — the server's money for this order; absent keeps the older amount. */
  money?: OrderMoneyLines | null;
}

const RELATIVE_TIME_MS = {
  minute: 60 * 1000,
  hour: 60 * 60 * 1000,
  day: 24 * 60 * 60 * 1000,
};

const formatRelativeTime = (iso: string): string => {
  const now = Date.now();
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "";
  const delta = now - then;
  if (delta < RELATIVE_TIME_MS.minute) return "just now";
  if (delta < RELATIVE_TIME_MS.hour) {
    return `${Math.floor(delta / RELATIVE_TIME_MS.minute)}m ago`;
  }
  if (delta < RELATIVE_TIME_MS.day) {
    return `${Math.floor(delta / RELATIVE_TIME_MS.hour)}h ago`;
  }
  return `${Math.floor(delta / RELATIVE_TIME_MS.day)}d ago`;
};

const hashStringToHue = (s: string): number => {
  let hash = 0;
  for (let i = 0; i < s.length; i += 1) {
    hash = (hash * 31 + s.charCodeAt(i)) | 0;
  }
  return Math.abs(hash) % 360;
};

const getInitials = (name: string): string => {
  const parts = name.trim().split(/\s+/).filter((p) => p.length > 0);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
};

interface StatusPillSpec {
  variant: "info" | "warn" | "draft" | "accent";
  label: string;
  strikethrough: boolean;
  amountColor: string;
}

const statusPillSpec = (status: OrderRecord["status"]): StatusPillSpec => {
  switch (status) {
    case "paid":
      return {
        variant: "info",
        label: "PAID",
        strikethrough: false,
        amountColor: color.text1,
      };
    case "refunded_full":
      return {
        variant: "warn",
        label: "REFUNDED",
        strikethrough: true,
        amountColor: color.text3,
      };
    case "refunded_partial":
      return {
        variant: "accent",
        label: "PARTIAL",
        strikethrough: false,
        amountColor: color.text1,
      };
    case "cancelled":
      return {
        variant: "draft",
        label: "CANCELLED",
        strikethrough: true,
        amountColor: color.text3,
      };
    default: {
      const _exhaust: never = status;
      return _exhaust;
    }
  }
};

const summarizeLines = (lines: OrderRecord["lines"]): string => {
  if (lines.length === 0) return "—";
  if (lines.length === 1) {
    const line = lines[0];
    return `${line.quantity}× ${line.ticketNameAtPurchase}`;
  }
  const totalQty = lines.reduce((s, l) => s + l.quantity, 0);
  return `${totalQty} tickets`;
};

export const OrderListCard: React.FC<OrderListCardProps> = ({
  order,
  onPress,
  meetingPoint = null,
  money = null,
}) => {
  const { spec, hue, initials, amountLabel, ofTotalLabel, subline, offLabel } = useMemo(() => {
    const offMinor = money?.reductionMinor ?? order.discountCents ?? 0;
    const offCurrency = money?.currency ?? order.currency;
    return {
      spec: statusPillSpec(order.status),
      hue: hashStringToHue(order.id),
      initials: getInitials(order.buyer.name),
      offLabel: offMinor > 0 && offCurrency !== null
        ? `−${formatPrice(offMinor, offCurrency, true)} off`
        : null,
      amountLabel: money !== null
        ? money.totalMinor === 0 ? "Free" : formatPrice(money.paidMinor, money.currency, true)
        : order.totalGbpAtPurchase === 0
        ? "Free"
        : order.currency === null
          ? "—"
          : formatPrice(order.totalGbpAtPurchase, order.currency),
      // A plan or a part-paid order: paid so far, out of the whole price.
      ofTotalLabel: money !== null && money.dueMinor > 0
        ? `of ${formatPrice(money.totalMinor, money.currency, true)}`
        : null,
      // #4420 — the short reference the guest's receipt shows ("Order
      // 531147C7"), so host and guest read the same thing; never the raw id.
      subline: `${buyerOrderReference(order.id) ?? order.id} · ${summarizeLines(order.lines)} · ${formatRelativeTime(order.paidAt)}`,
    };
  }, [order, money]);

  return (
    <WordRow
      as={Pressable}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`Order from ${order.buyer.name}, ${summarizeLines(order.lines)}, ${amountLabel}${ofTotalLabel === null ? "" : ` ${ofTotalLabel}`}, ${spec.label}${offLabel === null ? "" : `, discount ${offLabel}`}${meetingPoint === "needs" ? ", needs meeting point" : ""}`}
      style={({ pressed }) => [styles.host, pressed && styles.hostPressed]}
      before={(
        <View
          style={[
            styles.avatar,
            { backgroundColor: `hsl(${hue}, 60%, 45%)` },
          ]}
        >
          <AvatarLetters style={styles.avatarText}>{initials}</AvatarLetters>
        </View>
      )}
    >
      <View style={styles.body}>
        <RowText beside={54} style={styles.name}>
          {order.buyer.name.trim().length > 0 ? order.buyer.name : "Anonymous"}
        </RowText>
        <RowText beside={54} style={styles.subline}>
          {subline}
        </RowText>
        {offLabel !== null ? (
          <RowText beside={54} style={styles.off} testID={`order-${order.id}-discount`}>
            {offLabel}
          </RowText>
        ) : null}
        {meetingPoint !== null ? (
          <View style={styles.chips}>
            <Pill
              variant={meetingPoint === "needs" ? "warn" : "ok"}
              testID={`order-${order.id}-meeting-point-${meetingPoint}`}
            >
              {meetingPoint === "needs" ? "Needs meeting point" : "Meeting point sent"}
            </Pill>
          </View>
        ) : null}
      </View>
      <View style={styles.right}>
        <RowText
          beside={54}
          style={[
            styles.amount,
            { color: spec.amountColor },
            spec.strikethrough && styles.amountStrike,
          ]}
        >
          {amountLabel}
        </RowText>
        {ofTotalLabel !== null ? <RowText beside={54} style={styles.ofTotal}>{ofTotalLabel}</RowText> : null}
        <View style={styles.pillSlot}>
          <Pill variant={spec.variant}>{spec.label}</Pill>
        </View>
      </View>
    </WordRow>
  );
};

const styles = StyleSheet.create({
  host: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[2] + 2,
    padding: space[4] - 2,
    borderRadius: radiusTokens.md,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: color.line,
    backgroundColor: color.fill.inset,
  },
  hostPressed: {
    backgroundColor: color.fill.inset,
  },
  avatar: {
    width: 40,
    height: 40,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  avatarText: {
    fontSize: 14,
    fontWeight: "700",
    color: color.text1,
  },
  body: {
    flex: 1,
    minWidth: 0,
  },
  name: {
    fontSize: 14,
    fontWeight: "600",
    color: color.text1,
  },
  subline: {
    fontSize: 12,
    color: color.text3,
    marginTop: 2,
  },
  off: {
    fontSize: 12,
    fontWeight: "600",
    color: color.success,
    marginTop: 2,
  },
  right: {
    alignItems: "flex-end",
    gap: 4,
    flexShrink: 0,
  },
  amount: {
    fontSize: 14,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
  },
  ofTotal: {
    fontSize: 12,
    color: color.text2,
    fontVariant: ["tabular-nums"],
  },
  amountStrike: {
    textDecorationLine: "line-through",
  },
  chips: {
    flexDirection: "row",
    marginTop: space[1] + 2,
  },
  pillSlot: {
    transform: [{ scale: 0.85 }],
  },
});

export default OrderListCard;
