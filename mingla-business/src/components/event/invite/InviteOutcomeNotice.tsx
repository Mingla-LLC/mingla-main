/**
 * #4764 S1/S2 — the honest full-page outcomes of a Guest list only invite link:
 * not invited (bad link, or `rsvp_invite_required`), wrong number
 * (`rsvp_invite_not_yours`) and an invite that is no longer active. Loaded on
 * demand by the public event route only when the URL carries `oi`.
 */
import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";

import { color, space, type } from "../../../constants/designSystem";
import { Button } from "../../ui/Button";
import { GlassCard } from "../../ui/GlassCard";
import {
  FALLBACK_BRAND,
  INVITE_COPY,
  brandPagePath,
  type InviteOutcomePage,
} from "./rsvpInviteModel";

export interface InviteOutcomeNoticeProps {
  outcome: InviteOutcomePage;
  brandName: string | null;
  brandSlug: string | null;
}

export function InviteOutcomeNotice({
  outcome,
  brandName,
  brandSlug,
}: InviteOutcomeNoticeProps): React.ReactElement {
  const router = useRouter();
  const path = brandPagePath(brandSlug);
  const title =
    outcome === "wrong_number"
      ? INVITE_COPY.wrongNumberTitle
      : outcome === "inactive"
        ? INVITE_COPY.inactiveTitle
        : INVITE_COPY.notInvitedTitle;
  const body =
    outcome === "wrong_number"
      ? INVITE_COPY.wrongNumberBody
      : outcome === "inactive"
        ? INVITE_COPY.inactiveBody
        : INVITE_COPY.notInvitedBody(brandName ?? FALLBACK_BRAND);
  return (
    <View style={styles.wrap} testID={`invite-outcome-${outcome}`}>
      <GlassCard padding={space[5]} style={styles.card}>
        <View style={styles.stack}>
          <Text style={styles.title} accessibilityRole="header">
            {title}
          </Text>
          <Text style={styles.body}>{body}</Text>
          {outcome === "not_invited" && path !== null && brandName !== null ? (
            <Button
              label={INVITE_COPY.seeBrandEvents(brandName)}
              variant="secondary"
              fullWidth
              onPress={() => router.push(path as never)}
              testID="invite-outcome-brand"
            />
          ) : null}
        </View>
      </GlassCard>
    </View>
  );
}

export default InviteOutcomeNotice;

const styles = StyleSheet.create({
  wrap: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: space[5],
    backgroundColor: color.canvas,
  },
  card: { width: "100%", maxWidth: 560 },
  stack: { gap: space[3] },
  title: { ...type.small, fontSize: 20, lineHeight: 26, fontWeight: "700", color: color.text1 },
  body: { ...type.small, color: color.text2 },
});
