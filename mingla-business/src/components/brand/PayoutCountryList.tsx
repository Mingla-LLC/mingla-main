/**
 * #4389 F2 — the bank-country list, rendered INLINE in the full-screen setup
 * route (never inside a Sheet or Modal: the freeze was a native modal sheet
 * opened over the brand-switcher overlay, I-4389-NO-MODAL-ON-OVERLAY).
 *
 * Rows: flag · country · currency code. Search, plus "Suggested" (the device
 * region, when supported) on top. Host copy never names a payment partner.
 */
import React, { useMemo, useState } from "react";
import { StyleSheet, Text, TextInput, View } from "react-native";

import {
  color,
  radius,
  space,
  type,
} from "../../constants/designSystem";
// #4736 — the shared words only: GetPaidSheet shows this list too, and the
// full setup copy must stay in the setup chunk (not the web boot chunk).
import { BRAND_SETUP_SHARED_COPY as BRAND_SETUP_COPY } from "./brandSetupSharedCopy";
// Text-only state: this list stays free of the icon (svg) runtime.
import { CenteredState } from "../ui/CenteredState";
import { CountryChoiceRow } from "./CountryChoiceRow";

export {
  PAYOUT_COUNTRY_OPTIONS,
  filterPayoutCountries,
  flagEmoji,
  payoutCountryOption,
  suggestedPayoutCountry,
  type PayoutCountryOption,
} from "./payoutCountryOptions";
import {
  filterPayoutCountries,
  flagEmoji,
  suggestedPayoutCountry,
  type PayoutCountryOption,
} from "./payoutCountryOptions";

export interface PayoutCountryListProps {
  selected: string | null;
  onSelect: (country: string) => void;
  disabled?: boolean;
  deviceLocale?: string | null;
  testID?: string;
  /** #4389 — the selected row's view, so the screen can scroll it into view. */
  selectedRowRef?: React.Ref<View>;
}

export const PayoutCountryList: React.FC<PayoutCountryListProps> = ({
  selected,
  onSelect,
  disabled = false,
  deviceLocale = null,
  testID = "payout-country-list",
  selectedRowRef,
}) => {
  const [query, setQuery] = useState("");
  const rows = useMemo(() => filterPayoutCountries(query), [query]);
  const suggested = useMemo(() => (query.length === 0 ? suggestedPayoutCountry(deviceLocale) : null), [query, deviceLocale]);

  const renderRow = (o: PayoutCountryOption): React.ReactElement => {
    const isSel = o.country === selected;
    // #4736 — the shared country row (paper / ink / tick when selected).
    return (
      <CountryChoiceRow
        key={o.country}
        rowRef={isSel ? selectedRowRef : undefined}
        testID={`${testID}-row-${o.country}`}
        lead={flagEmoji(o.country)}
        name={o.name}
        currency={o.currency}
        selected={isSel}
        disabled={disabled}
        onPress={() => onSelect(o.country)}
      />
    );
  };

  return (
    <View testID={testID} style={styles.root}>
      <TextInput
        testID={`${testID}-search`}
        value={query}
        onChangeText={setQuery}
        placeholder={BRAND_SETUP_COPY.f2.search}
        placeholderTextColor={color.text4}
        accessibilityLabel={BRAND_SETUP_COPY.f2.search}
        autoCorrect={false}
        style={styles.search}
      />
      {suggested !== null ? (
        <View>
          <Text style={styles.groupLabel}>{BRAND_SETUP_COPY.f2.suggested}</Text>
          <View style={styles.group}>{renderRow(suggested)}</View>
        </View>
      ) : null}
      {rows.length === 0 ? (
        // #4389 — centred in the space under the search (CenteredState).
        <CenteredState
          fill
          title={BRAND_SETUP_COPY.f2.noMatch(query.trim())}
          body={BRAND_SETUP_COPY.f2.cantPayOut}
          testID={`${testID}-no-match`}
        />
      ) : (
        <View style={[styles.group, { marginTop: space[2] }]}>{rows.map(renderRow)}</View>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  search: {
    minHeight: 48,
    borderRadius: radius.sm,
    paddingHorizontal: space[4],
    backgroundColor: color.fill.tile,
    color: color.text1,
    fontSize: type.body.fontSize,
  },
  groupLabel: {
    marginTop: space[4],
    marginBottom: space[1],
    fontSize: type.caption.fontSize,
    color: color.text3,
  },
  group: {
    borderRadius: radius.sm,
    backgroundColor: color.fill.inset,
    overflow: "hidden",
  },
  root: { flexGrow: 1 },
});
