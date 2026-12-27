/**
 * DoorGuestSearchSheet — issue #3827 "Find a guest by name" at the door.
 *
 * Door staff (scanner role, or event manager and above) search the event's
 * ticket holders — guest-list guests AND buyers — and Admit a ticket. Admit is
 * the SAME server check as a QR scan (guest-list `admit` →
 * biz_ticket_admit_by_id → biz_ticket_scan), so a second admit, or scanning
 * the QR afterwards, says "Already checked in".
 *
 * Online only, like QR scanning. Shows names, masked emails and ticket states;
 * never phones, full emails, prices or notes.
 *
 * `DoorGuestSearchPanel` is the content (the web door renders it inline);
 * `DoorGuestSearchSheet` wraps it in a Sheet for the native camera screen.
 * No camera or haptics import here — the native parent adds haptics through
 * `onAdmitted`.
 */

import React, { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View, type ScrollView as RNScrollView } from "react-native";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { WordRow } from "@mingla/offering-rendering/WordRow";
// ORCH-0892-B v2: ScrollView via SmartScrollView wrapper (keyboard clearance).
import { ScrollView } from "../../wrappers/SmartScrollView";

import {
  radius as radiusTokens,
  color,
  space,
} from "../../constants/designSystem";
import { useNetInfoSafe } from "../../lib/netinfoSafe";
import { eventOrdersKeys } from "../../hooks/useEventOrders";
import type {
  AdmitResponse,
  DoorGuest,
  DoorGuestTicket,
} from "../../services/guestListService";
import { describeScanResult, type ScanResultCopy } from "./scanResultCopy";

// Re-export so the native scanner can dynamic-import THIS module for
// describeScanResult (same async chunk as the sheet). Importing
// `./scanResultCopy` from a second parent would hoist it into __common
// (orch-1083 / #3493 baseline-movement).
export {
  describeScanResult,
  shouldApplyScanEnrichment,
  type ScanResultCopy,
} from "./scanResultCopy";

import { Button } from "../ui/Button";
import { Pill } from "../ui/Pill";
import { Sheet } from "../ui/Sheet";
import { doorExtrasLine, readDoorExtras } from "./doorExtras";
import { DoorLoyalty } from "./loyalty/DoorLoyalty";
import type { DoorLoyaltyGuest } from "./loyalty/DoorLoyaltySlot";
import type { ListWatch } from "./loyalty/LoyaltyCardButton";
import { bookedStartLine, doorBookedLine } from "../../utils/bookedStart";

// issue #3827 — the guest-list client is its own chunk (__common ceiling).
const loadGuestList = () => import("../../services/guestListService");
const SEARCH_FAILED = "Couldn't search. Check your connection and try again.";
const isGuestListError = (error: unknown): error is Error & { code?: string } =>
  error instanceof Error && error.name === "GuestListError";

// #4514 §6 — the admit answer carries the door line ready to show, built by
// the server exactly as for a ticket scan (_shared/doorBookedStart.ts). This
// panel only checks the shape and renders it; it never formats answers.
type DoorLine = {
  state: "answered" | "not_answered" | "unavailable";
  header: string | null;
  lines: string[];
  fullAnswers: boolean;
};
const readDoorLine = (value: unknown): DoorLine | null => {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const state = raw.state;
  if (state !== "answered" && state !== "not_answered" && state !== "unavailable") return null;
  const lines = Array.isArray(raw.lines)
    ? raw.lines.filter((l): l is string => typeof l === "string" && l.length > 0)
    : [];
  if (lines.length === 0) return null;
  return {
    state,
    header: typeof raw.header === "string" && raw.header.length > 0 ? raw.header : null,
    lines,
    fullAnswers: raw.fullAnswers === true,
  };
};

const DEBOUNCE_MS = 300;
const MIN_CHARS = 2;

export const doorGuestSearchKeys = {
  all: ["door-guest-search"] as const,
  search: (eventId: string, query: string) =>
    ["door-guest-search", eventId, query.trim().toLowerCase()] as const,
};

const formatClock = (iso: string): string => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false });
};

/**
 * A multi-day pass admitted on an earlier day: biz_ticket_scan sets used_at on
 * the FIRST admission and flips status to "used" only when every day is
 * consumed, so it is still admissible tonight.
 */
