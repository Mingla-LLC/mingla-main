/**
 * PhoneInput — country-picker + local-digits phone field.
 *
 * Per ORCH-0847 Phase A — extracted from
 * `app-mobile/src/components/onboarding/PhoneInput.tsx`. Refactored to accept
 * `iconRenderer` and `labels` props (host app supplies icon set + i18n).
 *
 * Per ORCH-0847 Phase B — added optional `theme` prop so the mingla-business
 * public buyer form (dark canvas) can pass dark-mode colors while app-mobile
 * onboarding (light canvas) keeps the default LIGHT-mode tokens.
 *
 * Behavior preserved verbatim from the original:
 *   - error shake animation (5-step Animated sequence)
 *   - keyboard dismiss + InteractionManager defer before opening picker (Android)
 *   - iOS InputAccessoryView "Done" toolbar (phone-pad has no return key)
 *   - conditional picker mount (no phantom render overhead when hidden)
 *   - phone-pad keyboard with max 15 chars (E.164 max)
 */

import React, { useState, useRef, useCallback, useEffect, useMemo } from "react";
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  Animated,
  StyleSheet,
  Keyboard,
  Platform,
  InputAccessoryView,
  InteractionManager,
  AccessibilityInfo,
  type TextInputProps,
  type TextStyle,
  type ViewStyle,
} from "react-native";

import { CountryPickerModal, CountryPickerOverlay } from "./CountryPickerModal";
import { getCountryByCode } from "./countries";
import {
  countryFromInternationalEntry,
  cursorAfterEdit,
} from "./phoneEntryText";
import { parsePhoneEntry, reformatPhoneEdit } from "./phoneNumber";
import {
  pickerCloseFocusTarget,
  resolvePickerPresentation,
  type PhoneInputPickerPresentation,
} from "./pickerPresentation";
import type {
  IconRenderer,
  PhoneInputLabels,
  PhoneInputTheme,
} from "./types";
import {
  DEFAULT_PHONE_INPUT_THEME,
  fontWeights,
  radius,
  shadowSm,
  spacing,
  typography,
} from "./tokens";

const PHONE_ACCESSORY_ID = "phoneInputDone";

// The shared package resolves React from the repository root while each host
// resolves its own react-native declaration graph. Re-state the native class as
// a ref-capable component in this package's React graph, then forward the ref
// through one typed boundary. This keeps picker-close focus restoration without
// leaking either host's React types into the public PhoneInput props.
const NativeTextInput: React.ComponentType<
  TextInputProps & React.RefAttributes<TextInput>
> = TextInput;

const RefForwardingTextInput: React.ForwardRefExoticComponent<
  TextInputProps & React.RefAttributes<TextInput>
> = React.forwardRef(
  function RefForwardingTextInput(
    props: TextInputProps,
    ref: React.ForwardedRef<TextInput>,
  ): React.ReactElement {
    return <NativeTextInput {...props} ref={ref} />;
  },
);

