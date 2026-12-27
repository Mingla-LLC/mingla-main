/**
 * /event/[id]/scanner — J-S1+S2+S3+S4 Scanner camera screen (Cycle 11).
 *
 * Operator-side route. Camera permission gate → CameraView with QR-only
 * barcode scanner → result overlay (success/duplicate/wrong_event/not_found/
 * void/cancelled_order) → session activity log (collapsible bottom).
 *
 * I-27: Single-device duplicate prevention via getSuccessfulScanByTicketId.
 * Cross-device enforcement deferred to B-cycle DB partial UNIQUE index.
 *
 * [TRANSITIONAL] offlineQueued: true on every scan today (no backend sync).
 *
 * Per Cycle 11 SPEC §4.10/J-S1+J-S2+J-S3+J-S4.
 */

import React, {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AccessibilityInfo,
  ActivityIndicator,
  Animated,
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  CameraView,
  useCameraPermissions,
  type BarcodeScanningResult,
} from "expo-camera";
import * as Haptics from "expo-haptics";
import { WordRow } from "@mingla/offering-rendering/WordRow";

import {
  radius as radiusTokens,
  color,
  space,
  materials,
  scrim,
} from "../../../../src/constants/designSystem";
import {
  useScanStore,
  type ScanResult,
} from "../../../../src/store/scanStore";
import { useAuth } from "../../../../src/context/AuthContext";
import { useManagedEventRoute } from "../../../../src/hooks/useManagedEventRoute";
import {
  capitalizeNoun,
  offeringKindConfig,
  offeringKindFromEventType,
} from "../../../../src/components/offering/offeringKind";
import {
  ScanTicketError,
  scanTicket,
} from "../../../../src/services/scanTicketService";
// Public-event occurrences + describeScanResult stay behind on-intent dynamic
// imports in handleBarcodeScanned so they do not grow the web __common boot
// chunk (orch-1083 / bundle-baseline-movement).
import type { ScanResultCopy } from "../../../../src/components/scanner/scanResultCopy";
import type { AdmitResponse } from "../../../../src/services/guestListService";

import { Button } from "../../../../src/components/ui/Button";
import { EmptyState } from "../../../../src/components/ui/EmptyState";
import { Icon } from "../../../../src/components/ui/Icon";
import { IconChrome } from "../../../../src/components/ui/IconChrome";
import { DoorLoyalty } from "../../../../src/components/scanner/loyalty/DoorLoyalty";
import type { DoorLoyaltyGuest } from "../../../../src/components/scanner/loyalty/DoorLoyaltySlot";
import { doorExtrasLine, readDoorExtras } from "../../../../src/components/scanner/doorExtras";
import { doorBookedLine } from "../../../../src/utils/bookedStart";

// ---- Helpers --------------------------------------------------------

// #4514 §6 — the server (scan-ticket, _shared/doorBookedStart.ts) sends the
// door line ready to show: at most 3 lines, each answer already cut. This
// screen only checks the shape and renders it; it never formats answers.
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

// issue #3827 — the door "Find by name" sheet loads on first open, so it stays
// out of the business-web boot chunk (__common ceiling, orch-1083).
const DoorGuestSearchSheet = lazy(() =>
  import("../../../../src/components/scanner/DoorGuestSearchSheet").then((m) => ({
    default: m.DoorGuestSearchSheet,
  })),
);

// #4514 wave 6 — "See all answers" loads through the forms renderer's ONE lazy
// owner, so the renderer never reaches the business-web boot chunk.
const DoorAnswersSheet = lazy(() =>
  import("../../../../src/components/checkout/intake/formRenderingPrimitives").then((m) => ({
    default: m.DoorAnswersSheet,
  })),
);

const RESULT_OVERLAY_DURATION_MS = 3000;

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

// ORCH-0793 — render an upcoming door time as the operator reads it.
// Same day → "at 9:00 PM"; tomorrow → "tomorrow 9:00 PM";
// further out → "Fri Nov 14, 9:00 PM". UTC ISO in, locale string out.
const formatDoorTime = (iso: string): string => {
  const then = new Date(iso);
  if (Number.isNaN(then.getTime())) return "";
  const now = new Date();
  const sameDay =
    then.getFullYear() === now.getFullYear() &&
    then.getMonth() === now.getMonth() &&
    then.getDate() === now.getDate();
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const isTomorrow =
    then.getFullYear() === tomorrow.getFullYear() &&
    then.getMonth() === tomorrow.getMonth() &&
    then.getDate() === tomorrow.getDate();
  const time = then.toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });
  if (sameDay) return `at ${time}`;
  if (isTomorrow) return `tomorrow ${time}`;
  const date = then.toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
  return `${date}, ${time}`;
};

interface ResultOverlayState {
  kind: ScanResult;
  message: string;
  detail?: string;
  /** issue #3281 — what the guest is still owed; never clipped. */
  extras?: string;
  /** issue #3281 — "Booked for Sat, Nov 14, 7:30 PM"; never clipped. */
  booked?: string;
  /** #4514 §6 — the door line (marked answers, not answered, unavailable). */
  door?: DoorLine;
  /** #4514 wave 6 — the scan that "See all answers" opens, with the guest's name. */
  answersFor?: { scanId: string; guestName: string };
}