export const admittedEarlierDay = (ticket: DoorGuestTicket): boolean =>
  ticket.status === "valid" && ticket.usedAt !== null && ticket.eventDateIds.length > 1;

export const ticketStateLabel = (ticket: DoorGuestTicket): string | null => {
  if (admittedEarlierDay(ticket)) return null; // admissible; the server decides tonight
  if (ticket.status === "used" || ticket.usedAt !== null) {
    return ticket.usedAt !== null ? `Checked in ${formatClock(ticket.usedAt)}` : "Checked in";
  }
  if (ticket.status === "void") return "Cancelled";
  if (ticket.status === "refunded") return "Refunded";
  if (ticket.status === "transferred") return "Transferred";
  return null; // admissible
};

/** #5022 — let in at some point, and still a ticket: their loyalty card can be opened again. */
export const isCheckedIn = (ticket: Pick<DoorGuestTicket, "status" | "usedAt">): boolean =>
  ticket.status === "used" || (ticket.status === "valid" && ticket.usedAt !== null);

/** #5022 — one ticket is that ticket's guest; several are the order's. */
export const loyaltyRefOf = (orderId: string, ticketIds: readonly string[]): string =>
  ticketIds.length === 1 ? `ticket:${ticketIds[0]}` : `order:${orderId}`;

export interface DoorGuestSearchPanelProps {
  eventId: string;
  /** The offering noun for result copy ("event"). */
  noun: string;
  /** Called after every admit with the door copy, for overlays, haptics and the session log. */
  onAdmitted?: (copy: ScanResultCopy, response: AdmitResponse) => void;
  /** #5022 — called the moment an admit starts, so no earlier guest's loyalty card stays up. */
  onAdmitStart?: () => void;
  autoFocus?: boolean;
  /** issue #3281 — the offering's zone, for each guest's booked start. */
  timeZone?: string | null;
  /**
   * #4514 wave 6 — "See all answers" for the admitted guest, through the
   * scanner's own lazy answers sheet. Absent (the web door): the line only.
   */
  onOpenAnswers?: (target: { scanId: string; guestName: string }) => void;
  /** #5022 — what this scrolls in, so the loyalty card can bring its choices up. */
  scroller?: React.RefObject<RNScrollView | null>;
}

