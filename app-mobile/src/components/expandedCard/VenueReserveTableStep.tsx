/**
 * #3729 — Explorer's "Pick your table" step (VenueReserveSheet, after the
 * guest chose "Pick my table" and a time): the host's floor in the venue's
 * theme (the shared GuestFloorPicker: area tabs, map, legend, group bar,
 * list), the money lines for the chosen tables, and Continue, which stays
 * disabled until the chosen tables are free, cover the party and are all
 * needed. Loading, error and empty states each have a way forward.
 */
import React from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import type { ThemePalette } from "@mingla/offering-rendering/themePalette";
import { GuestFloorPicker } from "@mingla/brand-rendering/venueFloor/GuestFloorPicker";
import {
  groupSummary,
  chosenSingles,
  pickMoneyLines,
  tableChoice,
  type GuestTableOption,
} from "@mingla/brand-rendering/venueFloor/guestTables";

export interface VenueReserveTableStepProps {
  palette: ThemePalette;
  options: readonly GuestTableOption[] | undefined;
  isLoading: boolean;
  isError: boolean;
  onRetry: () => void;
  spacePlans: Readonly<Record<string, unknown>>;
  chosenIds: readonly string[];
  onChange: (ids: string[]) => void;
  party: number;
  money: (minor: number) => string;
  notice: string | null;
  initialSpaceId: string | null;
  onContinue: () => void;
  onChooseAnywhere: () => void;
  onBack: () => void;
}

export function VenueReserveTableStep({
  palette,
  options,
  isLoading,
  isError,
  onRetry,
  spacePlans,
  chosenIds,
  onChange,
  party,
  money,
  notice,
  initialSpaceId,
  onContinue,
  onChooseAnywhere,
  onBack,
}: VenueReserveTableStepProps): React.ReactElement {
  const list = options ?? [];
  const choice = tableChoice(chosenIds, list, party);
  const lines = pickMoneyLines(choice?.options ?? null, party, money);
  const summary = groupSummary(chosenSingles(chosenIds, list), party);
  const ready = choice !== null && choice.ready;
  const cta = ready
    ? `Continue with ${choice.names.join(" + ")}`
    : choice !== null && summary.needed > 0
      ? `${summary.needed} more ${summary.needed === 1 ? "seat" : "seats"} needed`
      : "Choose a table";
  return (
    <View style={styles.body} testID="venue-reserve-table-step">
      <Text style={styles.sectionLabel}>PICK YOUR TABLE</Text>
      {options === undefined && isLoading ? (
        <View style={styles.state}>
          <ActivityIndicator color="#f59e0b" />
          <Text style={styles.note}>Loading the floor…</Text>
        </View>
      ) : isError ? (
        <View style={styles.state}>
          <Text style={styles.note} accessibilityRole="alert">
            We couldn&apos;t load the tables.
          </Text>
          <Pressable onPress={onRetry} accessibilityRole="button" style={styles.secondary} testID="venue-reserve-table-retry">
            <Text style={styles.secondaryText}>Try again</Text>
          </Pressable>
        </View>
      ) : list.length === 0 ? (
        <View style={styles.state}>
          <Text style={styles.note}>Picking a table isn&apos;t open for this time. Choose Anywhere and the venue seats you.</Text>
          <Pressable onPress={onChooseAnywhere} accessibilityRole="button" style={styles.secondary} testID="venue-reserve-table-anywhere">
            <Text style={styles.secondaryText}>Choose Anywhere</Text>
          </Pressable>
        </View>
      ) : (
        <>
          <View style={[styles.floorCard, { backgroundColor: palette.page }]}>
            <GuestFloorPicker
              palette={palette}
              options={list}
              spacePlans={spacePlans}
              chosenIds={chosenIds}
              onChange={onChange}
              party={party}
              money={money}
              notice={notice}
              initialSpaceId={initialSpaceId}
              testID="venue-reserve-floor"
            />
          </View>
          {!list.some((o) => o.status === "free" || o.status === "combine") ? (
            <Text style={styles.note}>Every table that fits is taken at this time. Pick another time, or choose Anywhere.</Text>
          ) : null}
          {ready ? (
            <View style={styles.moneyCard} testID="venue-reserve-table-money">
              <Text style={styles.moneyTitle}>{choice.title}</Text>
              {lines.minSpend !== null ? <Text style={styles.moneyLine}>{lines.minSpend}</Text> : null}
              {lines.holdTotal !== null ? <Text style={styles.moneyLine}>{`${lines.holdTotal}.`}</Text> : null}
              {lines.hold !== null ? <Text style={styles.note}>{lines.hold}</Text> : null}
              {lines.hold === null && lines.minSpend === null ? (
                <Text style={styles.note}>Your usual booking terms apply. You&apos;ll see the price before you pay.</Text>
              ) : null}
            </View>
          ) : null}
        </>
      )}
      <Pressable
        onPress={ready ? onContinue : undefined}
        disabled={!ready}
        accessibilityRole="button"
        accessibilityState={{ disabled: !ready }}
        accessibilityLabel={cta}
        style={({ pressed }) => [styles.cta, !ready && styles.ctaDisabled, pressed && ready && styles.ctaPressed]}
        testID="venue-reserve-table-continue"
      >
        <Text style={styles.ctaText}>{cta}</Text>
      </Pressable>
      <Pressable onPress={onBack} accessibilityRole="button" accessibilityLabel="Back to times" style={styles.back}>
        <Text style={styles.backText}>Times</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  body: { gap: 12 },
  sectionLabel: { color: "rgba(255,255,255,0.55)", fontSize: 12, fontWeight: "700", letterSpacing: 1.1 },
  state: { gap: 10, alignItems: "flex-start", paddingVertical: 12 },
  note: { color: "rgba(255,255,255,0.7)", fontSize: 14, lineHeight: 20 },
  floorCard: { borderRadius: 14, padding: 10 },
  moneyCard: { gap: 4, padding: 14, borderRadius: 14, borderWidth: 1, borderColor: "rgba(255,255,255,0.12)", backgroundColor: "#15181f" },
  moneyTitle: { color: "rgba(255,255,255,0.96)", fontSize: 16, fontWeight: "700" },
  moneyLine: { color: "rgba(255,255,255,0.92)", fontSize: 14, lineHeight: 20 },
  secondary: { minHeight: 44, paddingHorizontal: 16, borderRadius: 12, borderWidth: 1, borderColor: "rgba(255,255,255,0.2)", justifyContent: "center" },
  secondaryText: { color: "rgba(255,255,255,0.92)", fontSize: 15, fontWeight: "600" },
  cta: { minHeight: 52, borderRadius: 14, backgroundColor: "#f59e0b", alignItems: "center", justifyContent: "center", paddingHorizontal: 16 },
  ctaDisabled: { opacity: 0.45 },
  ctaPressed: { opacity: 0.85 },
  ctaText: { color: "#1a1305", fontSize: 16, fontWeight: "700" },
  back: { minHeight: 44, justifyContent: "center", alignSelf: "flex-start" },
  backText: { color: "rgba(255,255,255,0.6)", fontSize: 14, fontWeight: "600" },
});
