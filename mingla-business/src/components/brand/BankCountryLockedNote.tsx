/**
 * #4736 S4 (design §2) — the bank country is locked because details were
 * submitted: lock-style icon plus text (colour is never the only signal) and
 * Contact support. Phones only. Kept apart from ChangeBankCountrySheet so the
 * screens that show it do not load the Sheet primitive.
 */
import React from "react";
import { StyleSheet, Text, View } from "react-native";

import { color, space, type } from "../../constants/designSystem";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { secureSetupT } from "../stripe/secureSetupCopy";

export const BankCountryLockedNote: React.FC<{ onSupport: () => void }> = ({ onSupport }) => (
  <View style={styles.lockedWrap} testID="bank-country-locked">
    <View style={styles.lockedNote}>
      <Icon name="shield" size={18} color={color.text2} />
      <Text style={styles.lockedText}>{secureSetupT("countryChange.locked")}</Text>
    </View>
    <Button
      label={secureSetupT("secureSetup.contactSupport")}
      onPress={onSupport}
      variant="secondary"
      size="md"
      fullWidth
      accessibilityLabel={secureSetupT("secureSetup.contactSupportA11y")}
      testID="bank-country-locked-support"
    />
  </View>
);


const styles = StyleSheet.create({
  lockedWrap: { gap: space[4] },
  lockedNote: { flexDirection: "row", gap: space[2], padding: 12, borderRadius: 12, backgroundColor: color.card2 },
  lockedText: { flex: 1, fontSize: type.small.fontSize, lineHeight: type.small.lineHeight, color: color.text1 },
});

export default BankCountryLockedNote;
