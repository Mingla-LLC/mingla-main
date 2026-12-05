/**
 * META-ORCH-1059 [experiences-business-parity] — memoized single stop card.
 *
 * PERFORMANCE FIX (operator bug #2 "screen freeze when typing in a stop / adding
 * a photo / GIF / Pexels"): previously every stop was rendered inline inside
 * ExperienceStopsStep via `stops.map(...)`. A keystroke called updateStop →
 * setStops (new array + new object) → re-rendered the WHOLE step, which re-ran
 * every stop card's <GlassCard> + <AddressInput> + <Input>s + <Image>s.
 * Device profiling on a physical Galaxy A72 (R58R54YV7JT) showed 70% janky
 * frames typing into a single field with only 2 stops; with 5 stops + photos it
 * compounds into the visible freeze.
 *
 * This component is wrapped in React.memo with stable, clientId-keyed callbacks
 * (see ExperienceStopsStep) so that editing ONE stop re-renders ONLY that card.
 * The other stop cards bail out of re-render (props referentially unchanged).
 */

import React from "react";
// #4334 — from its own file: the package index would pull the address field into this screen.
import { precisionFromPlaceDetails } from "@mingla/location-input/src/placesService";
import { Image, Pressable, StyleSheet, Text, TextInput, View } from "react-native";

import {
  radius,
  color,
  space,
  type,
} from "../../constants/designSystem";
import { GlassCard } from "../ui/GlassCard";
import { Icon } from "../ui/Icon";
import { Input } from "../ui/Input";
import { AddressInput } from "../location/AddressInput";
import {
  advanceLocationRequestGeneration,
  isFreeTextResolveStale,
  isLocationRequestGenerationCurrent,
  resolveFreeTextLocation,
} from "../../utils/resolveApproxLocation";
import type { PlaceDetails } from "../../services/placesService";
import type { LocationSelectionState } from "@mingla/location-input";
import {
  labelForIndex,
  stopHasValidatedLocation,
  MAX_STOP_DESCRIPTION,
  type ExperienceLocationMode,
  type ExperiencePricingMode,
  type ExperienceStopDraft,
  stopPriceEntryIsValid,
} from "./experienceWizardTypes";
import {
  DEFAULT_STOP_ADDRESS_VISIBILITY,
  type StopAddressVisibility,
} from "@mingla/offering-rendering/experienceStopAddress";
import { STOP_ADDRESS_CHOICES } from "@mingla/offering-rendering/experienceStopAddressChoices";

const STOP_THUMB = 64;

export interface ExperienceStopCardProps {
  stop: ExperienceStopDraft;
  index: number;
  total: number;
  locationMode: ExperienceLocationMode;
  pricingMode: ExperiencePricingMode;
  currencySymbol: string;
  showErrors: boolean;
  /** All handlers are CLIENTID-stable (created once per clientId in the parent). */
  onPatch: (clientId: string, patch: Partial<ExperienceStopDraft>) => void;
  onMoveUp: (clientId: string) => void;
  onMoveDown: (clientId: string) => void;
  onRemove: (clientId: string) => void;
  onRemovePhoto: (clientId: string, photoIdx: number) => void;
  onOpenPhotoSheet: (clientId: string) => void;
  /** Issue #3291 — rank-only proximity "longitude,latitude" for the address field. */
  addressSearchProximity?: string;
  /**
   * issue #3281 R3 — open-hours experiences author "how far in (minutes)"
   * instead of a clock start time.
   */
  useStartOffsets?: boolean;
}