export const DoorGuestSearchPanel: React.FC<DoorGuestSearchPanelProps> = ({
  eventId,
  noun,
  onAdmitted,
  onAdmitStart,
  autoFocus = false,
  timeZone = null,
  onOpenAnswers,
  scroller,
}) => {
  const queryClient = useQueryClient();
  const network = useNetInfoSafe();
  const offline = network?.isConnected === false || network?.isInternetReachable === false;
  const [text, setText] = useState<string>("");
  const [debounced, setDebounced] = useState<string>("");
  const [admitting, setAdmitting] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<ScanResultCopy | null>(null);
  // issue #3281 — whose extras the result banner shows, and the day admitted.
  // The line itself is read from the refreshed search answer below, so a
  // refund between search and admission never tells the door to hand it over.
  const [lastAdmitted, setLastAdmitted] = useState<
    { orderId: string; admittedDateIds: string[]; at: number } | null
  >(null);
  const [admitError, setAdmitError] = useState<string | null>(null);
  // #5022 — whose loyalty card to show once they're in.
  const [loyaltyFor, setLoyaltyFor] = useState<DoorLoyaltyGuest | null>(null);
  // #4514 §6 — the last admitted ticket's door line and its scan receipt.
  const [lastDoor, setLastDoor] = useState<
    { line: DoorLine; scanId: string | null; guestName: string } | null
  >(null);

  useEffect(() => {
    const id = setTimeout(() => setDebounced(text.trim()), DEBOUNCE_MS);
    return () => clearTimeout(id);
  }, [text]);

  const enabled = debounced.length >= MIN_CHARS && !offline;
  const query = useQuery<{ orders: DoorGuest[]; truncated: boolean }>({
    queryKey: doorGuestSearchKeys.search(eventId, debounced),
    enabled,
    staleTime: 0,
    queryFn: async () => (await loadGuestList()).searchDoorGuests({ eventId, query: debounced }),
    retry: false,
  });

  const admit = useCallback(
    async (guest: DoorGuest, tickets: DoorGuestTicket[]): Promise<void> => {
      if (admitting !== null || tickets.length === 0) return;
      setAdmitting(guest.orderId);
      setAdmitError(null);
      setLoyaltyFor(null); // #5022 — the last guest's card goes before the next one is asked for.
      onAdmitStart?.();
      try {
        let copy: ScanResultCopy | null = null;
        let admitted = 0;
        // Every day a ticket was actually admitted for: "Admit all" can cover
        // more than one when scan windows overlap.
        const admittedDateIds: string[] = [];
        let door: { line: DoorLine; scanId: string | null; guestName: string } | null = null;
        for (const ticket of tickets) {
          const res = await (await loadGuestList()).admitTicket({ eventId, ticketId: ticket.ticketId });
          copy = describeScanResult(
            res.result,
            { buyerName: res.buyerName ?? guest.displayName, ticketName: res.ticketName ?? ticket.ticketName, nextStartAt: res.nextStartAt, lastEndAt: res.lastEndAt },
            noun,
          );
          if (res.result === "success") admitted += 1;
          // The day a ticket was actually admitted; a refusal names no such day.
          if (
            res.result === "success" &&
            typeof res.eventDateId === "string" &&
            !admittedDateIds.includes(res.eventDateId)
          ) {
            admittedDateIds.push(res.eventDateId);
          }
          // The server sends it only for a ticket the door let in.
          const line = readDoorLine(res.doorAnswers);
          if (line !== null) {
            door = {
              line,
              scanId: typeof res.scanId === "string" ? res.scanId : null,
              guestName: res.buyerName ?? guest.displayName,
            };
          }
          onAdmitted?.(copy, res);
        }
        if (copy !== null && tickets.length > 1 && admitted > 1) {
          copy = { ...copy, message: `${guest.displayName}: ${admitted} checked in` };
        }
        setLastResult(copy);
        setLastDoor(door);
        setLastAdmitted({ orderId: guest.orderId, admittedDateIds, at: Date.now() });
        setLoyaltyFor(
          copy !== null && (copy.kind === "success" || copy.kind === "duplicate")
            ? { ref: loyaltyRefOf(guest.orderId, tickets.map((ticket) => ticket.ticketId)) }
            : null,
        );
      } catch (error) {
        setAdmitError(isGuestListError(error) ? error.message : SEARCH_FAILED);
      } finally {
        setAdmitting(null);
        void query.refetch();
        void queryClient.invalidateQueries({ queryKey: eventOrdersKeys.all });
      }
    },
    [admitting, eventId, noun, onAdmitted, onAdmitStart, query, queryClient],
  );

  const errorCopy = isGuestListError(query.error)
    ? query.error.code === "network" || query.error.code === "internal"
      ? SEARCH_FAILED
      : query.error.message
    : query.isError
      ? SEARCH_FAILED
      : null;

  const [watch, setWatch] = useState<ListWatch>({}); // #5022
  const results = query.data?.orders ?? [];
  // issue #3281 — the admitted guest's extras from an answer read after the
  // admission, marked for the day admitted. Nothing while it is refreshing,
  // and nothing if that refresh failed: an older answer may owe a refunded one.
  const admittedGuest =
    lastAdmitted === null ||
    query.isFetching ||
    query.isError ||
    query.dataUpdatedAt < lastAdmitted.at
      ? undefined
      : results.find((guest) => guest.orderId === lastAdmitted.orderId);
  const lastExtras =
    admittedGuest === undefined || lastAdmitted === null
      ? null
      : doorExtrasLine(readDoorExtras(admittedGuest.extras), lastAdmitted.admittedDateIds);
  // issue #3281 — the start the admitted guest booked. Not money, so any
  // answer that holds their row will do (unlike the extras above).
  const lastBooked =
    lastAdmitted === null || lastResult === null
      ? null
      : doorBookedLine(
        lastResult.kind,
        results.find((guest) => guest.orderId === lastAdmitted.orderId)?.bookedStartAt,
        timeZone,
      );

  return (
    <View style={styles.panel} {...watch}>
      <View style={[styles.inputWrap, offline && styles.inputDisabled]}>
        <TextInput
          value={text}
          onChangeText={(next) => {
            setText(next);
            setLastResult(null);
            setLastAdmitted(null);
            setLastDoor(null);
            setLoyaltyFor(null);
            setAdmitError(null);
          }}
          placeholder="Search name or email"
          placeholderTextColor={color.text4}
          autoCapitalize="words"
          autoCorrect={false}
          autoFocus={autoFocus}
          editable={!offline}
          maxLength={80}
          style={styles.input}
          accessibilityLabel="Search name or email"
          testID="door-guest-search-input"
        />
      </View>

      {offline ? (
        <View style={[styles.banner, styles.bannerError]} accessibilityLiveRegion="polite">
          <Text style={styles.bannerText}>{"You're offline. Connect to search the guest list."}</Text>
        </View>
      ) : text.trim().length > 0 && text.trim().length < MIN_CHARS ? (
        <Text style={styles.helper}>Type at least 2 letters.</Text>
      ) : null}

      {lastResult !== null ? (
        <View
          style={[styles.resultCard, lastResult.tone === "success" ? styles.resultOk : lastResult.tone === "warning" ? styles.resultWarn : styles.resultBad]}
          accessibilityLiveRegion="assertive"
          testID="door-guest-admit-result"
        >
          <Text style={styles.resultMessage}>{lastResult.message}</Text>
          {lastResult.detail !== undefined ? <Text style={styles.resultDetail}>{lastResult.detail}</Text> : null}
          {lastBooked !== null ? (
            <Text style={styles.resultDetail} testID="door-admit-booked">{lastBooked}</Text>
          ) : null}
          {lastExtras !== null ? (
            <Text style={styles.resultDetail} testID="door-admit-extras">{lastExtras}</Text>
          ) : null}
          {lastDoor !== null ? (
            // #4514 §6 — the same door line as a ticket scan, under a hairline.
            <View style={styles.doorBlock} testID="door-admit-door">
              {lastDoor.line.header !== null ? (
                <Text style={styles.doorHeader} numberOfLines={1}>{lastDoor.line.header}</Text>
              ) : null}
              <Text
                style={[
                  styles.resultDetail,
                  lastDoor.line.state === "not_answered"
                    ? styles.doorLineWarn
                    : lastDoor.line.state === "unavailable"
                      ? styles.doorLineMuted
                      : styles.doorLine,
                ]}
                numberOfLines={2}
                testID={`door-admit-door-${lastDoor.line.state}`}
              >
                {lastDoor.line.lines.join(" · ")}
              </Text>
              {lastDoor.line.fullAnswers && lastDoor.scanId !== null && onOpenAnswers !== undefined ? (
                <Button
                  label="See all answers"
                  variant="secondary"
                  size="sm"
                  onPress={() => {
                    if (lastDoor.scanId !== null) {
                      onOpenAnswers({ scanId: lastDoor.scanId, guestName: lastDoor.guestName });
                    }
                  }}
                  accessibilityHint="Opens this guest's answers"
                  testID="door-admit-see-all-answers"
                />
              ) : null}
            </View>
          ) : null}
        </View>
      ) : null}
      <DoorLoyalty part="DoorLoyaltySlot" eventId={eventId} checkIn={loyaltyFor} onClose={() => setLoyaltyFor(null)} inSheet scroller={scroller} />
      {admitError !== null ? (
        <View style={[styles.banner, styles.bannerError]} accessibilityLiveRegion="polite">
          <Text style={styles.bannerText}>{admitError}</Text>
        </View>
      ) : null}

      {enabled && query.isFetching && query.data === undefined ? (
        <View style={styles.stateRow} accessibilityRole="progressbar" accessibilityLabel="Searching">
          <ActivityIndicator color={color.text2} />
          <Text style={styles.helper}>Searching…</Text>
        </View>
      ) : null}

      {enabled && errorCopy !== null ? (
        <View style={styles.stateBlock}>
          <Text style={styles.errorText}>{errorCopy}</Text>
          <Button label="Try again" onPress={() => { void query.refetch(); }} variant="secondary" size="sm" accessibilityLabel="Try the search again" />
        </View>
      ) : null}

      {enabled && query.isSuccess && results.length === 0 ? (
        <Text style={styles.helper}>{`No one called "${debounced}" on this ${noun}'s list.`}</Text>
      ) : null}

      {enabled && results.length > 0 ? (
        <View style={styles.results}>
          {results.map((guest) => {
            const open = guest.tickets.filter((t) => ticketStateLabel(t) === null);
            const inside = guest.tickets.filter(isCheckedIn).map((t) => t.ticketId);
            return (
              <View key={guest.orderId} style={styles.guestRow}>
                <WordRow style={styles.guestHead}>
                  <Text style={styles.guestName}>{guest.displayName}</Text>
                  {guest.isGuestList ? <Pill variant="accent">Guest list</Pill> : null}
                </WordRow>
                <Text style={styles.guestMeta}>{guest.maskedEmail ?? "No email"}</Text>
                {guest.cameWithName !== null ? <Text style={styles.guestMeta}>{`with ${guest.cameWithName}`}</Text> : null}
                {guest.viaLinkLabel !== null ? <Text style={styles.guestMeta}>{`via ${guest.viaLinkLabel}`}</Text> : null}
                {(() => {
                  // issue #3281 — the start this guest booked, in the offering's zone.
                  const line = bookedStartLine(guest.bookedStartAt, timeZone);
                  return line !== null ? (
                    <Text style={styles.guestMeta} testID={`door-booked-${guest.orderId}`}>{line}</Text>
                  ) : null;
                })()}
                {(() => {
                  // issue #3281 — what this order still has to be handed. Not
                  // from an answer whose refresh failed: it may owe a refund.
                  const line = query.isError ? null : doorExtrasLine(readDoorExtras(guest.extras));
                  return line !== null ? (
                    <Text style={styles.guestMeta} testID={`door-extras-${guest.orderId}`}>{line}</Text>
                  ) : null;
                })()}
                {guest.tickets.map((ticket) => {
                  const state = ticketStateLabel(ticket);
                  return (
                    <WordRow
                      key={ticket.ticketId}
                      style={styles.ticketRow}
                      accessible={state !== null}
                      accessibilityLabel={state !== null ? `${guest.displayName}, ${ticket.ticketName}, ${state}` : undefined}
                    >
                      <Text style={styles.ticketName}>
                        {admittedEarlierDay(ticket) && ticket.usedAt !== null
                          ? `${ticket.ticketName} · first admitted ${formatClock(ticket.usedAt)}`
                          : ticket.ticketName}
                      </Text>
                      {state !== null ? (
                        <Text style={styles.ticketState}>{state}</Text>
                      ) : (
                        <Button
                          label="Admit"
                          onPress={() => { void admit(guest, [ticket]); }}
                          variant="primary"
                          size="sm"
                          loading={admitting === guest.orderId}
                          disabled={admitting !== null}
                          accessibilityLabel={`Admit ${guest.displayName}, ${ticket.ticketName}`}
                        />
                      )}
                    </WordRow>
                  );
                })}
                {open.length > 1 ? (
                  <Button
                    label={`Admit all ${open.length}`}
                    onPress={() => { void admit(guest, open); }}
                    variant="secondary"
                    size="sm"
                    disabled={admitting !== null}
                    accessibilityLabel={`Admit all ${open.length} tickets for ${guest.displayName}`}
                  />
                ) : null}
                <DoorLoyalty part="LoyaltyCardButton"
                  eventId={eventId}
                  guestName={guest.displayName}
                  isIn={inside.length > 0}
                  setWatch={setWatch}
                  onPress={() => setLoyaltyFor({ ref: loyaltyRefOf(guest.orderId, inside), opened: true })}
                />
              </View>
            );
          })}
          {query.data?.truncated === true ? (
            <Text style={styles.helper}>More people match. Type more of the name.</Text>
          ) : null}
        </View>
      ) : null}
    </View>
  );
};

