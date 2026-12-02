/**
 * #4691 — Settings › Stay rules, for a hotel in the ordinary venue layout.
 *
 * The property-level Stay details the retired Stay workspace kept in its own
 * Settings: property type, summary, local time zone, check-in and check-out,
 * the default confirmation, amenities, accessibility, arrival instructions
 * and house rules. Venue type and features live in their own Settings tab, so
 * they are not repeated here.
 *
 * It renders inside the venue Settings scroll (no scroller of its own) and
 * saves with its own button. Loaded on intent from the Host venue owner.
 */

import React, { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";

import { color, radius, space, type } from "../../constants/designSystem";
import { useSaveStaySettings, useStayInventory } from "../../hooks/useStayInventory";
import type {
  StayBookingMode,
  StayPropertyKind,
  StaySettingsInput,
} from "../../types/stayInventory";
import { Button } from "../ui/Button";
import { GlassCard } from "../ui/GlassCard";
import { STAY_SPACING } from "./stayLayoutContracts";
import { isStaySettingsFormValid } from "./staySettingsReadiness";

const PROPERTY_KINDS: readonly {
  id: StayPropertyKind;
  label: string;
}[] = [
  { id: "hotel", label: "Hotel" },
  { id: "resort", label: "Resort" },
  { id: "guest_house", label: "Guest house" },
  { id: "lodge", label: "Lodge" },
  { id: "serviced_apartment", label: "Serviced apartment" },
  { id: "short_stay_apartment", label: "Short-stay apartment" },
  { id: "other", label: "Other" },
];

export const splitTags = (value: string): string[] =>
  [
    ...new Set(
      value
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  ].slice(0, 50);

export const joinTags = (value: string[] | undefined): string =>
  (value ?? []).join(", ");

export interface StayRulesSettingsProps {
  venueId: string;
  /** Only managers and up may save (the venue Settings rule). */
  canEdit?: boolean;
}

export function StayRulesSettings({
  venueId,
  canEdit = true,
}: StayRulesSettingsProps): React.ReactElement {
  const inventory = useStayInventory(venueId);
  const save = useSaveStaySettings(venueId);
  const settings = inventory.data?.settings ?? null;
  /**
   * #1532 §3 — seed once per server `version`, never per refetch: React Query
   * hands back a new object on every refetch, and seeding on identity replaced
   * what the host was typing with the server snapshot mid-sentence.
   */
  const seededVersionRef = useRef<number | null>(null);
  const [propertyKind, setPropertyKind] = useState<StayPropertyKind | null>(
    null,
  );
  const [summary, setSummary] = useState("");
  const [timezone, setTimezone] = useState("");
  const [checkIn, setCheckIn] = useState("15:00");
  const [checkOut, setCheckOut] = useState("11:00");
  const [mode, setMode] = useState<StayBookingMode>("request");
  const [amenities, setAmenities] = useState("");
  const [accessibility, setAccessibility] = useState("");
  const [arrival, setArrival] = useState("");
  const [houseRules, setHouseRules] = useState("");
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (settings === null) return;
    if (seededVersionRef.current === settings.version) return;
    seededVersionRef.current = settings.version;
    setPropertyKind(settings.property_kind);
    setSummary(settings.summary ?? "");
    setTimezone(settings.timezone);
    setCheckIn(settings.check_in_time.slice(0, 5));
    setCheckOut(settings.check_out_time.slice(0, 5));
    setMode(settings.default_booking_mode);
    setAmenities(joinTags(settings.amenities));
    setAccessibility(joinTags(settings.accessibility_features));
    setArrival(settings.arrival_instructions ?? "");
    setHouseRules(settings.house_rules ?? "");
  }, [settings]);

  const valid = isStaySettingsFormValid({
    summary,
    timezone,
    checkIn,
    checkOut,
  });

  const edit =
    <T,>(setter: (value: T) => void) =>
    (value: T): void => {
      setSaved(false);
      setter(value);
    };

  const submit = (): void => {
    if (!valid || !canEdit) return;
    setSaved(false);
    const input: StaySettingsInput = {
      propertyKind,
      summary: summary.trim(),
      timezone: timezone.trim(),
      checkInTime: checkIn,
      checkOutTime: checkOut,
      defaultBookingMode: mode,
      amenities: splitTags(amenities),
      accessibilityFeatures: splitTags(accessibility),
      arrivalInstructions: arrival.trim() || null,
      houseRules: houseRules.trim() || null,
      bookingState: settings?.booking_state === "active" ? "active" : "review",
    };
    save.mutate(
      { settings: input, expectedVersion: settings?.version ?? null },
      { onSuccess: () => setSaved(true) },
    );
  };

  if (inventory.isLoading) {
    return (
      <View style={styles.centerState} testID="stay-rules-loading">
        <ActivityIndicator color={color.accent} />
        <Text style={styles.helper}>Loading Stay rules…</Text>
      </View>
    );
  }

  if (inventory.isError) {
    return (
      <View style={styles.centerState} testID="stay-rules-error">
        <Text style={styles.rowTitle}>Stay rules could not load</Text>
        <Button
          label="Try again"
          onPress={() => void inventory.refetch()}
          variant="secondary"
          size="sm"
        />
      </View>
    );
  }

  return (
    <View style={styles.root} testID="stay-rules-settings">
      <Text style={styles.helper}>
        For the whole property. Each room type keeps its own photos, price and
        policy.
      </Text>
      <GlassCard variant="base" padding={space[4]} contentStyle={styles.formCard}>
        <View style={styles.field}>
          <Text style={styles.fieldLabel}>Property type (optional)</Text>
          <View style={styles.chipWrap}>
            {PROPERTY_KINDS.map((kind) => (
              <Pressable
                key={kind.id}
                accessibilityRole="radio"
                accessibilityLabel={kind.label}
                accessibilityState={{ checked: propertyKind === kind.id }}
                onPress={() => edit(setPropertyKind)(kind.id)}
                disabled={!canEdit}
                style={[
                  styles.choiceChip,
                  propertyKind === kind.id && styles.choiceChipActive,
                ]}
              >
                <Text
                  style={[
                    styles.choiceText,
                    propertyKind === kind.id && styles.choiceTextActive,
                  ]}
                >
                  {kind.label}
                </Text>
              </Pressable>
            ))}
          </View>
        </View>

        <Field
          label="Stay summary"
          helper="At least 20 characters. Guests read this first."
          value={summary}
          onChangeText={edit(setSummary)}
          placeholder="What makes this property worth staying at?"
          multiline
          editable={canEdit}
          testID="stay-settings-summary"
        />
        <Field
          label="Local time zone"
          helper="The zone your front desk works in — arrival times are read against it."
          value={timezone}
          onChangeText={edit(setTimezone)}
          placeholder="Africa/Lagos"
          editable={canEdit}
          testID="stay-settings-timezone"
        />
        <View style={styles.twoCol}>
          <View style={styles.flexOne}>
            <Field
              label="Check-in"
              value={checkIn}
              onChangeText={edit(setCheckIn)}
              placeholder="15:00"
              editable={canEdit}
              testID="stay-settings-checkin"
            />
          </View>
          <View style={styles.flexOne}>
            <Field
              label="Check-out"
              value={checkOut}
              onChangeText={edit(setCheckOut)}
              placeholder="11:00"
              editable={canEdit}
              testID="stay-settings-checkout"
            />
          </View>
        </View>

        <View style={styles.field}>
          <Text style={styles.fieldLabel}>Default confirmation</Text>
          <View style={styles.twoCol}>
            {(["instant", "request"] as const).map((value) => (
              <Pressable
                key={value}
                accessibilityRole="radio"
                accessibilityLabel={
                  value === "instant"
                    ? "Instant confirmation"
                    : "Request confirmation"
                }
                accessibilityState={{ checked: mode === value }}
                onPress={() => edit(setMode)(value)}
                disabled={!canEdit}
                style={[
                  styles.modeCard,
                  mode === value && styles.modeCardActive,
                ]}
              >
                <Text style={styles.rowTitle}>
                  {value === "instant" ? "Instant" : "Request"}
                </Text>
                <Text style={styles.rowDetail}>
                  {value === "instant"
                    ? "Confirm after payment"
                    : "Staff approves before payment"}
                </Text>
              </Pressable>
            ))}
          </View>
        </View>

        <Field
          label="Property amenities"
          helper="Separate each one with a comma."
          value={amenities}
          onChangeText={edit(setAmenities)}
          placeholder="Pool, Wi-Fi, breakfast, gym"
          editable={canEdit}
          testID="stay-settings-amenities"
        />
        <Field
          label="Accessibility"
          helper="Separate each one with a comma."
          value={accessibility}
          onChangeText={edit(setAccessibility)}
          placeholder="Step-free entrance, lift, accessible bathroom"
          editable={canEdit}
          testID="stay-settings-accessibility"
        />
        <Field
          label="Arrival instructions"
          value={arrival}
          onChangeText={edit(setArrival)}
          placeholder="Where guests check in and what they should bring"
          multiline
          editable={canEdit}
          testID="stay-settings-arrival"
        />
        <Field
          label="House rules"
          value={houseRules}
          onChangeText={edit(setHouseRules)}
          placeholder="Quiet hours, visitors, smoking and other rules"
          multiline
          editable={canEdit}
          testID="stay-settings-rules"
        />
      </GlassCard>

      {save.isError ? (
        <Text style={styles.error} accessibilityLiveRegion="polite">
          We couldn’t save these settings. Reload and try again.
        </Text>
      ) : null}
      {canEdit ? (
        <View style={styles.saveRow}>
          <Button
            label={saved ? "Saved" : "Save Stay rules"}
            onPress={submit}
            disabled={!valid}
            loading={save.isPending}
            size="md"
            testID="stay-settings-save"
          />
        </View>
      ) : null}
    </View>
  );
}