const ExperienceStopCardImpl: React.FC<ExperienceStopCardProps> = ({
  stop,
  index: i,
  total: n,
  locationMode,
  pricingMode,
  currencySymbol,
  showErrors,
  onPatch,
  onMoveUp,
  onMoveDown,
  onRemove,
  onRemovePhoto,
  onOpenPhotoSheet,
  addressSearchProximity,
  useStartOffsets = false,
}) => {
  const cid = stop.clientId;
  const isFirst = i === 0;
  const isLast = i === n - 1;
  const showAddress = locationMode === "per_stop" || i === 0;
  const [selectionState, setSelectionState] =
    React.useState<LocationSelectionState>(
      stop.address.trim() && stop.lat !== null && stop.lng !== null
        ? "selected"
        : "editing",
    );
  // Issue #1363 P3-2 — latest-wins guard: the stop address currently committed,
  // so a superseded free-text geocode can't patch a stale coord for this stop.
  const committedAddrRef = React.useRef(stop.address);
  const requestGenerationRef = React.useRef(0);
  const savedContextRef = React.useRef({
    city: stop.city,
    countryCode: stop.countryCode,
  });
  const resolveCommittedText = React.useCallback(
    (rawLabel: string): void => {
      const generation = advanceLocationRequestGeneration(requestGenerationRef);
      committedAddrRef.current = rawLabel;
      setSelectionState("resolving");
      onPatch(cid, {
        address: rawLabel,
        placeId: null,
        city: null,
        region: null,
        countryCode: null,
        lat: null,
        lng: null,
        coordinatePrecision: null,
      });
      void (async () => {
        try {
          const resolution = await resolveFreeTextLocation(
            rawLabel,
            savedContextRef.current,
          );
          if (
            !isLocationRequestGenerationCurrent(requestGenerationRef, generation) ||
            isFreeTextResolveStale(rawLabel, committedAddrRef.current)
          ) return;
          if (resolution.status === "needs_context") {
            setSelectionState("needs_context");
            return;
          }
          const approx = resolution.location;
          onPatch(cid, {
            city: approx.city,
            region: approx.region,
            countryCode: approx.countryCode,
            lat: approx.lat,
            lng: approx.lng,
            coordinatePrecision: "approximate",
            // #4334 — the place the typed address resolved to; saved with the pin.
            placeId: approx.placeId,
          });
          savedContextRef.current = {
            city: approx.city,
            countryCode: approx.countryCode,
          };
          setSelectionState("selected");
        } catch {
          if (
            isLocationRequestGenerationCurrent(requestGenerationRef, generation) &&
            !isFreeTextResolveStale(rawLabel, committedAddrRef.current)
          ) {
            setSelectionState("error");
          }
        }
      })();
    },
    [cid, onPatch],
  );
  const nameError = showErrors && stop.placeName.trim().length === 0;
  const descError =
    showErrors && stop.description.trim().length === 0
      ? "Add a short description for this stop."
      : undefined;
  const addrError =
    showErrors && showAddress && !stopHasValidatedLocation(stop)
      ? "Pick this stop's address from the suggestions."
      : undefined;
  const priceError =
    showErrors &&
    pricingMode === "per_stop" &&
    !stopPriceEntryIsValid(stop.priceMajor)
      ? "Enter a valid price, or leave it empty for a free stop."
      : undefined;

  return (
    <GlassCard variant="elevated" padding={space[4]}>
      <View style={styles.stopCardInner}>
        {/* Header: badge + label + controls */}
        <View style={styles.header}>
          <View style={styles.badge}>
            <Text style={styles.badgeText}>{i + 1}</Text>
          </View>
          <View style={styles.labelCol}>
            <Text style={styles.stopLabel}>{labelForIndex(i, n)}</Text>
            <Text style={styles.stopHint}>{`Stop ${i + 1} of ${n}`}</Text>
          </View>
          <View style={styles.controls}>
            <IconBtn icon="chevU" onPress={() => onMoveUp(cid)} disabled={isFirst} label="Move stop up" />
            <IconBtn icon="chevD" onPress={() => onMoveDown(cid)} disabled={isLast} label="Move stop down" />
            <IconBtn
              icon="trash"
              onPress={() => onRemove(cid)}
              disabled={n <= 1}
              label="Remove stop"
              tint={color.danger}
            />
          </View>
        </View>

        {/* Stop name */}
        <Text style={styles.fieldLabel}>Stop name</Text>
        <Input
          variant="text"
          value={stop.placeName}
          onChangeText={(v) => onPatch(cid, { placeName: v })}
          placeholder="e.g. Rooftop welcome drinks"
          accessibilityLabel={`Stop ${i + 1} name`}
          clearable
        />
        {nameError ? <Text style={styles.inlineError}>Name this stop.</Text> : null}

        {/* Stop description (compulsory — CHANGE 3) */}
        <Text style={styles.fieldLabel}>Description</Text>
        <TextInput
          value={stop.description}
          onChangeText={(v) => onPatch(cid, { description: v.slice(0, MAX_STOP_DESCRIPTION) })}
          placeholder="What happens at this stop? Sets the scene for buyers."
          placeholderTextColor={color.text4}
          accessibilityLabel={`Stop ${i + 1} description`}
          multiline
          style={[styles.descArea, descError !== undefined && styles.descAreaError]}
        />
        {descError !== undefined ? (
          <Text style={styles.inlineError}>{descError}</Text>
        ) : (
          <Text style={styles.helper}>
            {`${stop.description.trim().length}/${MAX_STOP_DESCRIPTION} — shows on the deck card.`}
          </Text>
        )}

        {/* Address (single mode: only stop 1 shows the picker) */}
        {showAddress ? (
          <>
            <Text style={styles.fieldLabel}>
              {locationMode === "single" ? "Location (shared by all stops)" : "Address"}
            </Text>
            <AddressInput
              value={stop.address}
              accessibilityLabel={`Stop ${i + 1} address`}
              allowFreeText
              selectionState={selectionState}
              selectedLabel={stop.address}
              proximity={addressSearchProximity}
              onChangeText={(v) => {
                advanceLocationRequestGeneration(requestGenerationRef);
                savedContextRef.current = { city: null, countryCode: null };
                committedAddrRef.current = v;
                onPatch(cid, {
                  address: v,
                  placeId: null,
                  city: null,
                  region: null,
                  countryCode: null,
                  lat: null,
                  lng: null,
                  coordinatePrecision: null,
                });
              }}
              onFreeText={resolveCommittedText}
              onPick={(d: PlaceDetails, selectedLabel?: string) => {
                advanceLocationRequestGeneration(requestGenerationRef);
                const label = selectedLabel ?? d.formattedAddress;
                committedAddrRef.current = label;
                onPatch(cid, {
                  address: label,
                  placeId: d.placeId,
                  city: d.city,
                  region: d.region,
                  countryCode: d.countryCode,
                  lat: d.location.lat,
                  lng: d.location.lng,
                  // Issue #1629 — READ the precision from the pick's own feature type
                  // instead of asserting it. This branch is a REAL PICK, so hardcoding
                  // "approximate" made `exact` unreachable everywhere (0 rows in prod).
                  coordinatePrecision: precisionFromPlaceDetails(d),
                });
                savedContextRef.current = {
                  city: d.city,
                  countryCode: d.countryCode,
                };
                setSelectionState("selected");
              }}
              onChangeSelected={() => {
                advanceLocationRequestGeneration(requestGenerationRef);
                savedContextRef.current = { city: null, countryCode: null };
                committedAddrRef.current = stop.address;
                setSelectionState("editing");
                onPatch(cid, {
                  placeId: null,
                  city: null,
                  region: null,
                  countryCode: null,
                  lat: null,
                  lng: null,
                  coordinatePrecision: null,
                });
              }}
              onClear={() => {
                advanceLocationRequestGeneration(requestGenerationRef);
                savedContextRef.current = { city: null, countryCode: null };
                committedAddrRef.current = "";
                setSelectionState("editing");
                onPatch(cid, {
                  address: "",
                  placeId: null,
                  city: null,
                  region: null,
                  countryCode: null,
                  lat: null,
                  lng: null,
                  coordinatePrecision: null,
                });
              }}
              error={addrError}
            />
            {/* issue #3281 3d — who sees this address (rows, not a segmented
                bar: "Share after booking" would wrap at phone width). */}
            <StopAddressChoiceRows
              stopNumber={i + 1}
              value={stop.addressVisibility ?? DEFAULT_STOP_ADDRESS_VISIBILITY}
              onChange={(next) => onPatch(cid, { addressVisibility: next })}
            />
          </>
        ) : (
          <>
            <Text style={styles.inheritHint}>Shares the location set on Stop 1.</Text>
            <Text style={styles.inheritHint} testID={`stop-${i + 1}-address-choice-follows`}>
              Address choice follows Stop 1
            </Text>
          </>
        )}

        {/* Photos */}
        <Text style={styles.fieldLabel}>Photos</Text>
        <View style={styles.thumbStrip}>
          {stop.imageUrls.map((uri, p) => (
            <View key={`${cid}-${p}`} style={styles.thumbWrap}>
              <Pressable
                onPress={() => onRemovePhoto(cid, p)}
                accessibilityRole="button"
                accessibilityLabel="Remove photo"
                style={styles.thumbRemove}
                hitSlop={6}
              >
                <Icon name="close" size={12} color={color.textStrong} />
              </Pressable>
              <Image
                source={{ uri }}
                style={styles.thumb}
                accessibilityLabel={`Stop ${i + 1} photo ${p + 1}`}
              />
            </View>
          ))}
          {stop.imageUrls.length < 5 ? (
            <Pressable
              onPress={() => onOpenPhotoSheet(cid)}
              accessibilityRole="button"
              accessibilityLabel={`Add photo to stop ${i + 1}`}
              style={[styles.thumb, styles.addThumb]}
            >
              <Icon name="plus" size={20} color={color.accent} />
            </Pressable>
          ) : null}
        </View>
        <Text style={styles.helper}>First photo is the one buyers see first.</Text>

        {/* Optional start time — or offset minutes for open-hours (issue #3281 R3). */}
        {useStartOffsets ? (
          <>
            <Text style={styles.fieldLabel}>How far in (minutes)</Text>
            <Input
              variant="number"
              value={
                typeof stop.startOffsetMinutes === "number"
                  ? String(stop.startOffsetMinutes)
                  : ""
              }
              onChangeText={(v) => {
                const n = parseInt(v, 10);
                onPatch(cid, {
                  startOffsetMinutes:
                    Number.isFinite(n) && n >= 0 ? n : null,
                  startTime: null,
                });
              }}
              placeholder={isFirst ? "0" : "e.g. 45"}
              accessibilityLabel={`Stop ${i + 1} minutes from start`}
              leadingIcon="calendar"
            />
            <Text style={styles.helper}>
              Minutes after the guest&apos;s booked start. Guests see
              &quot;about N min in&quot;.
            </Text>
          </>
        ) : (
          <>
            <Text style={styles.fieldLabel}>Start time (optional)</Text>
            <Input
              variant="text"
              value={stop.startTime ?? ""}
              onChangeText={(v) =>
                onPatch(cid, {
                  startTime: v.trim().length > 0 ? v : null,
                })
              }
              placeholder="e.g. 19:00"
              accessibilityLabel={`Stop ${i + 1} start time`}
              leadingIcon="calendar"
            />
          </>
        )}

        {/* Per-stop price (per_stop pricing mode only) */}
        {pricingMode === "per_stop" ? (
          <>
            <Text style={styles.fieldLabel}>This stop&apos;s price</Text>
            <Input
              variant="number"
              value={stop.priceMajor}
              onChangeText={(v) => onPatch(cid, { priceMajor: v })}
              placeholder="0.00"
              accessibilityLabel={`Price for stop ${i + 1}`}
              leadingIcon="ticket"
            />
            {priceError ? (
              <Text style={styles.inlineError}>{priceError}</Text>
            ) : (
              <Text style={styles.helper}>{currencySymbol.trim().length > 0
                  ? `Leave empty for a free stop. Buyers see ${currencySymbol} prices.`
                  : "Leave empty for a free stop. Your currency is set when you choose a payout country."}</Text>
            )}
          </>
        ) : null}
      </View>
    </GlassCard>
  );
};