interface ResultOverlaySpec {
  iconName: "check" | "flag" | "close";
  iconColor: string;
  badgeBg: string;
}

const overlaySpec = (kind: ScanResult): ResultOverlaySpec => {
  switch (kind) {
    case "success":
      return {
        iconName: "check",
        iconColor: color.successText,
        badgeBg: color.successTint,
      };
    case "duplicate":
      return {
        iconName: "flag",
        iconColor: color.text1,
        badgeBg: color.fill.tabOn,
      };
    case "wrong_event":
    case "not_found":
    case "void":
    case "cancelled_order":
      return {
        iconName: "close",
        iconColor: color.danger,
        badgeBg: color.errorTint,
      };
    // ORCH-0793 — time-window discriminators. Warning tone (amber/flag)
    // matches "duplicate" because both are recoverable: the ticket stays
    // valid and the buyer can re-scan inside the window.
    case "not_yet_open":
    case "event_ended":
      return {
        iconName: "flag",
        iconColor: color.text1,
        badgeBg: color.fill.tabOn,
      };
    default: {
      const _exhaust: never = kind;
      return _exhaust;
    }
  }
};

// ---- Screen ---------------------------------------------------------

export default function ScannerCameraRoute(): React.ReactElement {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const params = useLocalSearchParams<{ id: string | string[] }>();
  const eventId = Array.isArray(params.id) ? params.id[0] : params.id;
  const { user } = useAuth();
  const operatorAccountId = user?.id ?? "anonymous";

  const routeEvent = useManagedEventRoute(
    typeof eventId === "string" ? eventId : null,
  );
  const event = routeEvent.event;
  // META-ORCH-1059 — kind-aware copy lens for the shared scanner screen.
  const kindCfg = offeringKindConfig(
    offeringKindFromEventType(event?.event_type),
  );

  useEffect(() => {
    if (routeEvent.replacementEventId !== null) {
      router.replace(`/event/${routeEvent.replacementEventId}/scanner` as never);
    }
  }, [routeEvent.replacementEventId, router]);

  const [permission, requestPermission] = useCameraPermissions();

  const [overlay, setOverlay] = useState<ResultOverlayState | null>(null);
  const overlayVisibleRef = useRef<boolean>(false);
  // issue #3281 PR8 — per-scan generation so late enrichment cannot overwrite
  // a newer scan (or a dismissed overlay that a later scan reopened).
  const enrichmentGenerationRef = useRef<number>(0);
  const overlayTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const answersOpenRef = useRef<boolean>(false);
  const overlayAnim = useRef(new Animated.Value(0)).current;
  // Cycle 17c §F.2 — respect OS reduce-motion preference per I-40 spirit.
  // Old RN Animated API has no useReducedMotion; subscribe to AccessibilityInfo.
  const reduceMotionRef = useRef<boolean>(false);
  useEffect(() => {
    let mounted = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((enabled) => {
      if (mounted) reduceMotionRef.current = enabled;
    });
    const sub = AccessibilityInfo.addEventListener(
      "reduceMotionChanged",
      (enabled: boolean) => {
        reduceMotionRef.current = enabled;
      },
    );
    return (): void => {
      mounted = false;
      sub.remove();
    };
  }, []);

  const [logExpanded, setLogExpanded] = useState<boolean>(false);
  // issue #3827 — door "Find by name".
  const [findOpen, setFindOpen] = useState<boolean>(false);
  // #4514 wave 6 — the guest whose full answers are open (holds the card open).
  const [answersOpen, setAnswersOpen] = useState<{ scanId: string; guestName: string } | null>(null);
  // #5022 — whose loyalty card to show. Never read by the scanning path.
  const [loyaltyFor, setLoyaltyFor] = useState<DoorLoyaltyGuest | null>(null);
  const clearLoyalty = useCallback((): void => setLoyaltyFor(null), []);
  const sessionStartRef = useRef<string>(new Date().toISOString());

  // Session log — raw subscription + useMemo (selector pattern rule).
  const allScans = useScanStore((s) => s.entries);
  const sessionScans = useMemo(() => {
    if (typeof eventId !== "string") return [];
    return allScans
      .filter(
        (s) =>
          s.eventId === eventId &&
          s.scannerUserId === operatorAccountId &&
          s.scannedAt >= sessionStartRef.current,
      )
      .slice(0, 10);
  }, [allScans, eventId, operatorAccountId]);

  const sessionScanTotal = useMemo(() => {
    if (typeof eventId !== "string") return 0;
    return allScans.filter(
      (s) =>
        s.eventId === eventId &&
        s.scannerUserId === operatorAccountId &&
        s.scannedAt >= sessionStartRef.current,
    ).length;
  }, [allScans, eventId, operatorAccountId]);

  const handleBack = useCallback((): void => {
    if (router.canGoBack()) {
      router.back();
    } else if (typeof eventId === "string") {
      router.replace(`/event/${eventId}` as never);
    }
  }, [router, eventId]);

  const handleAllowCamera = useCallback(async (): Promise<void> => {
    await requestPermission();
  }, [requestPermission]);

  const handleOpenSettings = useCallback((): void => {
    void Linking.openSettings();
  }, []);

  const dismissOverlay = useCallback((): void => {
    overlayVisibleRef.current = false;
    enrichmentGenerationRef.current += 1;
    if (reduceMotionRef.current) {
      // Cycle 17c §F.2 — instant set when reduce-motion ON; preserves the
      // post-fade callback (setOverlay(null)) by invoking it synchronously.
      overlayAnim.setValue(0);
      setOverlay(null);
    } else {
      Animated.timing(overlayAnim, {
        toValue: 0,
        duration: 250,
        useNativeDriver: true,
      }).start(() => {
        setOverlay(null);
      });
    }
    if (overlayTimerRef.current !== null) {
      clearTimeout(overlayTimerRef.current);
      overlayTimerRef.current = null;
    }
  }, [overlayAnim]);

  const showResult = useCallback(
    (next: ResultOverlayState): void => {
      if (overlayTimerRef.current !== null) {
        clearTimeout(overlayTimerRef.current);
        overlayTimerRef.current = null;
      }
      overlayVisibleRef.current = true;
      setOverlay(next);
      if (reduceMotionRef.current) {
        // Cycle 17c §F.2 — instant set when reduce-motion ON.
        overlayAnim.setValue(1);
      } else {
        Animated.timing(overlayAnim, {
          toValue: 1,
          duration: 250,
          useNativeDriver: true,
        }).start();
      }
      // #4514 wave 6 — while a guest's answers are open the card stays.
      if (answersOpenRef.current) return;
      overlayTimerRef.current = setTimeout(() => {
        dismissOverlay();
      }, RESULT_OVERLAY_DURATION_MS);
    },
    [overlayAnim, dismissOverlay],
  );

  // Cleanup the overlay timer on unmount
  useEffect(() => {
    return (): void => {
      if (overlayTimerRef.current !== null) {
        clearTimeout(overlayTimerRef.current);
        overlayTimerRef.current = null;
      }
    };
  }, []);

  const recordServerScan = useCallback(
    (scan: {
      result: ScanResult;
      ticketId: string | null;
      orderId: string | null;
      buyerName: string | null;
      ticketName: string | null;
      via?: "qr" | "manual";
    }): void => {
      if (event === null || scan.ticketId === null) return;
      useScanStore.getState().recordScan({
        ticketId: scan.ticketId,
        orderId: scan.orderId ?? "",
        eventId: event.id,
        brandId: event.brandId,
        scannerUserId: operatorAccountId,
        scanResult: scan.result,
        via: scan.via ?? "qr",
        offlineQueued: false,
        buyerNameAtScan: scan.buyerName ?? "",
        ticketNameAtScan: scan.ticketName ?? "",
      });
    },
    [event, operatorAccountId],
  );

  const handleBarcodeScanned = useCallback(
    (scan: BarcodeScanningResult): void => {
      if (overlayVisibleRef.current) return; // guard against double-fire
      if (event === null) return;
      overlayVisibleRef.current = true;
      enrichmentGenerationRef.current += 1;
      const enrichmentGeneration = enrichmentGenerationRef.current;
      clearLoyalty(); // The last guest's card never waits beside the next one.
      void (async () => {
        try {
          const result = await scanTicket(event.id, scan.data);
          const kind = result.result as ScanResult;
          recordServerScan({
            result: kind,
            ticketId: result.ticketId,
            orderId: result.orderId,
            buyerName: result.buyerName,
            ticketName: result.ticketName,
          });
          // Authoritative scan outcome first — never block the overlay /
          // haptics on optional day-label enrichment (ticket already consumed).
          const admittedId =
            typeof result.eventDateId === "string" ? result.eventDateId : null;
          // issue #3281 — what this guest is still owed, under the ticket.
          const extrasLine =
            kind === "success" || kind === "duplicate"
              ? doorExtrasLine(readDoorExtras(result.extras), admittedId)
              : null;
          const extras = extrasLine ?? undefined;
          // issue #3281 — the start this guest booked, in the offering's zone.
          const booked =
            doorBookedLine(kind, result.bookedStartAt, event.timezone) ??
            undefined;
          // #4514 §6 — the door line, only on a ticket the door let in. The
          // server never sends it otherwise; this guard keeps it that way.
          const door =
            kind === "success" || kind === "duplicate"
              ? readDoorLine(result.doorAnswers) ?? undefined
              : undefined;
          const answersFor =
            door?.fullAnswers === true && typeof result.scanId === "string"
              ? { scanId: result.scanId, guestName: result.buyerName ?? "Guest" }
              : undefined;
          if (kind === "success") {
            showResult({
              kind,
              message: `${result.buyerName ?? "Guest"} checked in`,
              detail: result.ticketName ?? "Ticket",
              extras,
              booked,
              door,
              answersFor,
            });
            void Haptics.notificationAsync(
              Haptics.NotificationFeedbackType.Success,
            );
          } else {
            let message: string;
            let detail: string | undefined = result.ticketName ?? undefined;
            if (kind === "duplicate") {
              message = "Already checked in";
            } else if (kind === "wrong_event") {
              message = `Different ${kindCfg.noun}`;
            } else if (kind === "void") {
              message = "Ticket not valid";
            } else if (kind === "not_yet_open") {
              message = "Doors aren't open yet";
              detail = result.nextStartAt
                ? `Opens ${formatDoorTime(result.nextStartAt)}`
                : "Try again closer to start time";
            } else if (kind === "event_ended") {
              message = result.lastEndAt
                ? `${capitalizeNoun(kindCfg.noun)} ended ${formatRelativeTime(result.lastEndAt)}`
                : `${capitalizeNoun(kindCfg.noun)} has ended`;
              detail = `Ticket can't be used after the ${kindCfg.noun}`;
            } else {
              message = "Ticket not found";
            }
            showResult({ kind, message, detail, extras, booked, door, answersFor });
            void Haptics.notificationAsync(
              kind === "duplicate" ||
                kind === "not_yet_open" ||
                kind === "event_ended"
                ? Haptics.NotificationFeedbackType.Warning
                : Haptics.NotificationFeedbackType.Error,
            );
          }
          // #5022 — the result is on screen; the guest card follows by itself.
          setLoyaltyFor(
            (kind === "success" || kind === "duplicate") && result.ticketId !== null
              ? { ref: `ticket:${result.ticketId}` }
              : null,
          );
          // issue #3281 PR8 — enrich day copy in the background when the
          // server named an occurrence. Import via DoorGuestSearchSheet so
          // scanResultCopy stays in that one async chunk (__common ceiling).
          if (admittedId === null) return;
          try {
            const [
              { describeScanResult, shouldApplyScanEnrichment },
              { getPublicEventById },
              { supabase },
            ] = await Promise.all([
              import("../../../../src/components/scanner/DoorGuestSearchSheet"),
              import("../../../../src/services/publicEventsService"),
              import("../../../../src/services/supabase"),
            ]);
            const formatOccurrenceDayLabel = (
              startAt: string,
              timezone?: string | null,
            ): string | null => {
              try {
                return new Intl.DateTimeFormat(undefined, {
                  weekday: "short",
                  day: "numeric",
                  month: "short",
                  timeZone: timezone || undefined,
                }).format(new Date(startAt));
              } catch {
                return null;
              }
            };
            type DoorOccurrence = {
              id: string;
              startAt: string;
              timezone?: string | null;
              overrideTitle?: string | null;
            };
            let occurrences: DoorOccurrence[] = [];
            let allDaysPass = false;
            const detail = await getPublicEventById(event.id);
            if (detail !== null) {
              occurrences = (detail.occurrences ?? []).map((o) => ({
                id: o.id,
                startAt: o.startAt,
                timezone: o.timezone,
                overrideTitle: o.overrideTitle ?? null,
              }));
              allDaysPass = detail.allDaysPass === true;
            }
            let admittedOcc =
              occurrences.find((o) => o.id === admittedId) ?? null;
            let fromBuyerSchedule = admittedOcc !== null;
            // Buyer checkout drops ended occurrences; biz_ticket_scan still
            // admits for +6h. Resolve the named day from event_dates so the
            // door keeps its label without widening the public reader.
            if (admittedOcc === null) {
              const { data: dateRow } = await supabase
                .from("event_dates")
                .select("id, start_at, timezone, override_title")
                .eq("id", admittedId)
                .eq("event_id", event.id)
                .maybeSingle();
              if (
                dateRow !== null &&
                typeof (dateRow as { start_at?: unknown }).start_at === "string"
              ) {
                const row = dateRow as {
                  id: string;
                  start_at: string;
                  timezone?: string | null;
                  override_title?: string | null;
                };
                admittedOcc = {
                  id: row.id,
                  startAt: row.start_at,
                  timezone: row.timezone ?? null,
                  overrideTitle: row.override_title ?? null,
                };
              }
            }
            if (admittedOcc === null) return;
            const dayLabel = formatOccurrenceDayLabel(
              admittedOcc.startAt,
              admittedOcc.timezone,
            );
            // Pass progress needs a complete upcoming schedule; skip it when
            // we had to fall back past the buyer filter (incomplete M).
            const passTotal =
              fromBuyerSchedule && allDaysPass && occurrences.length > 1
                ? occurrences.length
                : null;
            const passIndex =
              passTotal !== null
                ? occurrences.findIndex((o) => o.id === admittedOcc.id) + 1
                : null;
            if (
              !shouldApplyScanEnrichment({
                enrichmentGeneration,
                activeGeneration: enrichmentGenerationRef.current,
                overlayVisible: overlayVisibleRef.current,
              })
            ) {
              return;
            }
            const copy = describeScanResult(
              kind,
              {
                buyerName: result.buyerName,
                ticketName: result.ticketName,
                nextStartAt: result.nextStartAt,
                lastEndAt: result.lastEndAt,
                eventDateId: admittedId,
                dayLabel,
                overrideTitle: admittedOcc.overrideTitle ?? null,
                passIndex,
                passTotal,
              },
              kindCfg.noun,
            );
            showResult({
              kind: copy.kind,
              message: copy.message,
              detail: copy.detail,
              extras,
              booked,
              door,
              answersFor,
            });
          } catch {
            // Keep the authoritative base overlay.
          }
        } catch (error) {
          // ORCH-0795: surface the real edge-function failure reason.
          // ScanTicketError.code tells us whether the scanner is not
          // authorized (403/scanner_not_authorized) vs. a generic failure.
          let message = "Scan failed";
          let detail: string | undefined =
            error instanceof Error && error.message
              ? error.message
              : undefined;
          if (error instanceof ScanTicketError) {
            if (error.code === "scanner_not_authorized") {
              message = `You're not authorized to scan this ${kindCfg.noun}`;
              detail = `Ask the ${kindCfg.noun} owner to add you as a scanner.`;
            } else if (error.code === "auth_required") {
              message = "Please sign in again";
              detail = "Your session expired.";
            }
          }
          showResult({
            kind: "not_found",
            message,
            detail,
          });
          void Haptics.notificationAsync(
            Haptics.NotificationFeedbackType.Error,
          );
        }
      })();
    },
    [event, showResult, recordServerScan, kindCfg.noun, clearLoyalty],
  );

  // issue #3827 — a name admit gets the same result card, haptics and
  // session-log line as a QR scan. The session log stays a mirror only.
  const handleNameAdmitted = useCallback(
    (copy: ScanResultCopy, response: AdmitResponse): void => {
      recordServerScan({
        result: copy.kind,
        ticketId: response.ticketId,
        orderId: response.orderId,
        buyerName: response.buyerName,
        ticketName: response.ticketName,
        via: "manual",
      });
      void Haptics.notificationAsync(
        copy.tone === "success"
          ? Haptics.NotificationFeedbackType.Success
          : copy.tone === "warning"
            ? Haptics.NotificationFeedbackType.Warning
            : Haptics.NotificationFeedbackType.Error,
      );
    },
    [recordServerScan],
  );

  // #4514 wave 6 — "See all answers": hold the result card open (no 3 s
  // self-close) while the guest's answers are open; closing them closes both.
  const handleOpenAnswers = useCallback(
    (target: { scanId: string; guestName: string }): void => {
      if (overlayTimerRef.current !== null) {
        clearTimeout(overlayTimerRef.current);
        overlayTimerRef.current = null;
      }
      answersOpenRef.current = true;
      setAnswersOpen(target);
    },
    [],
  );
  const handleCloseAnswers = useCallback((): void => {
    answersOpenRef.current = false;
    setAnswersOpen(null);
    dismissOverlay();
  }, [dismissOverlay]);

  // ---- Not-found shell ---------------------------------------------
  if (event === null && routeEvent.isLoading && typeof eventId === "string") {
    return (
      <View
        style={[styles.host, { paddingTop: insets.top }]}
      >
        <View style={styles.chromeRow}>
          <IconChrome
            icon="close"
            size={36}
            onPress={handleBack}
            accessibilityLabel="Back"
          />
          <Text style={styles.chromeTitle}>Scan tickets</Text>
          <View style={styles.chromeRightSlot} />
        </View>
        <View style={styles.emptyHost}>
          {/* META-ORCH-1059 — kept generic "Loading event..." on purpose: the
              row is still resolving here (event === null), so kind is unknown;
              also the locked shared-route-recovery marker. Kind-aware copy
              applies on the steady-state strings below. */}
          <Text style={styles.loadingText}>Loading event...</Text>
        </View>
      </View>
    );
  }

  if (event === null || typeof eventId !== "string") {
    return (
      <View
        style={[styles.host, { paddingTop: insets.top }]}
      >
        <View style={styles.chromeRow}>
          <IconChrome
            icon="close"
            size={36}
            onPress={handleBack}
            accessibilityLabel="Back"
          />
          <Text style={styles.chromeTitle}>Scan tickets</Text>
          <View style={styles.chromeRightSlot} />
        </View>
        <View style={styles.emptyHost}>
          <EmptyState
            illustration="ticket"
            title={`${capitalizeNoun(kindCfg.noun)} not found`}
            description="It may have been deleted."
          />
        </View>
      </View>
    );
  }

  // ---- Permission states -------------------------------------------
  if (permission === null) {
    return (
      <View style={[styles.host, { paddingTop: insets.top }]}>
        <View style={styles.chromeRow}>
          <IconChrome
            icon="close"
            size={36}
            onPress={handleBack}
            accessibilityLabel="Back"
          />
          <Text style={styles.chromeTitle}>Scan tickets</Text>
          <View style={styles.chromeRightSlot} />
        </View>
        <View style={styles.emptyHost}>
          <ActivityIndicator color={color.text1} />
        </View>
      </View>
    );
  }

  if (!permission.granted) {
    const askable = permission.canAskAgain;
    return (
      <View style={[styles.host, { paddingTop: insets.top }]}>
        <View style={styles.chromeRow}>
          <IconChrome
            icon="close"
            size={36}
            onPress={handleBack}
            accessibilityLabel="Back"
          />
          <Text style={styles.chromeTitle}>Scan tickets</Text>
          <View style={styles.chromeRightSlot} />
        </View>
        <View style={styles.permWrap}>
          <View style={styles.permIconBadge}>
            <Icon name="qr" size={36} color={color.text1} />
          </View>
          <Text style={styles.permTitle}>
            {askable
              ? "Camera access needed"
              : "Camera access blocked"}
          </Text>
          <Text style={styles.permCopy}>
            {askable
              ? "Camera access needed to scan tickets at the door."
              : "Camera access blocked. Open settings to enable."}
          </Text>
          <View style={styles.permActions}>
            <Button
              label={askable ? "Allow camera access" : "Open Settings"}
              onPress={askable ? handleAllowCamera : handleOpenSettings}
              variant="primary"
              size="lg"
              fullWidth
              accessibilityLabel={
                askable
                  ? "Allow camera access for scanning"
                  : "Open device settings to enable camera"
              }
            />
          </View>
        </View>
      </View>
    );
  }

  // ---- Granted: camera viewport -----------------------------------
  // #4514 wave 6 — the one lazy "See all answers" sheet. Opened from the scan
  // card it sits at the root; opened from "Find by name" it renders inside the
  // search sheet (a modal over that modal), so the search stays where it was.
  const answersSheet =
    answersOpen !== null ? (
      <Suspense
        fallback={
          <View style={styles.answersLoading} testID="door-answers-chunk-loading">
            <ActivityIndicator color={color.textStrong} />
          </View>
        }
      >
        <DoorAnswersSheet
          visible
          onClose={handleCloseAnswers}
          eventId={event.id}
          scanId={answersOpen.scanId}
          guestName={answersOpen.guestName}
        />
      </Suspense>
    ) : null;

  return (
    <View style={[styles.host, { paddingTop: insets.top }]}>
      <View style={styles.chromeRow}>
        <IconChrome
          icon="close"
          size={36}
          onPress={handleBack}
          accessibilityLabel="Back"
        />
        <Text style={styles.chromeTitle}>Scan tickets</Text>
        <View style={styles.chromeRightSlot} />
      </View>

      {/* Camera viewport */}
      <View style={styles.cameraWrap}>
        <CameraView
          style={StyleSheet.absoluteFill}
          barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
          onBarcodeScanned={handleBarcodeScanned}
          accessibilityLabel="QR scanner camera viewport"
        />
        {/* Reticle overlay */}
        <View style={styles.reticleWrap} pointerEvents="none">
          <View style={styles.reticle} />
          <Text style={styles.reticleHelper}>
            Point camera at ticket QR code
          </Text>
        </View>

        {/* Result overlay (J-S2) */}
        {overlay !== null ? (
          <Animated.View
            style={[
              styles.overlayHost,
              {
                opacity: overlayAnim,
                transform: [
                  {
                    translateY: overlayAnim.interpolate({
                      inputRange: [0, 1],
                      outputRange: [80, 0],
                    }),
                  },
                ],
              },
            ]}
            pointerEvents="auto"
          >
            <Pressable
              onPress={dismissOverlay}
              style={styles.overlayCard}
              accessibilityRole="button"
              // issue #3281 — a screen reader hears the result, the ticket and
              // what the guest is still owed, not only how to dismiss it.
              accessibilityLabel={[
                overlay.message,
                overlay.detail,
                overlay.booked,
                overlay.extras,
                overlay.door?.header ?? undefined,
                overlay.door?.lines.join(" · "),
              ]
                .filter((part): part is string => typeof part === "string" && part.length > 0)
                .join(". ")}
              accessibilityHint="Dismisses the scan result"
              accessibilityLiveRegion="polite"
            >
              <View
                style={[
                  styles.overlayIconBadge,
                  { backgroundColor: overlaySpec(overlay.kind).badgeBg },
                ]}
              >
                <Icon
                  name={overlaySpec(overlay.kind).iconName}
                  size={32}
                  color={overlaySpec(overlay.kind).iconColor}
                />
              </View>
              <Text style={styles.overlayMessage} numberOfLines={2}>
                {overlay.message}
              </Text>
              {overlay.detail !== undefined ? (
                <Text style={styles.overlayDetail} numberOfLines={2}>
                  {overlay.detail}
                </Text>
              ) : null}
              {overlay.booked !== undefined ? (
                <Text style={styles.overlayDetail} testID="scan-result-booked">
                  {overlay.booked}
                </Text>
              ) : null}
              {overlay.extras !== undefined ? (
                // issue #3281 — its own line, unclipped: a long ticket or day
                // label must not hide a count or an "(another day)".
                <Text style={styles.overlayDetail} testID="scan-result-extras">
                  {overlay.extras}
                </Text>
              ) : null}
              {overlay.door !== undefined ? (
                // #4514 §6 — under the name, ticket, extras and booked lines,
                // above a hairline. One line, two at most.
                <View style={styles.doorBlock} testID="scan-result-door">
                  {overlay.door.header !== null ? (
                    <Text style={styles.doorHeader} numberOfLines={1}>
                      {overlay.door.header}
                    </Text>
                  ) : null}
                  <Text
                    style={[
                      styles.doorLine,
                      overlay.door.state === "not_answered"
                        ? styles.doorLineWarn
                        : overlay.door.state === "unavailable"
                          ? styles.doorLineMuted
                          : null,
                    ]}
                    numberOfLines={2}
                    testID={`scan-result-door-${overlay.door.state}`}
                  >
                    {overlay.door.lines.join(" · ")}
                  </Text>
                  {overlay.answersFor !== undefined ? (
                    <Button
                      label="See all answers"
                      variant="secondary"
                      size="sm"
                      onPress={() => {
                        if (overlay.answersFor !== undefined) handleOpenAnswers(overlay.answersFor);
                      }}
                      accessibilityHint="Opens this guest's answers"
                      testID="scan-result-see-all-answers"
                    />
                  ) : null}
                </View>
              ) : null}
            </Pressable>
          </Animated.View>
        ) : null}
      </View>

      {/* #5022 — under the camera, so the next scan is always possible */}
      <DoorLoyalty part="DoorLoyaltySlot" eventId={event.id} checkIn={loyaltyFor} onClose={clearLoyalty} />

      {/* issue #3827 — find a guest without their QR */}
      <View style={styles.findWrap}>
        <Pressable
          onPress={() => setFindOpen(true)}
          accessibilityRole="button"
          accessibilityLabel="Find by name"
          style={styles.findPill}
          testID="scanner-find-by-name"
        >
          <Icon name="search" size={16} color={color.textStrong} />
          <Text style={styles.findPillText}>Find by name</Text>
        </Pressable>
      </View>

      {/* Session activity log (J-S4) */}
      <View
        style={[
          styles.logHost,
          { paddingBottom: insets.bottom + space[2] },
        ]}
      >
        <Pressable
          onPress={() => setLogExpanded((v) => !v)}
          accessibilityRole="button"
          accessibilityLabel={
            logExpanded ? "Collapse session log" : "Expand session log"
          }
          style={styles.logHeader}
        >
          <Text style={styles.logHeaderText}>
            Recent scans ({sessionScanTotal})
          </Text>
          <Icon
            name={logExpanded ? "chevD" : "chevU"}
            size={16}
            color={color.text3}
          />
        </Pressable>
        {logExpanded ? (
          sessionScans.length === 0 ? (
            <View style={styles.logEmpty}>
              <Text style={styles.logEmptyText}>
                No scans yet. Point the camera at a ticket QR code.
              </Text>
            </View>
          ) : (
            <ScrollView
              style={styles.logScroll}
              contentContainerStyle={styles.logScrollContent}
              showsVerticalScrollIndicator={false}
            >
              {sessionScans.map((scan) => (
                <SessionLogRow key={scan.id} scan={scan} />
              ))}
            </ScrollView>
          )
        ) : null}
      </View>

      {answersOpen !== null && !findOpen ? answersSheet : null}

      {findOpen ? (
        <Suspense fallback={null}>
          <DoorGuestSearchSheet
            visible={findOpen}
            onClose={() => setFindOpen(false)}
            eventId={event.id}
            noun={kindCfg.noun}
            onAdmitted={handleNameAdmitted}
            onAdmitStart={clearLoyalty}
            timeZone={event.timezone}
            onOpenAnswers={handleOpenAnswers}
            answers={answersOpen !== null ? answersSheet : null}
          />
        </Suspense>
      ) : null}
    </View>
  );
}

