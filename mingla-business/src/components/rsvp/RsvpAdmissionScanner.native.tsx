/**
 * /rsvp/[id]/scanner — Issue #1447 RSVP guest camera scanner.
 *
 * Operator-side route. Camera permission gate → CameraView with QR-only
 * barcode scanner → server-authoritative typed RSVP result overlay → session
 * activity log. Offline/network failure is fail-closed and never queued.
 *
 * Per Cycle 11 SPEC §4.10/J-S1+J-S2+J-S3+J-S4.
 */

import React, {
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  AccessibilityInfo,
  ActivityIndicator,
  Animated,
  AppState,
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  Platform,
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
import { useQuery } from "@tanstack/react-query";
import { WordRow } from "@mingla/offering-rendering/WordRow";

import {
  radius as radiusTokens,
  color,
  space,
  materials,
  scrim,
} from "../../constants/designSystem";
import { useManagedEventRoute } from "../../hooks/useManagedEventRoute";
import {
  ScanRsvpError,
  fetchRsvpCheckinSummary,
  scanRsvp,
  type RsvpDoorAnswers,
  type RsvpScanResponse,
  type RsvpScanResult,
} from "../../services/scanRsvpService";
import { postHogService } from "../../services/postHogService";
import {
  cleanText,
  scanAttendeeName,
  invitedByLine,
  scanDetailLine,
} from "../../utils/rsvpGuestDisplay";

import { DoorLoyalty } from "../scanner/loyalty/DoorLoyalty";
import type { DoorLoyaltyGuest } from "../scanner/loyalty/DoorLoyaltySlot";
import { Button } from "../ui/Button";
import { EmptyState } from "../ui/EmptyState";
import { Icon } from "../ui/Icon";
import { IconChrome } from "../ui/IconChrome";

const DoorAnswersSheet = React.lazy(() =>
  import("../checkout/intake/formRenderingPrimitives").then((module) => ({
    default: module.DoorAnswersSheet,
  })),
);

// ---- Helpers --------------------------------------------------------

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
  kind: RsvpScanResult;
  message: string;
  detail?: string;
  doorAnswers?: RsvpDoorAnswers | null;
  /** #3281 S6 — "Add-ons: …" the admitted guest is owed. */
  addOnsLine?: string | null;
  scanId?: string | null;
  guestName?: string;
}

interface ResultOverlaySpec {
  iconName: "check" | "flag" | "close";
  iconColor: string;
  badgeBg: string;
}
interface SessionEntry {
  id: string;
  result: RsvpScanResult;
  guestName: string;
  invitedByName: string | null;
  role: "primary" | "guest";
  scannedAt: string;
}

const overlaySpec = (kind: RsvpScanResult): ResultOverlaySpec => {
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
        iconColor: color.accent,
        badgeBg: color.accentTint,
      };
    case "wrong_event":
    case "not_found":
    case "not_eligible":
    case "revoked":
      return {
        iconName: "close",
        iconColor: color.danger,
        badgeBg: color.errorTint,
      };
    // ORCH-0793 — time-window discriminators. Warning tone (amber/flag)
    // Warning tone for recoverable door-window outcomes.
    case "not_yet_open":
    case "event_ended":
      return {
        iconName: "flag",
        iconColor: color.accent,
        badgeBg: color.accentTint,
      };
    default: {
      const _exhaust: never = kind;
      return _exhaust;
    }
  }
};

/** #5022 — a pass is the person who RSVP'd, or someone they brought. */
export const rsvpLoyaltyRef = (
  result: Pick<RsvpScanResponse, "entityId" | "entityType">,
): string | null =>
  result.entityId ? `${result.entityType === "guest" ? "guest" : "rsvp"}:${result.entityId}` : null;

// ---- Screen ---------------------------------------------------------