/**
 * Memoize so editing one stop does not re-render the others. With clientId-stable
 * handlers from the parent, the only props that change for an UNEDITED card are
 * `index`/`total`/`showErrors`/`*Mode` on structural changes — the default
 * shallow compare correctly re-renders those and skips pure keystroke churn on
 * sibling cards.
 */
export const ExperienceStopCard = React.memo(ExperienceStopCardImpl);
ExperienceStopCard.displayName = "ExperienceStopCard";

/**
 * issue #3281 3d — "Who sees the address": three full-width radio rows; the
 * chosen row shows its helper line (design §1–2, accepted design call).
 */
export const StopAddressChoiceRows: React.FC<{
  stopNumber: number;
  value: StopAddressVisibility;
  onChange: (next: StopAddressVisibility) => void;
}> = ({ stopNumber, value, onChange }) => (
  <View style={styles.choiceBlock}>
    <Text style={styles.fieldLabel} nativeID={`stop-${stopNumber}-address-choice-label`}>
      Who sees the address
    </Text>
    <View
      accessibilityRole="radiogroup"
      accessibilityLabel={`Stop ${stopNumber}: who sees the address`}
      style={styles.choiceList}
    >
      {STOP_ADDRESS_CHOICES.map((choice) => {
        const on = choice.value === value;
        return (
          <Pressable
            key={choice.value}
            onPress={() => {
              if (!on) onChange(choice.value);
            }}
            accessibilityRole="radio"
            accessibilityState={{ checked: on }}
            accessibilityLabel={choice.label}
            accessibilityHint={choice.helper}
            testID={`stop-${stopNumber}-address-choice-${choice.value}`}
            style={({ pressed }) => [
              styles.choiceRow,
              on && styles.choiceRowOn,
              pressed && styles.pressed,
            ]}
          >
            <View style={[styles.radio, on && styles.radioOn]}>
              {on ? <View style={styles.radioDot} /> : null}
            </View>
            <View style={styles.choiceText}>
              <Text style={styles.choiceLabel}>{choice.label}</Text>
              {on ? <Text style={styles.helper}>{choice.helper}</Text> : null}
            </View>
          </Pressable>
        );
      })}
    </View>
  </View>
);