export interface PhoneInputProps {
  value: string;
  /** ISO 3166-1 alpha-2 country code (e.g., 'US'). */
  countryCode: string | null;
  onChangePhone: (phone: string) => void;
  onChangeCountry: (code: string) => void;
  error: string | null;
  disabled: boolean;
  /** Host app supplies the icon set. Renders chevron-down on country button. */
  iconRenderer: IconRenderer;
  /** Localized strings. Host app supplies translated values. */
  labels: PhoneInputLabels;
  /** Optional theme overrides. Defaults match app-mobile onboarding (LIGHT). */
  theme?: PhoneInputTheme;
  /** iOS phone-pad has no native return key; hosts can opt out of the accessory toolbar. */
  showDoneAccessory?: boolean;
  /**
   * Which country-picker surface to render. Default `'modal'` — a nested RN
   * <Modal> (CountryPickerModal), used by the standalone buyer-checkout form.
   *
   * Pass `'overlay'` when this PhoneInput itself lives INSIDE another <Modal>
   * (e.g. the RSVP details modal): on react-native-web a <Modal> nested in a
   * <Modal> never opens, freezing the picker (ORCH-1299 dead-tap). `'overlay'`
   * renders CountryPickerOverlay (an in-place fixed-fill picker) on web instead.
   * Native keeps the modal either way (a nested <Modal> works on native RN).
   */
  pickerPresentation?: PhoneInputPickerPresentation;
  /**
   * #4473 — the host shows its own country picker (e.g. a step inside its
   * bottom sheet, limited to the countries it can text). When set, the
   * country button dismisses the keyboard and calls this instead of opening
   * the built-in full-screen picker. Omitted = unchanged.
   */
  onRequestCountryPicker?: () => void;
  testID?: string;
  countryButtonAccessibilityLabel?: string;
  phoneInputAccessibilityLabel?: string;
  required?: boolean;
  maxLength?: number;
  onFocus?: () => void;
  onBlur?: () => void;
  /**
   * #4420 — keep one line of space under the field whether or not an error is
   * showing, so the form below never jumps when the error appears or clears.
   * Off by default: existing hosts keep their layout.
   */
  reserveErrorSpace?: boolean;
  /**
   * Optional host-owned native text input. Bottom-sheet hosts pass their
   * keyboard-aware input here so focus, blur, and sheet restoration stay on
   * the same interaction rail. Ordinary hosts keep the native TextInput.
   */
  inputComponent?: React.ComponentType<
    TextInputProps & React.RefAttributes<TextInput>
  >;
  /**
   * Issue #3380 — the full entry experience. Formats the number the way the
   * selected country writes it as the person types (keeping their cursor),
   * follows a typed or pasted "+code" by switching the picker, and offers the
   * device's phone autofill. Off by default so existing hosts that compose the
   * raw value themselves are unchanged.
   */
  smartEntry?: boolean;
  /**
   * Issue #4420 — optional field geometry, so a host can match its own text
   * inputs (the Host app: 48 tall, a 1px rim that thickens on focus, no
   * focus shadow, the error flush with the field). Every key is optional and
   * an omitted object keeps the defaults (app-mobile is unchanged).
   */
  metrics?: PhoneInputMetrics;
  /**
   * Issue #4508 — a field for SOMEONE ELSE's number (an RSVP guest): never
   * offer the device's own number (no telephoneNumber / tel autofill, Android
   * autofill off). Off by default.
   */
  disableAutofill?: boolean;
  /**
   * Issue #4508 — the keyboard's done key (and the iOS "Done" toolbar) also
   * runs this after dismissing. Absent ⇒ done only dismisses.
   */
  onSubmitEditing?: () => void;
}

export interface PhoneInputMetrics {
  /** Field height. Default 56. */
  height?: number;
  /** Idle border width. Default 2. */
  borderWidth?: number;
  /** Focused border width. Default the idle width. */
  focusedBorderWidth?: number;
  borderRadius?: number;
  /** Left padding of the country button and both paddings of the text. */
  horizontalPadding?: number;
  /** Left indent of the error line. Default 4. */
  errorIndent?: number;
  /** Draw the soft focus shadow. Default true. */
  focusShadow?: boolean;
}