function Field({
  label,
  helper,
  value,
  onChangeText,
  placeholder,
  multiline = false,
  editable = true,
  testID,
}: {
  label: string;
  /** #1532 §4 — sits between the label and the input, never after it. */
  helper?: string;
  value: string;
  onChangeText: (value: string) => void;
  placeholder: string;
  multiline?: boolean;
  editable?: boolean;
  testID: string;
}): React.ReactElement {
  return (
    <View style={styles.field} testID={`${testID}-field`}>
      <View style={styles.fieldLabelBlock}>
        <Text style={styles.fieldLabel}>{label}</Text>
        {helper !== undefined ? (
          <Text style={styles.fieldHint}>{helper}</Text>
        ) : null}
      </View>
      <TextInput
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={color.text3}
        multiline={multiline}
        editable={editable}
        accessibilityLabel={label}
        accessibilityHint={helper}
        style={[styles.input, multiline && styles.inputMultiline]}
        testID={testID}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { gap: space[4] },
  centerState: {
    alignItems: "center",
    justifyContent: "center",
    gap: space[2],
    paddingVertical: space[6],
  },
  helper: { ...type.small, color: color.text2 },
  formCard: { gap: STAY_SPACING.fieldToFieldStacked },
  field: { gap: STAY_SPACING.helperToInput },
  fieldLabelBlock: { gap: STAY_SPACING.labelToHelper },
  fieldLabel: {
    ...type.small,
    color: color.text1,
    fontWeight: "600",
  },
  fieldHint: { ...type.caption, color: color.text3 },
  input: {
    minHeight: 46,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
    backgroundColor: color.fill.inset,
    paddingHorizontal: space[4],
    paddingVertical: space[2],
    ...type.body,
    color: color.text1,
  },
  inputMultiline: { minHeight: 96, textAlignVertical: "top" },
  chipWrap: { flexDirection: "row", flexWrap: "wrap", gap: space[2] },
  choiceChip: {
    borderRadius: radius.full,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
    paddingHorizontal: space[4],
    paddingVertical: space[2],
  },
  choiceChipActive: {
    backgroundColor: color.accent,
    borderColor: color.accent,
  },
  choiceText: { ...type.small, color: color.text2 },
  choiceTextActive: { color: color.ink, fontWeight: "700" },
  // ROW-ONLY (I-AXIS-SCOPED-FLEX). 16pt is the side-by-side field boundary.
  twoCol: {
    flexDirection: "row",
    alignItems: "flex-start",
    columnGap: STAY_SPACING.fieldToFieldInRow,
    rowGap: STAY_SPACING.fieldToFieldInRow,
    flexWrap: "wrap",
  },
  flexOne: { flex: 1 },
  modeCard: {
    flex: 1,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
    padding: space[4],
    gap: space[1],
  },
  modeCardActive: {
    borderColor: color.accent,
    backgroundColor: color.accentTint,
  },
  rowTitle: {
    ...type.body,
    color: color.text1,
    fontWeight: "600",
  },
  rowDetail: { ...type.caption, color: color.text2 },
  error: { ...type.small, color: color.danger },
  saveRow: { flexDirection: "row", justifyContent: "flex-end" },
});

export default StayRulesSettings;