// ---- SessionLogRow -------------------------------------------------

interface SessionLogRowProps {
  scan: ReturnType<typeof useScanStore.getState>["entries"][number];
}

const SESSION_RESULT_LABEL: Record<ScanResult, string> = {
  success: "PAID",
  duplicate: "DUPE",
  wrong_event: "WRONG",
  not_found: "404",
  void: "VOID",
  cancelled_order: "CXLD",
  // ORCH-0793 — time-window discriminators in the session log tail.
  not_yet_open: "EARLY",
  event_ended: "LATE",
};

const SESSION_RESULT_ICON: Record<ScanResult, "check" | "flag" | "close"> = {
  success: "check",
  duplicate: "flag",
  wrong_event: "close",
  not_found: "close",
  void: "close",
  cancelled_order: "close",
  not_yet_open: "flag",
  event_ended: "flag",
};

const SessionLogRow: React.FC<SessionLogRowProps> = ({ scan }) => {
  const spec = overlaySpec(scan.scanResult);
  const iconName = SESSION_RESULT_ICON[scan.scanResult];
  const buyer =
    scan.buyerNameAtScan.trim().length > 0 ? scan.buyerNameAtScan : "—";
  const ticketName =
    scan.ticketNameAtScan.trim().length > 0
      ? scan.ticketNameAtScan
      : scan.ticketId.startsWith("cg_")
        ? "Comp"
        : "Ticket";
  return (
    <WordRow style={styles.logRow} before={<View
        style={[styles.logRowIconBadge, { backgroundColor: spec.badgeBg }]}
      >
        <Icon name={iconName} size={14} color={spec.iconColor} />
      </View>}>
      <View style={styles.logRowCol}>
        <Text style={styles.logRowName}>
          {buyer}
        </Text>
        <Text style={styles.logRowSubline}>
          {ticketName}
        </Text>
      </View>
      <View style={styles.logRowRight}>
        <Text style={styles.logRowTime}>
          {formatRelativeTime(scan.scannedAt)}
        </Text>
        <View style={styles.logRowBadge}>
          <Text style={styles.logRowBadgeText}>
            {SESSION_RESULT_LABEL[scan.scanResult]}
          </Text>
        </View>
      </View>
    </WordRow>
  );
};

