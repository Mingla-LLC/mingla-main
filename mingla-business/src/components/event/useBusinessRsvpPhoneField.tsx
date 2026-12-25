import React, { useCallback, useMemo } from "react";
import { Text, View } from "react-native";

import {
  type ResolvedTheme,
  type RsvpPhoneFieldRenderArgs,
  type RsvpPhoneFieldRenderer,
  type ThemePalette,
} from "@mingla/offering-rendering";
import {
  COUNTRIES,
  PhoneInput,
  getCountryByCode,
  type PhoneInputIconName,
  type PhoneInputTheme,
} from "@mingla/phone-input";
import { resolveUserPhoneE164 } from "@mingla/card-identity/phone.mjs";

import { Icon } from "../ui/Icon";

import { color } from "../../constants/designSystem";
const CURRENCY_DEFAULT_COUNTRY: Record<string, string> = {
  NGN: "NG",
  GBP: "GB",
  USD: "US",
  CAD: "CA",
  AUD: "AU",
  EUR: "IE",
  ZAR: "ZA",
  KES: "KE",
  GHS: "GH",
};

/**
 * The primary RSVP phone's starting country; new plus-one rows stay neutral.
 *
 * issue #3380 — the EVENT's country (read from its currency, the only brand
 * signal a public event row carries) now comes before the visitor's locale, so
 * a naira event opens on +234 even on a phone set to US English. The euro is
 * the one mapped currency spanning many countries, so it keeps the old order.
 */
export const resolvePrimaryRsvpPhoneCountry = (
  currency?: string | null,
): string => {
  const currencyCountry = currency
    ? CURRENCY_DEFAULT_COUNTRY[currency.toUpperCase()]
    : undefined;
  const knownCurrencyCountry =
    currencyCountry &&
    COUNTRIES.some((country) => country.code === currencyCountry)
      ? currencyCountry
      : undefined;
  if (knownCurrencyCountry && currency?.toUpperCase() !== "EUR") {
    return knownCurrencyCountry;
  }
  try {
    const locale = Intl.DateTimeFormat().resolvedOptions().locale;
    const region = locale.split("-")[1]?.toUpperCase();
    if (region && COUNTRIES.some((country) => country.code === region)) {
      return region;
    }
  } catch {
    // Intl unavailable — fall through to the currency hint.
  }
  if (knownCurrencyCountry) return knownCurrencyCountry;
  return "US";
};

export const useBusinessRsvpPhoneField = (
  palette: ThemePalette,
  theme: ResolvedTheme,
): RsvpPhoneFieldRenderer => {
  const phoneFieldTheme = useMemo<PhoneInputTheme>(
    () => businessRsvpPhoneTheme(palette, theme),
    [palette, theme],
  );

  return useCallback<RsvpPhoneFieldRenderer>(
    (args) => (
      <BusinessRsvpPhoneField
        args={args}
        palette={palette}
        phoneFieldTheme={phoneFieldTheme}
      />
    ),
    [palette, phoneFieldTheme],
  );
};

export const BusinessRsvpPhoneField = ({
  args: {
      role,
      countryCode,
      rawValue,
      onChangeCountry,
      onChangeRawValue,
      onBlur,
      invalid,
      disabled,
      label,
      testID,
      required,
      emptyRequired,
      disableAutofill,
      onSubmitEditing,
      errorText,
  },
  palette,
  phoneFieldTheme,
}: {
  args: RsvpPhoneFieldRenderArgs;
  palette: ThemePalette;
  phoneFieldTheme: PhoneInputTheme;
}): React.ReactElement => (
      <View style={{ marginBottom: 12 }}>
        <Text
          style={{
            color: palette.tertiaryText,
            fontSize: 12,
            fontWeight: "700",
            marginBottom: 5,
          }}
        >
          {label}
        </Text>
        <PhoneInput
          showDoneAccessory={false}
          pickerPresentation="overlay"
          value={rawValue}
          countryCode={countryCode}
          onChangePhone={(next: string) => {
            onChangeRawValue(next, resolveUserPhoneE164(next, countryCode));
          }}
          onChangeCountry={(nextIso: string) => {
            onChangeCountry(nextIso, resolveUserPhoneE164(rawValue, nextIso));
          }}
          error={
            errorText !== undefined
              ? errorText
              : emptyRequired
              ? `Add ${role === "plus_one" ? "their" : "your"} phone number`
              : invalid
                ? "Select a country and enter a valid phone number."
                : null
          }
          disabled={disabled}
          required={required}
          // issue #4508 1.6 / 1.2b — a guest number never offers the device's
          // own number, and the keyboard's done key adds it.
          disableAutofill={disableAutofill === true}
          onSubmitEditing={onSubmitEditing}
          maxLength={40}
          testID={testID}
          countryButtonAccessibilityLabel={
            countryCode === null
              ? "Select country"
              : `${label} country, ${getCountryByCode(countryCode)?.name ?? countryCode}, tap to change`
          }
          // #4508 P4: never "By phone number phone number" nor "Phone phone
          // number" (inline, as this field rides the boot payload; the same
          // rule as phoneFieldAccessibilityLabel). P3: no ", required" here:
          // PhoneInput adds it from `required`, so it was spoken twice.
          phoneInputAccessibilityLabel={/phone( number)?$/i.test(label) ? (/number$/i.test(label) ? label : `${label} number`) : `${label} phone number`}
          onBlur={onBlur}
          iconRenderer={(
            name: PhoneInputIconName,
            iconProps: { size: number; color: string },
          ) => {
            const iconName =
              name === "chevronDown"
                ? "chevD"
                : name === "checkmark"
                  ? "check"
                  : name === "close"
                    ? "close"
                    : "search";
            return (
              <Icon
                name={iconName}
                size={iconProps.size}
                color={iconProps.color}
              />
            );
          }}
          labels={{
            phonePlaceholder: "Phone number",
            countryButtonAccessibilityLabel: (name: string) =>
              `Country code, ${name}, tap to change`,
            phoneInputAccessibilityLabel: "Phone number",
            doneButton: "Done",
            pickerTitle: "Select Country",
            pickerSearchPlaceholder: "Search country or dial code",
            pickerCloseAccessibilityLabel: "Close country picker",
            pickerNoResults: "No countries found",
          }}
          theme={phoneFieldTheme}
        />
      </View>
);

export const businessRsvpPhoneTheme = (
  palette: ThemePalette,
  theme: ResolvedTheme,
): PhoneInputTheme => ({
  backgroundPrimary: palette.page,
  textPrimary: palette.primaryText,
  textTertiary: palette.tertiaryText,
  borderDefault: palette.panelBorder,
  borderFocused: palette.accent,
  borderError: color.danger,
  searchBackground: palette.card,
  rowPressedBackground: palette.accentWash,
  divider: palette.panelBorder,
  accessoryBackground: palette.page,
  accessoryBorder: palette.panelBorder,
  accent: palette.accent,
  errorText: theme.foregroundColor === "#ffffff" ? "#f87171" : "#b91c1c",
});
