/**
 * #4736 — web build of `payoutCountryListParts`. The bank-country list is a
 * step a host opens (brand setup's bank-country step, GetPaidSheet's country
 * step). Brand setup and GetPaidSheet are separate web chunks, so a static
 * import from both would hoist the list into the shared boot chunk
 * (`__common`); loading it here keeps it in one chunk of its own. While it
 * loads, the step shows the same spinner brand setup shows while it loads.
 */
import React from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";

import { color, space } from "../../constants/designSystem";
import type { PayoutCountryListProps } from "./PayoutCountryList";

export type { PayoutCountryListProps };

const Impl = React.lazy(async () => ({ default: (await import("./PayoutCountryList")).PayoutCountryList }));

export const LazyPayoutCountryList: React.FC<PayoutCountryListProps> = (props) => (
  <React.Suspense
    fallback={
      <View
        style={styles.loading}
        accessibilityRole="progressbar"
        testID={`${props.testID ?? "payout-country-list"}-loading`}
      >
        <ActivityIndicator color={color.text1} />
      </View>
    }
  >
    <Impl {...props} />
  </React.Suspense>
);

const styles = StyleSheet.create({
  loading: { flexGrow: 1, alignItems: "center", justifyContent: "center", paddingVertical: space[6] },
});