export const PhoneInput = ({
  value,
  countryCode,
  onChangePhone,
  onChangeCountry,
  error,
  disabled,
  iconRenderer,
  labels,
  theme,
  showDoneAccessory = true,
  pickerPresentation = "modal",
  onRequestCountryPicker,
  testID,
  countryButtonAccessibilityLabel,
  phoneInputAccessibilityLabel,
  required = false,
  maxLength,
  onFocus,
  onBlur,
  reserveErrorSpace = false,
  inputComponent,
  smartEntry = false,
  metrics,
  disableAutofill = false,
  onSubmitEditing,
}: PhoneInputProps): React.ReactElement => {
  const [focused, setFocused] = useState(false);
  const dismissAndSubmit = (): void => {
    Keyboard.dismiss();
    onSubmitEditing?.();
  };
  // Issue #4508 — a field with its own done action gets its own toolbar, so
  // "Done" on one field never runs another field's action.
  const accessoryId =
    onSubmitEditing !== undefined
      ? `${PHONE_ACCESSORY_ID}-${testID ?? "submit"}`
      : PHONE_ACCESSORY_ID;
  const [pickerVisible, setPickerVisible] = useState(false);
  const [reduceMotion, setReduceMotion] = useState(false);
  // ORCH-1299 — resolve the effective picker surface once. `'overlay'` only
  // takes effect on web (nested-<Modal> freeze); native always keeps the modal.
  const usePickerOverlay =
    resolvePickerPresentation(pickerPresentation, Platform.OS) === "overlay";
  const shakeAnim = useRef(new Animated.Value(0)).current;
  const prevError = useRef<string | null>(null);
  const countryTriggerRef = useRef<React.ElementRef<typeof TouchableOpacity>>(null);
  const phoneInputRef = useRef<TextInput>(null);
  const countryWasSelected = useRef(false);
  // Issue #3380 — a cursor position owed to the field after a mid-number edit
  // is reformatted. Edits at the end need none: the cursor stays at the end.
  const [pendingSelection, setPendingSelection] = useState<
    { start: number; end: number } | undefined
  >(undefined);

  const t: Required<Omit<PhoneInputTheme, "fieldBackground">> = useMemo(
    () => ({ ...DEFAULT_PHONE_INPUT_THEME, ...(theme ?? {}) }),
    [theme],
  );

  const country = getCountryByCode(countryCode ?? "");
  const PhoneTextInput = inputComponent ?? RefForwardingTextInput;

  useEffect(() => {
    void AccessibilityInfo.isReduceMotionEnabled().then(setReduceMotion);
    const subscription = AccessibilityInfo.addEventListener(
      "reduceMotionChanged",
      setReduceMotion,
    );
    return () => subscription.remove();
  }, []);

  // Trigger shake animation when error appears, unless the platform's reduced
  // motion setting asks us to present the border and alert copy immediately.
  // #4420 — only when an error APPEARS (none → some). A host that refines the
  // message as the person types (wrong country, too short, too long) used to
  // shake the field on every keystroke, which read as the form glitching.
  useEffect(() => {
    if (error && !prevError.current && !reduceMotion) {
      Animated.sequence([
        Animated.timing(shakeAnim, {
          toValue: -10,
          duration: 50,
          useNativeDriver: true,
        }),
        Animated.timing(shakeAnim, {
          toValue: 10,
          duration: 50,
          useNativeDriver: true,
        }),
        Animated.timing(shakeAnim, {
          toValue: -5,
          duration: 50,
          useNativeDriver: true,
        }),
        Animated.timing(shakeAnim, {
          toValue: 5,
          duration: 50,
          useNativeDriver: true,
        }),
        Animated.timing(shakeAnim, {
          toValue: 0,
          duration: 50,
          useNativeDriver: true,
        }),
      ]).start();
    } else if (reduceMotion) {
      shakeAnim.stopAnimation();
      shakeAnim.setValue(0);
    }
    prevError.current = error;
  }, [error, reduceMotion, shakeAnim]);

  const handleCountrySelect = useCallback(
    (code: string): void => {
      countryWasSelected.current = true;
      onChangeCountry(code);
    },
    [onChangeCountry],
  );

  const handlePickerClose = useCallback((): void => {
    setPickerVisible(false);
    const focusTarget = pickerCloseFocusTarget(countryWasSelected.current);
    const target = focusTarget === "phone"
      ? phoneInputRef.current
      : countryTriggerRef.current;
    countryWasSelected.current = false;
    setTimeout(() => target?.focus?.(), 0);
  }, []);

  // Release the owed cursor position once it has been committed, so the field
  // is never pinned and the person can tap anywhere afterwards.
  useEffect(() => {
    if (pendingSelection === undefined) return undefined;
    const timer = setTimeout(() => setPendingSelection(undefined), 50);
    return () => clearTimeout(timer);
  }, [pendingSelection]);

  const handleChangeText = useCallback(
    (next: string): void => {
      if (!smartEntry) {
        onChangePhone(next);
        return;
      }
      // #3396: validate BEFORE formatting discards characters. Keep rejected
      // text editable so the shared parser can explain it, never silently turn
      // a malformed paste into a different, accepted recipient.
      const entry = parsePhoneEntry(next, { countryIso: countryCode, mode: "any" });
      if (!entry.ok && entry.problem === "invalid") {
        setPendingSelection(undefined);
        onChangePhone(next);
        return;
      }
      const international = countryFromInternationalEntry(next, countryCode);
      if (international !== null) {
        const formatted = reformatPhoneEdit({
          countryIso: international.countryCode,
          previousText: "",
          nextText: international.national,
        });
        if (international.countryCode !== countryCode) {
          onChangeCountry(international.countryCode);
        }
        setPendingSelection(undefined);
        onChangePhone(formatted.text);
        return;
      }
      if (/^\s*(\+|00)/.test(next)) {
        // Still typing the country code — keep exactly what they typed.
        onChangePhone(next);
        return;
      }
      const formatted = reformatPhoneEdit({
        countryIso: countryCode,
        previousText: value,
        nextText: next,
        cursor: cursorAfterEdit(value, next),
      });
      setPendingSelection(
        formatted.cursor < formatted.text.length
          ? { start: formatted.cursor, end: formatted.cursor }
          : undefined,
      );
      onChangePhone(formatted.text);
    },
    [countryCode, onChangeCountry, onChangePhone, smartEntry, value],
  );

  const handleOpenPicker = useCallback((): void => {
    if (disabled) return;
    Keyboard.dismiss();
    if (onRequestCountryPicker) {
      onRequestCountryPicker();
      return;
    }
    // ORCH-1299 — the ACTUAL dead-tap fix (runtime-proven). On web, DO NOT defer
    // opening the picker behind InteractionManager.runAfterInteractions: the RSVP
    // public page holds a long-running Animated interaction handle (a looping
    // animation), so runAfterInteractions NEVER fires — its callback is queued
    // forever and setPickerVisible(true) never runs, so the picker (CountryPicker
    // Modal OR CountryPickerOverlay) never mounts. `Keyboard.dismiss()` is a no-op
    // on web, so there is nothing to wait for. Native keeps the defer (it exists
    // for Android keyboard-dismiss timing before the full-screen picker slides in).
    if (Platform.OS === "web") {
      setPickerVisible(true);
      return;
    }
    InteractionManager.runAfterInteractions(() => {
      setPickerVisible(true);
    });
  }, [disabled, onRequestCountryPicker]);

  // Render-time inline styles that respect the resolved theme.
  const fieldHeight = metrics?.height;
  const containerStyle: ViewStyle = {
    ...styles.container,
    ...(fieldHeight !== undefined ? { minHeight: fieldHeight, height: fieldHeight } : null),
    ...(metrics?.borderRadius !== undefined ? { borderRadius: metrics.borderRadius } : null),
    ...(metrics?.borderWidth !== undefined || metrics?.focusedBorderWidth !== undefined
      ? {
          borderWidth: focused
            ? metrics.focusedBorderWidth ?? metrics.borderWidth ?? styles.container.borderWidth
            : metrics.borderWidth ?? styles.container.borderWidth,
        }
      : null),
    backgroundColor: theme?.fieldBackground ?? t.backgroundPrimary,
    borderColor: error
      ? t.borderError
      : focused
        ? t.borderFocused
        : t.borderDefault,
  };
  const dialCodeStyle: TextStyle = {
    ...styles.dialCode,
    color: t.textPrimary,
  };
  const dividerStyle: ViewStyle = {
    ...styles.divider,
    backgroundColor: t.divider,
  };
  const textInputStyle: TextStyle = {
    ...styles.textInput,
    ...(fieldHeight !== undefined ? { minHeight: fieldHeight - 2, height: "100%" } : null),
    ...(metrics?.horizontalPadding !== undefined ? { paddingHorizontal: metrics.horizontalPadding } : null),
    color: t.textPrimary,
  };
  const countrySectionStyle: ViewStyle = {
    ...styles.countrySection,
    ...(fieldHeight !== undefined ? { minHeight: fieldHeight - 2, height: "100%" } : null),
    ...(metrics?.horizontalPadding !== undefined ? { paddingLeft: metrics.horizontalPadding } : null),
  };
  const errorTextStyle: TextStyle = {
    ...styles.errorText,
    ...(metrics?.errorIndent !== undefined ? { paddingLeft: metrics.errorIndent } : null),
    color: t.errorText,
  };
  const accessoryBarStyle: ViewStyle = {
    ...styles.accessoryBar,
    backgroundColor: t.accessoryBackground,
    borderTopColor: t.accessoryBorder,
  };
  const doneButtonTextStyle: TextStyle = {
    ...styles.doneButtonText,
    color: t.accent,
  };

  return (
    <View>
      <Animated.View
        style={[
          containerStyle,
          focused && !error && metrics?.focusShadow !== false ? shadowSm : null,
          { transform: [{ translateX: shakeAnim }] },
        ]}
      >
        <TouchableOpacity
          ref={countryTriggerRef}
          style={countrySectionStyle}
          onPress={handleOpenPicker}
          activeOpacity={0.6}
          disabled={disabled}
          accessibilityRole="button"
          accessibilityLabel={countryButtonAccessibilityLabel ?? (
            country === undefined
              ? "Select country"
              : labels.countryButtonAccessibilityLabel(country.name)
          )}
          accessibilityState={{ disabled }}
          testID={testID ? `${testID}-country` : undefined}
        >
          {country === undefined ? (
            <Text style={dialCodeStyle}>Select country</Text>
          ) : (
            <>
              <Text style={styles.flag}>{country.flag}</Text>
              <Text style={dialCodeStyle}>{country.dialCode}</Text>
            </>
          )}
          {iconRenderer("chevronDown", { size: 16, color: t.textTertiary })}
        </TouchableOpacity>

        <View style={dividerStyle} />

        <PhoneTextInput
          ref={phoneInputRef}
          style={textInputStyle}
          value={value}
          onChangeText={handleChangeText}
          keyboardType="phone-pad"
          // #4508 — iOS gives a phone-pad field asking for "done" with no
          // inputAccessoryViewID its own native Done toolbar (Fabric
          // setDefaultInputAccessoryView); a host that owns the Done bar
          // turned ours off, so ask for "default" there. Android keeps "done".
          returnKeyType={Platform.OS === "ios" && !showDoneAccessory ? "default" : "done"}
          maxLength={maxLength ?? (smartEntry ? 32 : 15)}
          {...(smartEntry
            ? {
                textContentType: "telephoneNumber" as const,
                autoComplete: "tel" as const,
                selection: pendingSelection,
              }
            : {})}
          {...(disableAutofill
            ? {
                textContentType: "none" as const,
                autoComplete: "off" as const,
                importantForAutofill: "no" as const,
              }
            : {})}
          placeholder={labels.phonePlaceholder}
          placeholderTextColor={t.textTertiary}
          editable={!disabled}
          onFocus={() => {
            setFocused(true);
            onFocus?.();
          }}
          onBlur={() => {
            setFocused(false);
            onBlur?.();
          }}
          onSubmitEditing={dismissAndSubmit}
          blurOnSubmit
          inputAccessoryViewID={
            Platform.OS === "ios" && showDoneAccessory ? accessoryId : undefined
          }
          accessibilityLabel={`${phoneInputAccessibilityLabel ?? labels.phoneInputAccessibilityLabel}${required ? ", required" : ""}`}
          accessibilityState={{ disabled }}
          testID={testID ? `${testID}-input` : undefined}
        />
      </Animated.View>

      {error ? (
        <Text
          style={reserveErrorSpace ? [errorTextStyle, styles.errorSlotText] : errorTextStyle}
          accessibilityRole="alert"
          aria-live="polite"
          testID={testID ? `${testID}-error` : undefined}
        >
          {error}
        </Text>
      ) : reserveErrorSpace ? (
        <View style={styles.errorSlot} testID={testID ? `${testID}-error-slot` : undefined} />
      ) : null}

      {pickerVisible ? (
        usePickerOverlay ? (
          // ORCH-1299 — in-place overlay (NOT a nested <Modal>) for the RSVP
          // details-modal context, where a nested <Modal> freezes on web.
          <CountryPickerOverlay
            selectedCode={countryCode}
            onSelect={handleCountrySelect}
            onClose={handlePickerClose}
            iconRenderer={iconRenderer}
            labels={labels}
            theme={theme}
          />
        ) : (
          <CountryPickerModal
            visible={pickerVisible}
            selectedCode={countryCode}
            onSelect={handleCountrySelect}
            onClose={handlePickerClose}
            iconRenderer={iconRenderer}
            labels={labels}
            theme={theme}
          />
        )
      ) : null}

      {Platform.OS === "ios" && showDoneAccessory ? (
        <InputAccessoryView nativeID={accessoryId}>
          <View style={accessoryBarStyle}>
            <TouchableOpacity
              onPress={dismissAndSubmit}
              style={styles.doneButton}
              accessibilityRole="button"
              accessibilityLabel={labels.doneButton}
            >
              <Text style={doneButtonTextStyle}>{labels.doneButton}</Text>
            </TouchableOpacity>
          </View>
        </InputAccessoryView>
      ) : null}
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 56,
    borderRadius: radius.md,
    borderWidth: 2,
  },
  countrySection: {
    flexDirection: "row",
    alignItems: "center",
    paddingLeft: spacing.md,
    paddingRight: spacing.sm,
    minHeight: 56,
  },
  flag: {
    fontSize: 18,
    marginRight: spacing.xs,
  },
  dialCode: {
    ...typography.sm,
    fontWeight: fontWeights.medium,
    marginRight: spacing.xs,
  },
  divider: {
    width: 1,
    alignSelf: "center",
    height: 28,
  },
  textInput: {
    flex: 1,
    // #4508: a web <input> never shrinks below its natural width without this,
    // so on a narrow phone it grew past its card and focus slid the card left.
    // Web only: native already shrinks, and Explorer's field stays as it was.
    ...(Platform.OS === "web" ? { minWidth: 0 } : null),
    minHeight: 56,
    paddingHorizontal: spacing.md,
    ...typography.md,
  },
  errorText: {
    ...typography.sm,
    marginTop: spacing.xs,
    paddingLeft: spacing.xs,
  },
  // One error line: typography.sm's lineHeight, plus its marginTop when empty.
  errorSlot: {
    minHeight: 20 + spacing.xs,
  },
  errorSlotText: {
    minHeight: 20,
  },
  accessoryBar: {
    flexDirection: "row",
    justifyContent: "flex-end",
    alignItems: "center",
    paddingHorizontal: spacing.md,
    height: 44,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  doneButton: {
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
  },
  doneButtonText: {
    fontSize: 17,
    fontWeight: fontWeights.semibold,
  },
});
