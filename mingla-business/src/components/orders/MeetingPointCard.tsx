/**
 * issue #3281 3e — the order screen's "Meeting point" card and its sheet
 * (design §4, accepted design calls: the text is written in a sheet opened
 * from the card, and a send toasts "Meeting point sent to {name}").
 *
 * Shown only when the experience has an "I'll send it" stop and the booking is
 * live (paid or partly refunded, not cancelled). States:
 *   not sent  → amber "Needs meeting point" + Send meeting point
 *   sent      → the text, "Sent {when} · Stop N, {place}", Edit and resend
 *   sheet     → field (500 max, counter), Send meeting point / Send update,
 *               spinner while sending, mapped error under the field (the typed
 *               text is kept), "No change to send" for an unchanged resend.
 * Seth's Q2: "Send to everyone on {date}" sends one meeting point to every
 * booking that day; a booking's own later send wins (server rule).
 *
 * Loaded lazily by the order route, so none of it rides the boot chunk.
 */
import React, { useCallback, useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";

import { color, radius, space, type } from "../../constants/designSystem";
import type { OrderRecord } from "../../store/orderStore";
import {
  useSendMeetingPoint,
  useSendMeetingPointToDate,
} from "../../hooks/useMeetingPoint";
import {
  orderNeedsMeetingPoint,
  orderTakesMeetingPoint,
  useHostSendsStops,
} from "../../hooks/useMeetingPointStops";
import {
  localDateInZone,
  MEETING_POINT_ERROR_COPY,
  MEETING_POINT_MAX_LENGTH,
  meetingPointDayLabel,
  meetingPointErrorMessage,
} from "../../services/meetingPointService";
import { useEventOrders } from "../../hooks/useEventOrders";
import { formatBookedStart } from "../../utils/bookedStart";
import { deferAfterDismiss } from "../../utils/deferAfterDismiss";
import { Button } from "../ui/Button";
import { GlassCard } from "../ui/GlassCard";
import { Icon } from "../ui/Icon";
import { IconChrome } from "../ui/IconChrome";
import { Pill } from "../ui/Pill";
import { Sheet } from "../ui/Sheet";
import { SheetScrollLayout } from "../ui/SheetScrollLayout";

export const MEETING_POINT_COPY = {
  title: "Meeting point",
  needs: "Needs meeting point",
  sentPill: "Sent",
  send: "Send meeting point",
  sendUpdate: "Send update",
  sending: "Sending…",
  editResend: "Edit and resend",
  placeholder: "Where to meet, and anything they need to know",
  noChange: "No change to send",
  loadError: "Couldn't check this booking's meeting point.",
  retry: "Try again",
} as const;

export interface MeetingPointEventInfo {
  id: string;
  name: string;
  timezone: string | null;
  /** Start of a single-date experience; used when the order has no booked start. */
  singleStartAt: string | null;
}

export interface MeetingPointCardProps {
  order: OrderRecord;
  event: MeetingPointEventInfo;
  /** Raised once a sheet has fully gone (iOS shows one modal at a time). */
  onNotice: (message: string) => void;
}

const firstName = (name: string): string | null => {
  const first = name.trim().split(/\s+/)[0] ?? "";
  return first.length > 0 ? first : null;
};

const guestCount = (order: OrderRecord): number =>
  order.lines.reduce((sum, line) => sum + Math.max(0, line.quantity - line.refundedQuantity), 0);

/** "just now", "12 min ago", else "Fri 13 Dec, 18:40" in the experience's zone. */
export const sentWhenLabel = (
  iso: string,
  timeZone: string | null,
  nowMs: number = Date.now(),
): string => {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return "";
  const minutes = Math.floor((nowMs - then) / 60000);
  if (minutes >= 0 && minutes < 1) return "just now";
  if (minutes >= 1 && minutes < 60) return `${minutes} min ago`;
  return formatBookedStart(iso, timeZone) ?? "";
};

/** The order's booked start, or the single date's start. */
const orderStartAt = (order: OrderRecord, event: MeetingPointEventInfo): string | null =>
  typeof order.bookedStartAt === "string" && order.bookedStartAt.length > 0
    ? order.bookedStartAt
    : event.singleStartAt;

type SheetMode = { kind: "order" } | { kind: "date"; localDate: string; dayLabel: string; count: number };

export const MeetingPointCard: React.FC<MeetingPointCardProps> = ({
  order,
  event,
  onNotice,
}) => {
  const stopsQuery = useHostSendsStops(event.id, true);
  // Every order of the event, for the "Send to everyone on {date}" count (the
  // orders list's cached read; this order alone until it answers).
  const ordersRead = useEventOrders(event.id);
  const orders = ordersRead.data ?? [order];
  const sendOne = useSendMeetingPoint(event.id);
  const sendDate = useSendMeetingPointToDate(event.id);
  const [mode, setMode] = useState<SheetMode | null>(null);
  // What the sheet shows while it animates closed (it stays mounted so its
  // onDismissed can raise the toast once it has gone — iOS one-modal rule).
  const [shownMode, setShownMode] = useState<SheetMode>({ kind: "order" });
  // The typed words survive closing the sheet (design: "what you typed is kept").
  const [draft, setDraft] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  const [pendingNotice, setPendingNotice] = useState<string | null>(null);

  const stops = stopsQuery.data ?? [];
  const firstStop = stops[0] ?? null;
  const guestFirst = firstName(order.buyer.name);
  const sent = order.meetingPoint ?? null;
  const sending = sendOne.isPending || sendDate.isPending;

  const startAt = orderStartAt(order, event);
  const localDate = startAt === null ? null : localDateInZone(startAt, event.timezone);
  const dayLabel = startAt === null ? null : meetingPointDayLabel(startAt, event.timezone);
  // Bookings on the same local day that take a meeting point (this one included).
  const sameDayCount = useMemo(() => {
    if (localDate === null) return 0;
    return orders.filter((o) => {
      if (!orderTakesMeetingPoint(o, stops.length)) return false;
      const at = orderStartAt(o, event);
      return at !== null && localDateInZone(at, event.timezone) === localDate;
    }).length;
  }, [orders, stops.length, localDate, event]);

  const close = useCallback((): void => {
    if (sending) return;
    setMode(null);
    setError(null);
  }, [sending]);

  const openOrder = useCallback((): void => {
    setError(null);
    if (sent !== null && draft.trim().length === 0) setDraft(sent.text);
    setShownMode({ kind: "order" });
    setMode({ kind: "order" });
  }, [draft, sent]);

  const finish = useCallback((message: string): void => {
    setPendingNotice(message);
    setMode(null);
    setError(null);
  }, []);

  const submit = useCallback(async (): Promise<void> => {
    if (mode === null || sending) return;
    const text = draft.trim();
    if (text.length === 0) {
      setError(MEETING_POINT_ERROR_COPY.meeting_point_text_invalid);
      return;
    }
    if (mode.kind === "order" && sent !== null && text === sent.text.trim()) {
      finish(MEETING_POINT_COPY.noChange);
      return;
    }
    setError(null);
    try {
      if (mode.kind === "order") {
        const result = await sendOne.mutateAsync({ orderId: order.id, text });
        const who = guestFirst ?? "your guest";
        finish(
          result.status === "unchanged"
            ? MEETING_POINT_COPY.noChange
            : result.status === "updated"
              ? `Meeting point updated for ${who}`
              : `Meeting point sent to ${who}`,
        );
      } else {
        const result = await sendDate.mutateAsync({ localDate: mode.localDate, text });
        const delivered = result.sent + result.updated;
        const kept =
          result.kept > 0
            ? ` ${result.kept} ${result.kept === 1 ? "booking keeps its" : "bookings keep their"} own.`
            : "";
        finish(
          delivered === 0
            ? `${MEETING_POINT_COPY.noChange}.${kept}`
            : `Meeting point sent to ${delivered} ${delivered === 1 ? "booking" : "bookings"} on ${mode.dayLabel}.${kept}`,
        );
      }
      setDraft("");
    } catch (caught) {
      setError(meetingPointErrorMessage(caught, text));
    }
  }, [draft, finish, guestFirst, mode, order.id, sendDate, sendOne, sending, sent]);

  if (!orderTakesMeetingPoint(order, stops.length) && stopsQuery.status !== "error") {
    // Not an "I'll send it" experience (or still checking): nothing to show.
    return null;
  }

  if (stopsQuery.status === "error") {
    return (
      <GlassCard variant="base" padding={space[4]} style={styles.card} testID="meeting-point-card-error">
        <Text style={styles.title}>{MEETING_POINT_COPY.title}</Text>
        <Text style={styles.body}>{MEETING_POINT_COPY.loadError}</Text>
        <Button
          label={MEETING_POINT_COPY.retry}
          onPress={() => {
            void stopsQuery.refetch();
          }}
          variant="secondary"
          size="md"
          fullWidth
        />
      </GlassCard>
    );
  }

  const stopLine =
    firstStop === null
      ? null
      : `Stop ${firstStop.stopOrder + 1}${firstStop.placeName.length > 0 ? `, ${firstStop.placeName}` : ""}`;
  const needs = orderNeedsMeetingPoint(order, stops.length);
  const editing = shownMode.kind === "order" && sent !== null;
  const sheetTitle =
    shownMode.kind === "date"
      ? `Meeting point for everyone on ${shownMode.dayLabel}`
      : editing
        ? "Edit meeting point"
        : `Meeting point for ${guestFirst ?? "your guest"}`;
  const booked = formatBookedStart(startAt, event.timezone);
  const guests = guestCount(order);
  const sheetSub =
    shownMode.kind === "date"
      ? `${shownMode.count} bookings · ${event.name}`
      : [booked, event.name, `${guests} ${guests === 1 ? "guest" : "guests"}`]
          .filter((part): part is string => part !== null && part.length > 0)
          .join(" · ");
  const canSend = draft.trim().length > 0 && !sending;

  return (
    <GlassCard variant="base" padding={space[4]} style={styles.card} testID="meeting-point-card">
      <View style={styles.headRow}>
        <Text style={styles.title}>{MEETING_POINT_COPY.title}</Text>
        {needs ? (
          <Pill variant="warn" testID="meeting-point-needs-pill">
            {MEETING_POINT_COPY.needs}
          </Pill>
        ) : (
          <Pill variant="ok">{MEETING_POINT_COPY.sentPill}</Pill>
        )}
      </View>

      {sent !== null ? (
        <>
          <Text style={styles.sentText} selectable testID="meeting-point-sent-text">
            {sent.text}
          </Text>
          <Text style={styles.meta}>
            {[`Sent ${sentWhenLabel(sent.sentAt, event.timezone)}`.trim(), stopLine]
              .filter((part): part is string => part !== null && part.length > 0)
              .join(" · ")}
          </Text>
          <Button
            label={MEETING_POINT_COPY.editResend}
            onPress={openOrder}
            variant="secondary"
            size="md"
            fullWidth
            testID="meeting-point-edit"
          />
        </>
      ) : (
        <>
          <Text style={styles.body}>
            {`${stopLine ?? "A stop"} is set to I'll send it. ${guestFirst ?? "Your guest"} sees what you write on their ticket and by email.`}
          </Text>
          <Button
            label={MEETING_POINT_COPY.send}
            onPress={openOrder}
            variant="primary"
            size="md"
            leadingIcon="send"
            fullWidth
            testID="meeting-point-send"
          />
        </>
      )}

      {localDate !== null && dayLabel !== null && sameDayCount > 1 ? (
        <Pressable
          onPress={() => {
            setError(null);
            const next: SheetMode = { kind: "date", localDate, dayLabel, count: sameDayCount };
            setShownMode(next);
            setMode(next);
          }}
          accessibilityRole="button"
          accessibilityLabel={`Send to everyone on ${dayLabel}`}
          accessibilityHint={`Sends one meeting point to all ${sameDayCount} bookings that day`}
          hitSlop={8}
          style={({ pressed }) => [styles.linkRow, pressed && styles.pressed]}
          testID="meeting-point-send-date"
        >
          <Text style={styles.link}>{`Send to everyone on ${dayLabel}`}</Text>
        </Pressable>
      ) : null}

      <Sheet
          visible={mode !== null}
          onClose={close}
          snapPoint="half"
          presentation="modal"
          dismissDisabled={sending}
          onDismissed={() => {
            if (pendingNotice !== null) {
              const message = pendingNotice;
              setPendingNotice(null);
              deferAfterDismiss(() => onNotice(message));
            }
          }}
          testID="meeting-point-sheet"
        >
          <SheetScrollLayout
            keyboardAware
            contentStyle={styles.sheetContent}
            footer={
              <Button
                label={sending ? MEETING_POINT_COPY.sending : editing ? MEETING_POINT_COPY.sendUpdate : MEETING_POINT_COPY.send}
                onPress={() => {
                  void submit();
                }}
                variant="primary"
                size="lg"
                fullWidth
                loading={sending}
                disabled={!canSend}
                testID="meeting-point-submit"
              />
            }
          >
            <View style={styles.sheetHead}>
              <Text style={styles.sheetTitle} accessibilityRole="header">
                {sheetTitle}
              </Text>
              <IconChrome
                icon="close"
                size={36}
                onPress={close}
                accessibilityLabel="Close"
              />
            </View>
            {sheetSub.length > 0 ? <Text style={styles.meta}>{sheetSub}</Text> : null}
            {shownMode.kind === "date" ? (
              <Text style={styles.body}>
                Each guest gets their own message. A booking you sent its own meeting point keeps it.
              </Text>
            ) : null}
            <TextInput
              value={draft}
              onChangeText={(next) => {
                setDraft(next.slice(0, MEETING_POINT_MAX_LENGTH));
                if (error !== null) setError(null);
              }}
              placeholder={MEETING_POINT_COPY.placeholder}
              placeholderTextColor={color.text4}
              accessibilityLabel={MEETING_POINT_COPY.title}
              maxLength={MEETING_POINT_MAX_LENGTH}
              multiline
              autoFocus
              editable={!sending}
              style={[styles.field, error !== null && styles.fieldError]}
              testID="meeting-point-field"
            />
            {error !== null ? (
              <View style={styles.errorRow} accessibilityLiveRegion="polite" testID="meeting-point-error">
                <Icon name="flag" size={14} color={color.danger} />
                <Text style={styles.errorText}>{error}</Text>
              </View>
            ) : null}
            <Text style={styles.counter}>{`${draft.length}/${MEETING_POINT_MAX_LENGTH}`}</Text>
          </SheetScrollLayout>
        </Sheet>
    </GlassCard>
  );
};

export default MeetingPointCard;

const styles = StyleSheet.create({
  card: { marginTop: space[3], gap: space[3] },
  headRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space[2],
  },
  title: {
    fontSize: type.row.fontSize,
    fontWeight: "600",
    color: color.text1,
  },
  body: {
    fontSize: type.small.fontSize,
    lineHeight: type.small.lineHeight,
    color: color.text2,
  },
  sentText: {
    fontSize: type.body.fontSize,
    lineHeight: type.body.lineHeight,
    color: color.text1,
  },
  meta: {
    fontSize: type.caption.fontSize,
    lineHeight: type.caption.lineHeight,
    color: color.text3,
  },
  linkRow: { alignSelf: "center", paddingVertical: space[1], minHeight: 44, justifyContent: "center" },
  link: {
    fontSize: type.small.fontSize,
    fontWeight: "600",
    color: color.accent,
  },
  pressed: { opacity: 0.7 },
  sheetContent: { paddingTop: space[2], paddingBottom: space[6], gap: space[3] },
  sheetHead: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space[2],
  },
  sheetTitle: {
    flex: 1,
    fontSize: type.h2.fontSize,
    lineHeight: type.h2.lineHeight,
    fontWeight: "700",
    color: color.text1,
  },
  field: {
    minHeight: 120,
    padding: space[4],
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.line,
    backgroundColor: color.fill.inset,
    color: color.text1,
    fontSize: type.body.fontSize,
    lineHeight: type.body.lineHeight,
    textAlignVertical: "top",
  },
  fieldError: { borderColor: color.danger },
  errorRow: { flexDirection: "row", alignItems: "center", gap: space[2] },
  errorText: {
    flex: 1,
    fontSize: type.caption.fontSize,
    lineHeight: type.caption.lineHeight,
    color: color.danger,
  },
  counter: {
    alignSelf: "flex-end",
    fontSize: type.caption.fontSize,
    color: color.text3,
    fontVariant: ["tabular-nums"],
  },
});