export interface DoorGuestSearchSheetProps extends DoorGuestSearchPanelProps {
  visible: boolean;
  onClose: () => void;
  /**
   * #4514 wave 6 — the scanner's lazy "See all answers" sheet, rendered inside
   * this sheet so it presents over it (a modal over a modal). The scanner owns
   * the lazy load; this module never imports the forms renderer.
   */
  answers?: React.ReactNode;
}

export const DoorGuestSearchSheet: React.FC<DoorGuestSearchSheetProps> = ({ visible, onClose, answers = null, ...panel }) => {
  const scroller = useRef<RNScrollView>(null);
  return (
    <Sheet visible={visible} onClose={onClose} snapPoint="full">
      <View style={styles.sheetBody}>
        <View style={styles.sheetHead}>
          <Text style={styles.sheetTitle} accessibilityRole="header">Find a guest by name</Text>
          <Pressable onPress={onClose} accessibilityRole="button" accessibilityLabel="Close guest search" hitSlop={12} style={styles.closeHit}>
            <Text style={styles.closeText}>Close</Text>
          </Pressable>
        </View>
        <ScrollView
          ref={scroller}
          style={styles.scrollFlex}
          contentContainerStyle={styles.scrollContent}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          {visible ? <DoorGuestSearchPanel {...panel} scroller={scroller} autoFocus /> : null}
        </ScrollView>
        {answers}
      </View>
    </Sheet>
  );
};

