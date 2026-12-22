/**
 * PersonEmailStatusNote — #4962. On a person whose address bounced: the
 * "Email bounced" badge and one plain line (a typo can be fixed by editing the
 * address). A person who opted out shows only the existing "Opted out" badge:
 * an unsubscribe and a spam report look the same, so a complainer is never named.
 */
import React from "react";
import { StyleSheet, Text, View } from "react-native";

import { space, type } from "../../../constants/designSystem";
import { EMAIL_BOUNCED_DETAIL } from "../../../features/marketing/deliverabilityListCopy";
import { EMAIL_BOUNCED_LABEL, OPTED_OUT_LABEL } from "../../../features/marketing/deliverabilityLabels";
import { useBrandPeopleEmailStatus } from "../../../hooks/marketing/useEmailDeliverability";
import { useCurrentBrand } from "../../../hooks/useCurrentBrand";
import type { HostScheme } from "../../../hooks/useHostTheme";
import { useDeliverabilityPalette } from "./deliverabilityPalette";

export const PersonEmailStatusNote: React.FC<{ personId: string; scheme?: HostScheme }> = ({ personId, scheme }) => {
  const palette = useDeliverabilityPalette(scheme);
  const brand = useCurrentBrand();
  const status = useBrandPeopleEmailStatus(brand?.id ?? null, [personId]).data?.[personId];
  if (status === undefined) return null;
  const bounced = status === "bounced";
  return (
    <View style={styles.host} accessible accessibilityLabel={bounced ? `${EMAIL_BOUNCED_LABEL}. ${EMAIL_BOUNCED_DETAIL}` : OPTED_OUT_LABEL} testID="person-email-status-note">
      <View style={[styles.badge, { backgroundColor: bounced ? palette.warnFill : palette.tileFill }]}>
        <Text style={[styles.badgeText, { color: bounced ? palette.warnTitle : palette.text2 }]}>
          {bounced ? EMAIL_BOUNCED_LABEL : OPTED_OUT_LABEL}
        </Text>
      </View>
      {bounced ? <Text style={[styles.detail, { color: palette.text2 }]}>{EMAIL_BOUNCED_DETAIL}</Text> : null}
    </View>
  );
};

const styles = StyleSheet.create({
  host: { gap: space[2] },
  badge: { alignSelf: "flex-start", height: 22, borderRadius: 999, paddingHorizontal: space[2], justifyContent: "center" },
  badgeText: { ...type.label },
  detail: { ...type.small },
});