interface IconBtnProps {
  icon: "chevU" | "chevD" | "trash";
  onPress: () => void;
  disabled?: boolean;
  label: string;
  tint?: string;
}

const IconBtn: React.FC<IconBtnProps> = ({ icon, onPress, disabled, label, tint }) => (
  <Pressable
    onPress={onPress}
    disabled={disabled}
    accessibilityRole="button"
    accessibilityLabel={label}
    accessibilityState={{ disabled: disabled === true }}
    hitSlop={8}
    style={({ pressed }) => [
      styles.iconBtn,
      pressed && !disabled && styles.pressed,
      disabled && styles.iconBtnDisabled,
    ]}
  >
    <Icon name={icon} size={18} color={tint ?? color.text2} />
  </Pressable>
);

const styles = StyleSheet.create({
  stopCardInner: { gap: space[2] },
  header: { flexDirection: "row", alignItems: "center", gap: space[2] },
  badge: {
    width: 44,
    height: 44,
    borderRadius: radius.full,
    backgroundColor: color.accent,
    alignItems: "center",
    justifyContent: "center",
  },
  badgeText: {
    fontSize: type.h1.fontSize,
    fontWeight: type.h1.fontWeight,
    color: color.textStrong,
  },
  labelCol: { flex: 1 },
  stopLabel: {
    fontSize: type.label.fontSize,
    fontWeight: type.label.fontWeight,
    letterSpacing: type.label.letterSpacing,
    color: color.accent,
  },
  stopHint: {
    fontSize: type.caption.fontSize,
    color: color.text3,
    marginTop: 2,
  },
  controls: { flexDirection: "row", gap: space[1] },
  iconBtn: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  iconBtnDisabled: { opacity: 0.32 },
  fieldLabel: {
    fontSize: type.caption.fontSize,
    fontWeight: "500",
    color: color.text2,
    marginTop: space[1],
  },
  inheritHint: {
    fontSize: type.caption.fontSize,
    color: color.text3,
    fontStyle: "italic",
  },
  descArea: {
    minHeight: 72,
    padding: space[4],
    borderRadius: radius.md,
    overflow: "hidden",
    backgroundColor: color.fill.inset,
    borderWidth: 1,
    borderColor: color.line,
    color: color.text1,
    fontSize: type.body.fontSize,
    lineHeight: type.body.lineHeight,
    textAlignVertical: "top",
  },
  descAreaError: { borderColor: color.danger },
  thumbStrip: { flexDirection: "row", flexWrap: "wrap", gap: space[2] },
  thumbWrap: { position: "relative" },
  thumb: {
    width: STOP_THUMB,
    height: STOP_THUMB,
    borderRadius: radius.md,
    overflow: "hidden",
    backgroundColor: color.fill.tile,
    alignItems: "center",
    justifyContent: "center",
  },
  addThumb: {
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: color.accentLine,
  },
  thumbRemove: {
    position: "absolute",
    top: -6,
    right: -6,
    zIndex: 2,
    width: 20,
    height: 20,
    borderRadius: radius.full,
    backgroundColor: color.danger,
    alignItems: "center",
    justifyContent: "center",
  },
  helper: {
    fontSize: type.caption.fontSize,
    lineHeight: type.caption.lineHeight,
    color: color.text3,
  },
  inlineError: {
    fontSize: type.caption.fontSize,
    lineHeight: type.caption.lineHeight,
    color: color.danger,
    marginTop: 2,
  },
  pressed: { opacity: 0.7 },
  choiceBlock: { gap: space[2], marginTop: space[1] },
  choiceList: { gap: space[2] },
  choiceRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: space[3],
    minHeight: 48,
    paddingHorizontal: space[3],
    paddingVertical: space[3],
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.line,
    backgroundColor: color.fill.inset,
  },
  choiceRowOn: {
    borderColor: color.accentLine,
    backgroundColor: color.fill.tabOn,
  },
  radio: {
    width: 20,
    height: 20,
    marginTop: 1,
    borderRadius: radius.full,
    borderWidth: 2,
    borderColor: color.text3,
    alignItems: "center",
    justifyContent: "center",
  },
  radioOn: { borderColor: color.accent },
  radioDot: {
    width: 10,
    height: 10,
    borderRadius: radius.full,
    backgroundColor: color.accent,
  },
  choiceText: { flex: 1, gap: 2 },
  choiceLabel: {
    fontSize: type.body.fontSize,
    fontWeight: "600",
    color: color.text1,
  },
});

export default ExperienceStopCard;
