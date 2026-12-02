import React, { useEffect, useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type {
  StayGuestCheckoutInput,
  StayQuote,
} from "@mingla/brand-rendering/stayGuest";
import type { StayRoomSearchUnit } from "@mingla/brand-rendering/stayRoomSearch";
import {
  createThemePalette,
  offeringSurfaceStyles,
} from "@mingla/offering-rendering";

import {
  radius,
  color,
  space,
  type,
} from "../../constants/designSystem";
import { useStaffStayDetail } from "../../hooks/useStaffStayDetail";
import { useStayFreeUnits } from "../../hooks/useStayFrontDesk";
import { holdPickedRoom } from "./stayPickedRoomHold";
import { stayHostChromeTheme } from "./stayHostChromeTheme";
import {
  StayReservationError,
  stayReservationService,
} from "../../services/stayReservationService";
import type {
  StayBookingSource,
  StayStaffReservationGroup,
} from "../../types/stayReservation";
import { randomId } from "../../utils/randomId";
import { copyAddressText } from "../../utils/copyAddressText";
import { ScrollView } from "../../wrappers/SmartScrollView";
import { Button } from "../ui/Button";
import { Sheet } from "../ui/Sheet";

type StaffSource = Exclude<StayBookingSource, "guest">;

const SOURCES: readonly { id: StaffSource; label: string }[] = [
  { id: "phone", label: "Phone" },
  { id: "walk_in", label: "Walk-in" },
  { id: "website", label: "Website" },
  { id: "instagram", label: "Instagram" },
  { id: "mingla", label: "Mingla" },
];

const LazyStayGuestBooking = React.lazy(() => import("./StayGuestBooking.lazy"));

function createErrorCopy(caught: unknown): string {
  const code = caught instanceof StayReservationError
    ? caught.code
    : caught instanceof Error
      ? caught.message
      : "";
  if (code.includes("stay_inventory_changed")) {
    return "Availability changed while you were working. Edit the selection and quote it again.";
  }
  if (code.includes("stay_quote_expired")) {
    return "This quote expired. Edit the selection and check availability again.";
  }
  if (code.includes("stay_bank_not_ready")) {
    return "Stay reservations are not ready for this brand yet.";
  }
  if (code.includes("forbidden")) {
    return "Your role does not allow creating Stay reservations.";
  }
  return "The reservation could not be created. Nothing was charged; try again.";
}

function deliveryStatusLabel(status?: string): string {
  return (status ?? "not requested").replaceAll("_", " ");
}

export interface StayStaffReservationCreateSheetProps {
  visible: boolean;
  venueId: string;
  onClose: () => void;
  onCreated: (group: StayStaffReservationGroup) => void;
}

export function StayStaffReservationCreateSheet({
  visible,
  venueId,
  onClose,
  onCreated,
}: StayStaffReservationCreateSheetProps): React.ReactElement {
  const detailQuery = useStaffStayDetail(visible ? venueId : null);
  const [source, setSource] = useState<StaffSource>("phone");
  const [checkout, setCheckout] = useState<StayGuestCheckoutInput | null>(null);
  const [quote, setQuote] = useState<StayQuote | null>(null);
  const [createKey, setCreateKey] = useState<string | null>(null);
  const [paymentMethod, setPaymentMethod] = useState<"link" | "property">("link");
  const [sendEmail, setSendEmail] = useState(true);
  const [sendSms, setSendSms] = useState(false);
  const [created, setCreated] = useState<StayStaffReservationGroup | null>(null);
  const [copied, setCopied] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // #4691 D1 — the room staff picked, the dates it was checked for, and what
  // happened when the reservation tried to hold it.
  const [pickedUnit, setPickedUnit] = useState<StayRoomSearchUnit | null>(null);
  const [stayRange, setStayRange] = useState<{ checkIn: string; checkOut: string } | null>(null);
  const [roomHold, setRoomHold] = useState<{ held: boolean; message: string } | null>(null);
  const freeUnits = useStayFreeUnits(visible ? venueId : null, stayRange, { enabled: visible });
  const searchUnits = useMemo<StayRoomSearchUnit[] | null>(
    () =>
      freeUnits.data === undefined
        ? null
        : freeUnits.data.map((u) => ({
            unitId: u.unitId,
            offeringId: u.offeringId,
            offeringName: u.offeringName,
            name: u.name,
            free: u.free,
            reason: u.reason,
            guestName: u.guestName,
          })),
    [freeUnits.data],
  );
  // New dates can make the held room busy: let it go rather than book it blind.
  useEffect(() => {
    if (pickedUnit === null || searchUnits === null) return;
    const now = searchUnits.find((u) => u.unitId === pickedUnit.unitId);
    if (now === undefined || !now.free) setPickedUnit(null);
  }, [pickedUnit, searchUnits]);
  // #4420 — Host chrome draws in the app's face (see stayHostChromeTheme).
  const theme = useMemo(() => stayHostChromeTheme(), []);
  const palette = useMemo(() => createThemePalette(theme), [theme]);
  const surface = useMemo(() => offeringSurfaceStyles(palette), [palette]);

  useEffect(() => {
    if (visible) return;
    setSource("phone");
    setCheckout(null);
    setQuote(null);
    setCreateKey(null);
    setPaymentMethod("link");
    setSendEmail(true);
    setSendSms(false);
    setCreated(null);
    setCopied(false);
    setSubmitting(false);
    setError(null);
    setPickedUnit(null);
    setStayRange(null);
    setRoomHold(null);
  }, [visible]);

  const detailState = detailQuery.isLoading
    ? "loading"
    : detailQuery.isError
      ? "error"
      : detailQuery.data === null
        ? "unavailable"
        : "ready";

  const prepareQuote = async (input: StayGuestCheckoutInput): Promise<void> => {
    setSubmitting(true);
    setError(null);
    try {
      const nextQuote = await stayReservationService.quote({
        venueId,
        idempotencyKey: `stay:staff:quote:${randomId()}`,
        lines: input.lines,
      });
      setCheckout(input);
      setQuote(nextQuote);
      setCreateKey(`stay:staff:create:${randomId()}`);
    } catch (caught) {
      setError(createErrorCopy(caught));
    } finally {
      setSubmitting(false);
    }
  };

  const confirm = async (): Promise<void> => {
    if (quote === null || checkout === null || createKey === null) return;
    setSubmitting(true);
    setError(null);
    if (paymentMethod === "link") {
      if (!sendEmail && !sendSms) {
        setError("Choose email, text, or both for the secure payment link.");
        setSubmitting(false);
        return;
      }
      if (sendEmail && !checkout.guest.email) {
        setError("Add the guest's email or turn off email delivery.");
        setSubmitting(false);
        return;
      }
      if (sendSms && !checkout.guest.phone) {
        setError("Add the guest's mobile number or turn off text delivery.");
        setSubmitting(false);
        return;
      }
    }
    try {
      const group = await stayReservationService.createStaffGroup({
        quoteId: quote.quoteId,
        idempotencyKey: createKey,
        guest: checkout.guest,
        source,
        paymentMethod,
        sendEmail,
        sendSms,
        expectedQuoteVersion: quote.version,
      });
      if (pickedUnit !== null) {
        setRoomHold(await holdPickedRoom({ venueId, group, unit: pickedUnit }));
      }
      setCreated(group);
    } catch (caught) {
      setError(createErrorCopy(caught));
    } finally {
      setSubmitting(false);
    }
  };

  if (created !== null) {
    const isLink = Boolean(
      created.paymentCollection === "mingla" && created.paymentLinkUrl,
    );
    return (
      <Sheet visible={visible} onClose={() => onCreated(created)} snapPoint="full">
        <View style={styles.successPage} testID="stay-staff-create-success">
          <Text style={styles.title}>Reservation added</Text>
          <Text style={styles.helper}>
            {isLink
              ? "Inventory is held for 24 hours while the guest pays through the secure link."
              : "The reservation is confirmed. Payment will be handled by the property."}
          </Text>
          {roomHold !== null ? (
            <Text
              style={roomHold.held ? styles.helper : styles.warning}
              testID="stay-staff-room-hold"
            >
              {roomHold.message}
            </Text>
          ) : null}
          {isLink ? (
            <View style={styles.sourceBlock}>
              <Text style={styles.fieldLabel}>Secure guest payment link</Text>
              <Text style={styles.linkText} numberOfLines={2}>
                {created.paymentLinkUrl}
              </Text>
              <Text style={styles.helper}>
                Email: {deliveryStatusLabel(
                  created.paymentLinkDelivery?.emailStatus ??
                    created.paymentLink?.emailStatus,
                )} · Text: {deliveryStatusLabel(
                  created.paymentLinkDelivery?.smsStatus ??
                    created.paymentLink?.smsStatus,
                )}
              </Text>
              <Button
                label={copied ? "Copied" : "Copy payment link"}
                onPress={() => {
                  if (!created.paymentLinkUrl) return;
                  void copyAddressText(created.paymentLinkUrl)
                    .then(() => setCopied(true))
                    .catch(() => setError("The link could not be copied. Select and copy it manually."));
                }}
                variant="secondary"
                size="md"
                fullWidth
                testID="stay-staff-copy-payment-link"
              />
            </View>
          ) : null}
          <Button
            label="Done"
            onPress={() => onCreated(created)}
            variant="primary"
            size="lg"
            fullWidth
          />
        </View>
      </Sheet>
    );
  }

  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      snapPoint="full"
      verticalAlign="top"
      dismissDisabled={submitting}
      testID="stay-staff-create-sheet"
    >
      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.header}>
          <View style={styles.flexOne}>
            <Text style={styles.title}>Add Stay reservation</Text>
            <Text style={styles.helper}>
              Reserve a Room or Place for a phone, walk-in or direct guest.
            </Text>
          </View>
          <Button
            label="Close"
            onPress={onClose}
            variant="ghost"
            size="sm"
            disabled={submitting}
          />
        </View>

        <View style={styles.sourceBlock}>
          <Text style={styles.fieldLabel}>Booking source</Text>
          <View style={styles.sourceRow}>
            {SOURCES.map((candidate) => {
              const selected = candidate.id === source;
              return (
                <Pressable
                  key={candidate.id}
                  accessibilityRole="radio"
                  accessibilityState={{ selected }}
                  accessibilityLabel={`Booking source ${candidate.label}`}
                  disabled={quote !== null || submitting}
                  onPress={() => setSource(candidate.id)}
                  style={[
                    styles.sourceChip,
                    selected && styles.sourceChipSelected,
                  ]}
                  testID={`stay-staff-source-${candidate.id}`}
                >
                  <Text
                    style={[
                      styles.sourceLabel,
                      selected && styles.sourceLabelSelected,
                    ]}
                  >
                    {candidate.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        <View style={styles.sourceBlock}>
          <Text style={styles.fieldLabel}>Payment</Text>
          <Pressable
            accessibilityRole="radio"
            accessibilityLabel="Send a secure payment link"
            accessibilityState={{ selected: paymentMethod === "link" }}
            onPress={() => setPaymentMethod("link")}
            disabled={quote !== null || submitting}
            style={[styles.paymentOption, paymentMethod === "link" && styles.paymentOptionSelected]}
            testID="stay-staff-payment-link"
          >
            <Text style={styles.paymentTitle}>Send a secure payment link</Text>
            <Text style={styles.helper}>Hold the Room or Place for 24 hours while the guest pays online.</Text>
          </Pressable>
          {paymentMethod === "link" ? (
            <View style={styles.channelRow}>
              <Pressable
                accessibilityRole="checkbox"
                accessibilityState={{ checked: sendEmail }}
                onPress={() => setSendEmail((value) => !value)}
                disabled={submitting}
                style={[styles.sourceChip, sendEmail && styles.sourceChipSelected]}
              >
                <Text style={[styles.sourceLabel, sendEmail && styles.sourceLabelSelected]}>Email</Text>
              </Pressable>
              <Pressable
                accessibilityRole="checkbox"
                accessibilityState={{ checked: sendSms }}
                onPress={() => setSendSms((value) => !value)}
                disabled={submitting}
                style={[styles.sourceChip, sendSms && styles.sourceChipSelected]}
              >
                <Text style={[styles.sourceLabel, sendSms && styles.sourceLabelSelected]}>Text message</Text>
              </Pressable>
            </View>
          ) : null}
          <Pressable
            accessibilityRole="radio"
            accessibilityLabel="Pay at property"
            accessibilityState={{ selected: paymentMethod === "property" }}
            onPress={() => setPaymentMethod("property")}
            disabled={quote !== null || submitting}
            style={[styles.paymentOption, paymentMethod === "property" && styles.paymentOptionSelected]}
            testID="stay-staff-payment-property"
          >
            <Text style={styles.paymentTitle}>Pay at property</Text>
            <Text style={styles.helper}>Confirm now. Mingla will not charge or refund the guest.</Text>
          </Pressable>
        </View>

        <React.Suspense
          fallback={(
            <View style={styles.sourceBlock} accessibilityRole="progressbar">
              <Text style={styles.helper}>Loading Room and Place options…</Text>
            </View>
          )}
        >
          <LazyStayGuestBooking
            detail={detailQuery.data ?? null}
            state={detailState}
            palette={palette}
            surface={surface}
            theme={theme}
            checkoutContext="staff"
            staffPaymentMethod={paymentMethod}
            submitting={submitting}
            errorMessage={error}
            quote={quote}
            onRetry={() => void detailQuery.refetch()}
            staffRoomSearch={{
              units: searchUnits,
              loading: freeUnits.isLoading,
              pickedUnitId: pickedUnit?.unitId ?? null,
              onPickUnit: setPickedUnit,
            }}
            onRangeChange={(range) =>
              setStayRange((current) =>
                current !== null && current.checkIn === range.checkIn && current.checkOut === range.checkOut
                  ? current
                  : range,
              )
            }
            onSubmit={prepareQuote}
            onConfirmQuote={confirm}
            onEditQuote={() => {
              setQuote(null);
              setCheckout(null);
              setCreateKey(null);
              setError(null);
            }}
          />
        </React.Suspense>
      </ScrollView>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  content: {
    padding: space[4],
    paddingBottom: space[9] * 2,
    gap: space[4],
  },
  header: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: space[4],
  },
  flexOne: { flex: 1, minWidth: 0 },
  title: { ...type.h1, color: color.text1 },
  helper: { ...type.small, color: color.text2 },
  fieldLabel: {
    ...type.small,
    color: color.text1,
    fontWeight: "700",
  },
  sourceBlock: {
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
    backgroundColor: color.fill.inset,
    padding: space[4],
    gap: space[2],
  },
  sourceRow: { flexDirection: "row", flexWrap: "wrap", gap: space[1] },
  sourceChip: {
    minHeight: 44,
    justifyContent: "center",
    borderRadius: radius.full,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
    paddingHorizontal: space[4],
  },
  sourceChipSelected: { borderColor: color.accent, backgroundColor: color.accent },
  sourceLabel: {
    ...type.small,
    color: color.text2,
    fontWeight: "600",
  },
  sourceLabelSelected: { color: color.ink, fontWeight: "700" },
  paymentOption: { borderWidth: StyleSheet.hairlineWidth, borderColor: color.line, borderRadius: radius.md, padding: space[4], gap: 3 },
  paymentOptionSelected: { borderColor: color.accent, backgroundColor: color.accentTint },
  paymentTitle: { ...type.body, color: color.text1, fontWeight: "700" },
  channelRow: { flexDirection: "row", flexWrap: "wrap", gap: space[1] },
  successPage: { flex: 1, padding: space[7], gap: space[6] },
  linkText: { ...type.small, color: color.accent },
  warning: { ...type.small, color: color.warningText },
});

export default StayStaffReservationCreateSheet;