export default function ScannerCameraRoute(): React.ReactElement {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const params = useLocalSearchParams<{ id: string | string[] }>();
  const eventId = Array.isArray(params.id) ? params.id[0] : params.id;

  const routeEvent = useManagedEventRoute(
    typeof eventId === "string" ? eventId : null,
  );
  const event = routeEvent.event;
  const summary = useQuery({
    queryKey: ["rsvpCheckinSummary", event?.id ?? eventId],
    queryFn: () => fetchRsvpCheckinSummary(event?.id ?? String(eventId)),
    enabled: event !== null,
    staleTime: 10_000,
  });
  useEffect(() => {
    if (event !== null) postHogService.capture("rsvp_scanner_opened", { event_id: event.id });
  }, [event]);
  useEffect(() => {
    if (routeEvent.replacementEventId !== null) {
      router.replace(`/rsvp/${routeEvent.replacementEventId}/scanner` as never);
    }
  }, [routeEvent.replacementEventId, router]);

  const [permission, requestPermission] = useCameraPermissions();

  const [overlay, setOverlay] = useState<ResultOverlayState | null>(null);
  const [answersTarget, setAnswersTarget] = useState<{
    scanId: string;
    guestName: string;
  } | null>(null);
  const [isProcessing, setIsProcessing] = useState<boolean>(false);
  // #5022 — whose loyalty card to show. Never read by the scanning path.
  const [loyaltyFor, setLoyaltyFor] = useState<DoorLoyaltyGuest | null>(null);
  const [isAppActive, setIsAppActive] = useState<boolean>(
    AppState.currentState === "active",
  );
  const isAppActiveRef = useRef<boolean>(AppState.currentState === "active");
  const scanGenerationRef = useRef<number>(0);
  const overlayVisibleRef = useRef<boolean>(false);
  const overlayTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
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
  const [sessionScans, setSessionScans] = useState<SessionEntry[]>([]);
  const sessionScanTotal = sessionScans.length;

  const handleBack = useCallback((): void => {
    if (router.canGoBack()) {
      router.back();
    } else if (typeof eventId === "string") {
      router.replace(`/rsvp/${eventId}` as never);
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

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (nextState) => {
      const active = nextState === "active";
      isAppActiveRef.current = active;
      setIsAppActive(active);
      if (!active) {
        scanGenerationRef.current += 1;
        setIsProcessing(false);
        dismissOverlay();
      } else {
        void summary.refetch();
      }
    });
    return () => subscription.remove();
  }, [dismissOverlay, summary.refetch]);

  const showResult = useCallback(
    (next: ResultOverlayState): void => {
      if (overlayTimerRef.current !== null) {
        clearTimeout(overlayTimerRef.current);
        overlayTimerRef.current = null;
      }
      overlayVisibleRef.current = true;
      setOverlay(next);
      AccessibilityInfo.announceForAccessibility(
        [next.message, next.detail, next.addOnsLine, ...(next.doorAnswers?.lines ?? [])].filter(Boolean).join(". "),
      );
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

  const handleBarcodeScanned = useCallback(
    (scan: BarcodeScanningResult): void => {
      if (overlayVisibleRef.current) return; // guard against double-fire
      if (event === null) return;
      overlayVisibleRef.current = true;
      setLoyaltyFor(null); // The last guest's card never waits beside the next one.
      setIsProcessing(true);
      AccessibilityInfo.announceForAccessibility("Checking pass");
      const scanGeneration = ++scanGenerationRef.current;
      void (async () => {
        const startedAt = Date.now();
        postHogService.capture("rsvp_scan_attempted", {
          event_id: event.id,
          platform: Platform.OS,
        });
        try {
          const result = await scanRsvp(event.id, scan.data);
          if (
            scanGeneration !== scanGenerationRef.current ||
            !isAppActiveRef.current
          ) return;
          const kind = result.result;
          postHogService.capture("rsvp_scan_result", {
            event_id: event.id, outcome: kind, platform: Platform.OS,
            latency_ms: Date.now() - startedAt,
          });
          setSessionScans((current) => [{
            id: result.scanId ?? `${Date.now()}`,
            result: kind,
            guestName: scanAttendeeName(result),
            invitedByName: cleanText(result.invitedByName),
            role: result.entityType ?? "primary",
            scannedAt: new Date().toISOString(),
          }, ...current].slice(0, 10));
          // #5022 — the guest card follows the result by itself, and never holds it up.
          const loyaltyRef = rsvpLoyaltyRef(result);
          if ((kind === "success" || kind === "duplicate") && loyaltyRef !== null) {
            setLoyaltyFor({ ref: loyaltyRef });
          }
          if (kind === "success") {
            void summary.refetch();
            showResult({
              kind,
              message: `${scanAttendeeName(result)} checked in`,
              detail: scanDetailLine(result.entityType, result.invitedByName),
              doorAnswers: result.doorAnswers,
              addOnsLine: result.addOnsLine,
              scanId: result.scanId,
              guestName: scanAttendeeName(result),
            });
            void Haptics.notificationAsync(
              Haptics.NotificationFeedbackType.Success,
            );
            return;
          }
          // ORCH-0793 — explicit branches so the time-window cases can
          // pull nextStartAt / lastEndAt off the server response.
          let message: string;
          let detail: string | undefined = typeof result.attendeeDisplayName === "string"
            ? scanAttendeeName(result)
            : undefined;
          const invitedBy = invitedByLine(result.invitedByName);
          if (invitedBy !== null && kind === "duplicate") {
            detail = `${scanAttendeeName(result)} · ${invitedBy}`;
          }
          if (kind === "duplicate") {
            message = "Already checked in";
          } else if (kind === "wrong_event") {
            message = "Different RSVP event";
          } else if (kind === "not_eligible") {
            message = "RSVP not approved";
          } else if (kind === "revoked") {
            message = "RSVP no longer valid";
          } else if (kind === "not_yet_open") {
            message = "Doors aren't open yet";
            detail = result.nextStartAt
              ? `Opens ${formatDoorTime(result.nextStartAt)}`
              : "Try again closer to start time";
          } else if (kind === "event_ended") {
            message = result.lastEndAt
              ? `Event ended ${formatRelativeTime(result.lastEndAt)}`
              : "Event has ended";
            detail = "RSVP passes can't be used after the event";
          } else {
            message = "RSVP invite not found";
          }
          showResult({
            kind,
            message,
            detail,
            doorAnswers: result.doorAnswers,
            addOnsLine: result.addOnsLine,
            scanId: result.scanId,
            guestName: scanAttendeeName(result),
          });
          // Warning tone for recoverable states (duplicate + the two new
          // time-window states); Error tone for the not-recoverable ones.
          void Haptics.notificationAsync(
            kind === "duplicate" ||
              kind === "not_yet_open" ||
              kind === "event_ended"
              ? Haptics.NotificationFeedbackType.Warning
              : Haptics.NotificationFeedbackType.Error,
          );
        } catch (error) {
          if (
            scanGeneration !== scanGenerationRef.current ||
            !isAppActiveRef.current
          ) return;
          postHogService.capture("rsvp_scan_result", {
            event_id: event.id,
            outcome: error instanceof ScanRsvpError ? error.code : "network_error",
            platform: Platform.OS,
            latency_ms: Date.now() - startedAt,
          });
          // ORCH-0795: surface the real edge-function failure reason.
          // The typed edge error distinguishes authorization from a generic failure.
          let message = "Can't verify this pass";
          let detail: string | undefined =
            "You're offline. Reconnect and scan again.";
          if (error instanceof ScanRsvpError) {
            if (error.code === "scanner_not_authorized") {
              message = "You're not authorized to scan this RSVP";
              detail = "Ask the organiser to add you as a scanner.";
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
        } finally {
          if (scanGeneration === scanGenerationRef.current) {
            setIsProcessing(false);
          }
        }
      })();
    },
    [event, showResult, summary],
  );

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
          <Text style={styles.chromeTitle}>Scan RSVP guests</Text>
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
          <Text style={styles.chromeTitle}>Scan RSVP guests</Text>
          <View style={styles.chromeRightSlot} />
        </View>
        <View style={styles.emptyHost}>
          <EmptyState
            illustration="users"
            title="RSVP event not found"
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
          <Text style={styles.chromeTitle}>Scan RSVP guests</Text>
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
          <Text style={styles.chromeTitle}>Scan RSVP guests</Text>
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
              ? "Camera access needed to scan RSVP invites at the door."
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
  return (
    <View style={[styles.host, { paddingTop: insets.top }]}>
      <View style={styles.chromeRow}>
        <IconChrome
          icon="close"
          size={36}
          onPress={handleBack}
          accessibilityLabel="Back"
        />
        <View style={styles.chromeTitleBlock}>
          <Text style={[styles.chromeTitle, styles.chromeTitleNested]}>Scan RSVP guests</Text>
          <Text style={styles.chromeCounter} numberOfLines={1}>
            {event.name} · Checked in {summary.data?.checkedIn ?? "—"} / {summary.data?.going ?? "—"}
          </Text>
        </View>
        <View style={styles.chromeRightSlot} />
      </View>

      {/* Camera viewport */}
      <View style={styles.cameraWrap}>
        <CameraView
          style={StyleSheet.absoluteFill}
          active={isAppActive && answersTarget === null}
          barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
          onBarcodeScanned={isAppActive && answersTarget === null && !isProcessing
            ? handleBarcodeScanned
            : undefined}
          accessibilityLabel="QR scanner camera viewport"
        />
        {/* Reticle overlay */}
        <View style={styles.reticleWrap} pointerEvents="none">
          <View style={styles.reticle} />
          <Text style={styles.reticleHelper}>
            Point camera at RSVP invite QR code
          </Text>
        </View>

        {isProcessing ? (
          <View
            style={styles.processingHost}
            pointerEvents="none"
            accessibilityLiveRegion="assertive"
          >
            <ActivityIndicator color={color.text1} />
            <Text style={styles.processingText}>Checking pass…</Text>
          </View>
        ) : null}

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
            <View style={styles.overlayCard}>
            <Pressable
              onPress={dismissOverlay}
              style={styles.overlayDismiss}
              accessibilityRole="button"
              accessibilityLabel="Dismiss scan result"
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
            </Pressable>
            {overlay.addOnsLine ? (
              <Text style={styles.overlayDetail} numberOfLines={3} testID="rsvp-scan-add-ons">
                {overlay.addOnsLine}
              </Text>
            ) : null}
            {overlay.doorAnswers ? (
              <View style={styles.overlayAnswers}>
                {overlay.doorAnswers?.header ? (
                  <Text style={styles.overlayAnswersHeader}>{overlay.doorAnswers.header}</Text>
                ) : null}
                {overlay.doorAnswers?.lines.map((line, index) => (
                  <Text key={`${index}-${line}`} style={styles.overlayAnswerLine} numberOfLines={2}>
                    {line}
                  </Text>
                ))}
                {overlay.doorAnswers?.fullAnswers && overlay.scanId && overlay.guestName ? (
                  <Button
                    label="See all answers"
                    variant="secondary"
                    size="sm"
                    onPress={() => {
                      setAnswersTarget({ scanId: overlay.scanId!, guestName: overlay.guestName! });
                      dismissOverlay();
                    }}
                    testID="rsvp-door-see-all-answers"
                  />
                ) : null}
              </View>
            ) : null}
            </View>
          </Animated.View>
        ) : null}
      </View>

      {/* #5022 — under the camera, so the next scan is always possible */}
      <DoorLoyalty part="DoorLoyaltySlot" eventId={event.id} checkIn={loyaltyFor} onClose={() => setLoyaltyFor(null)} />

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
                No scans yet. Point the camera at an RSVP invite QR code.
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
      {answersTarget !== null ? (
        <React.Suspense fallback={null}>
          <DoorAnswersSheet
            visible
            onClose={() => setAnswersTarget(null)}
            eventId={event.id}
            scanId={answersTarget.scanId}
            guestName={answersTarget.guestName}
            functionName="scan-rsvp"
          />
        </React.Suspense>
      ) : null}
    </View>
  );
}

// ---- SessionLogRow -------------------------------------------------

interface SessionLogRowProps {
  scan: SessionEntry;
}

const SESSION_RESULT_LABEL: Record<RsvpScanResult, string> = {
  success: "IN",
  duplicate: "DUPE",
  wrong_event: "WRONG",
  not_found: "404",
  not_eligible: "WAIT",
  revoked: "VOID",
  // ORCH-0793 — time-window discriminators in the session log tail.
  not_yet_open: "EARLY",
  event_ended: "LATE",
};

const SESSION_RESULT_ICON: Record<RsvpScanResult, "check" | "flag" | "close"> = {
  success: "check",
  duplicate: "flag",
  wrong_event: "close",
  not_found: "close",
  not_eligible: "flag",
  revoked: "close",
  not_yet_open: "flag",
  event_ended: "flag",
};

const SessionLogRow: React.FC<SessionLogRowProps> = ({ scan }) => {
  const spec = overlaySpec(scan.result);
  const iconName = SESSION_RESULT_ICON[scan.result];
  return (
    <WordRow style={styles.logRow} before={<View
        style={[styles.logRowIconBadge, { backgroundColor: spec.badgeBg }]}
      >
        <Icon name={iconName} size={14} color={spec.iconColor} />
      </View>}>
      <View style={styles.logRowCol}>
        <Text style={styles.logRowName}>
          {scan.guestName}
        </Text>
        <Text style={styles.logRowSubline}>
          {scanDetailLine(scan.role, scan.invitedByName)}
        </Text>
      </View>
      <View style={styles.logRowRight}>
        <Text style={styles.logRowTime}>
          {formatRelativeTime(scan.scannedAt)}
        </Text>
        <View style={styles.logRowBadge}>
          <Text style={styles.logRowBadgeText}>
            {SESSION_RESULT_LABEL[scan.result]}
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
    color: color.text1,
    letterSpacing: -0.2,
    textAlign: "center",
  },
  chromeTitleNested: { flex: 0 },
  chromeTitleBlock: { flex: 1, alignItems: "center" },
  chromeCounter: { color: color.text2, fontSize: 11, marginTop: 2 },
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
    borderColor: color.accent,
  },
  reticleHelper: {
    fontSize: 13,
    color: color.text1,
    backgroundColor: scrim.modal,
    paddingHorizontal: space[2],
    paddingVertical: 4,
    borderRadius: 6,
    overflow: "hidden",
  },
  processingHost: {
    position: "absolute",
    alignSelf: "center",
    top: space[6],
    flexDirection: "row",
    alignItems: "center",
    gap: space[2],
    paddingHorizontal: space[4],
    paddingVertical: space[2],
    borderRadius: radiusTokens.full,
    backgroundColor: materials.pane.solidFill,
  },
  processingText: {
    color: color.text1,
    fontSize: 14,
    fontWeight: "600",
  },
  overlayHost: {
    position: "absolute",
    left: space[4],
    right: space[4],
    bottom: space[6],
  },
  overlayCard: {
    backgroundColor: materials.pane.solidFill,
    borderRadius: radiusTokens.lg,
    borderWidth: 1,
    borderColor: color.line,
    padding: space[6],
    alignItems: "center",
    gap: space[2],
  },
  overlayDismiss: {
    alignItems: "center",
    alignSelf: "stretch",
    gap: space[2],
  },
  overlayAnswers: {
    alignItems: "center",
    alignSelf: "stretch",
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
  overlayAnswersHeader: {
    fontSize: 12,
    fontWeight: "700",
    color: color.text2,
    textAlign: "center",
  },
  overlayAnswerLine: {
    fontSize: 13,
    color: color.text1,
    textAlign: "center",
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