// ---- Styles --------------------------------------------------------

const styles = StyleSheet.create({
  host: {
    flex: 1,
    backgroundColor: color.mask,
  },
  chromeRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: space[4],
    paddingTop: space[2],
    paddingBottom: space[2],
    gap: space[2],
    backgroundColor: scrim.modal,
  },
  chromeTitle: {
    flex: 1,
    fontSize: 17,
    fontWeight: "600",
    color: color.textStrong,
    letterSpacing: -0.2,
    textAlign: "center",
  },
  chromeRightSlot: {
    width: 36,
  },
  emptyHost: {
    flex: 1,
    paddingHorizontal: space[6],
    justifyContent: "center",
    alignItems: "center",
  },
  loadingText: {
    fontSize: 14,
    color: color.text2,
    textAlign: "center",
  },
  permWrap: {
    flex: 1,
    paddingHorizontal: space[6],
    paddingVertical: space[7],
    justifyContent: "center",
    alignItems: "center",
    gap: space[2],
  },
  permIconBadge: {
    width: 96,
    height: 96,
    borderRadius: 48,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: color.fill.inset,
    borderWidth: 1,
    borderColor: color.line,
    marginBottom: space[4],
  },
  permTitle: {
    fontSize: 20,
    fontWeight: "700",
    color: color.text1,
    letterSpacing: -0.2,
    textAlign: "center",
  },
  permCopy: {
    fontSize: 14,
    color: color.text2,
    lineHeight: 20,
    textAlign: "center",
    maxWidth: 320,
    marginBottom: space[6],
  },
  permActions: {
    alignSelf: "stretch",
    paddingHorizontal: space[6],
  },
  cameraWrap: {
    flex: 1,
    backgroundColor: color.mask,
  },
  reticleWrap: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "center",
    justifyContent: "center",
    gap: space[4],
  },
  reticle: {
    width: 240,
    height: 240,
    borderRadius: 8,
    borderWidth: 2,
    borderColor: color.lineStrong,
  },
  reticleHelper: {
    fontSize: 13,
    color: color.textStrong,
    backgroundColor: scrim.modal,
    paddingHorizontal: space[2],
    paddingVertical: 4,
    borderRadius: 6,
    overflow: "hidden",
  },
  overlayHost: {
    position: "absolute",
    left: space[4],
    right: space[4],
    bottom: space[6],
  },
  overlayCard: {
    backgroundColor: materials.sheet.solidFill,
    borderRadius: radiusTokens.lg,
    borderWidth: 1,
    borderColor: color.line,
    padding: space[6],
    alignItems: "center",
    gap: space[2],
  },
  overlayIconBadge: {
    width: 64,
    height: 64,
    borderRadius: 32,
    alignItems: "center",
    justifyContent: "center",
  },
  overlayMessage: {
    fontSize: 16,
    fontWeight: "700",
    color: color.text1,
    textAlign: "center",
  },
  overlayDetail: {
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
    fontSize: 13,
    color: color.text1,
    textAlign: "center",
  },
  doorLineWarn: {
    color: color.warningText,
    fontWeight: "600",
  },
  doorLineMuted: {
    color: color.text3,
  },
  answersLoading: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: scrim.modal,
  },
  findWrap: {
    alignItems: "center",
    paddingVertical: space[2],
    backgroundColor: scrim.modal,
  },
  findPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[1],
    minHeight: 44,
    paddingHorizontal: space[4],
    borderRadius: 999,
    borderWidth: 1,
    borderColor: color.lineStrong,
    backgroundColor: color.fill.pressed,
  },
  findPillText: {
    fontSize: 14,
    fontWeight: "600",
    color: color.textStrong,
  },
  logHost: {
    backgroundColor: scrim.modal,
    borderTopWidth: 1,
    borderTopColor: color.line,
  },
  logHeader: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: space[2] + 2,
    paddingHorizontal: space[4],
    gap: space[2],
  },
  logHeaderText: {
    flex: 1,
    fontSize: 13,
    fontWeight: "600",
    color: color.text2,
    letterSpacing: 0.4,
  },
  logScroll: {
    maxHeight: 220,
  },
  logScrollContent: {
    paddingHorizontal: space[4],
    paddingBottom: space[2],
    gap: space[1],
  },
  logEmpty: {
    paddingVertical: space[4],
    paddingHorizontal: space[4],
  },
  logEmptyText: {
    fontSize: 12,
    color: color.text3,
    textAlign: "center",
  },
  logRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[2],
    paddingVertical: space[1],
  },
  logRowIconBadge: {
    width: 24,
    height: 24,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  logRowCol: {
    flex: 1,
    minWidth: 0,
  },
  logRowName: {
    fontSize: 13,
    fontWeight: "600",
    color: color.text1,
  },
  logRowSubline: {
    fontSize: 11,
    color: color.text3,
  },
  logRowRight: {
    alignItems: "flex-end",
    gap: 2,
  },
  logRowTime: {
    fontSize: 11,
    color: color.text3,
  },
  logRowBadge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
    backgroundColor: color.fill.tile,
  },
  logRowBadgeText: {
    fontSize: 9,
    fontWeight: "700",
    color: color.text3,
    letterSpacing: 0.8,
  },
});