const styles = StyleSheet.create({
  sheetBody: {
    flex: 1,
    // #4420: the Sheet owns the 20 side padding.
    paddingTop: space[4],
    paddingBottom: space[6],
  },
  sheetHead: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: space[2],
  },
  sheetTitle: {
    fontSize: 20,
    fontWeight: "700",
    color: color.text1,
  },
  closeHit: {
    minHeight: 44,
    minWidth: 44,
    alignItems: "flex-end",
    justifyContent: "center",
  },
  closeText: {
    fontSize: 14,
    fontWeight: "600",
    color: color.text1,
  },
  scrollFlex: {
    flex: 1,
  },
  scrollContent: {
    paddingBottom: space[7],
  },
  panel: {
    gap: space[2],
  },
  inputWrap: {
    backgroundColor: color.fill.inset,
    borderWidth: 1,
    borderColor: color.line,
    borderRadius: radiusTokens.md,
    paddingHorizontal: space[2] + 2,
    paddingVertical: 4,
  },
  inputDisabled: {
    opacity: 0.5,
  },
  input: {
    fontSize: 16,
    color: color.text1,
    minHeight: 44,
  },
  helper: {
    fontSize: 13,
    color: color.text3,
  },
  errorText: {
    fontSize: 13,
    color: color.danger,
  },
  banner: {
    borderRadius: radiusTokens.md,
    borderWidth: 1,
    padding: space[2] + 2,
  },
  bannerError: {
    borderColor: color.danger,
    backgroundColor: color.errorTint,
  },
  bannerText: {
    fontSize: 13,
    color: color.text1,
  },
  stateRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[2],
  },
  stateBlock: {
    gap: space[2],
    alignItems: "flex-start",
  },
  results: {
    gap: space[2],
  },
  guestRow: {
    gap: 6,
    padding: space[4] - 2,
    borderRadius: radiusTokens.md,
    borderWidth: 1,
    borderColor: color.line,
    backgroundColor: color.fill.inset,
  },
  guestHead: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[2],
  },
  guestName: {
    flexShrink: 1,
    fontSize: 15,
    fontWeight: "700",
    color: color.text1,
  },
  guestMeta: {
    fontSize: 12,
    color: color.text3,
  },
  ticketRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space[2],
    minHeight: 44,
  },
  ticketName: {
    flex: 1,
    fontSize: 13,
    color: color.text2,
  },
  ticketState: {
    fontSize: 13,
    fontWeight: "600",
    color: color.text1,
  },
  resultCard: {
    borderRadius: radiusTokens.lg,
    borderWidth: 1,
    padding: space[4],
    alignItems: "center",
    gap: 4,
  },
  resultOk: {
    borderColor: color.successText,
    backgroundColor: color.successTint,
  },
  resultWarn: {
    borderColor: color.lineStrong,
    backgroundColor: color.fill.tabOn,
  },
  resultBad: {
    borderColor: color.errorLine,
    backgroundColor: color.errorTint,
  },
  resultMessage: {
    fontSize: 16,
    fontWeight: "700",
    color: color.text1,
    textAlign: "center",
  },
  resultDetail: {
    fontSize: 13,
    color: color.text2,
    textAlign: "center",
  },
  doorBlock: {
    alignSelf: "stretch",
    alignItems: "center",
    gap: space[2],
    marginTop: space[1],
    paddingTop: space[2],
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: color.line,
  },
  doorHeader: {
    fontSize: 12,
    color: color.text3,
    textAlign: "center",
  },
  doorLine: {
    color: color.text1,
  },
  doorLineWarn: {
    color: color.warningText,
    fontWeight: "600",
  },
  doorLineMuted: {
    color: color.text3,
  },
});

export default DoorGuestSearchSheet;
