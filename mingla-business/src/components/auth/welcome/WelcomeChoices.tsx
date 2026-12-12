/**
 * #4764 Phase 1 — the first step: Apple, Google, email, and the terms line.
 *
 * F7: the white (primary) button is Apple on iPhone and web, Google on
 * Android, where there is no Apple button.
 */
import React from "react";
import { Image, StyleSheet, Text, View } from "react-native";

import { space, type } from "../../../constants/designSystem";
import type { HostTheme } from "../../../hooks/useHostTheme";
import { AppleLogo } from "../../ui/BrandIcons";
import { Icon } from "../../ui/Icon";
import type { ProviderKind } from "./useWelcomeFlow";
import { authT } from "./welcomeCopy";
import { WelcomeButton } from "./WelcomeParts";

const googleIcon = require("../../../../assets/google_icon.png");

export type ChoiceOrder = ReadonlyArray<ProviderKind | "email">;

/** Which buttons a platform shows, first one primary. Pure. */
export const choiceOrderFor = (platform: string): ChoiceOrder =>
  platform === "android" ? ["google", "email"] : ["apple", "google", "email"];

export function WelcomeChoices({
  platform,
  theme,
  busy,
  onProvider,
  onEmail,
  onTerms,
  onPrivacy,
}: {
  platform: string;
  theme: HostTheme;
  busy: ProviderKind | null;
  onProvider: (kind: ProviderKind) => void;
  onEmail: () => void;
  onTerms: () => void;
  onPrivacy: () => void;
}) {
  const order = choiceOrderFor(platform);
  const anyBusy = busy !== null;
  return (
    <View style={styles.group}>
      {order.map((choice, index) => {
        const variant = index === 0 ? "primary" : "secondary";
        const ink = variant === "primary" ? theme.primaryText : theme.secondaryText;
        if (choice === "email") {
          return (
            <WelcomeButton
              key="email"
              label={authT("choices.email")}
              onPress={onEmail}
              theme={theme}
              variant={variant}
              disabled={anyBusy}
              icon={<Icon name="mail" size={22} color={ink} />}
              testID="welcome-choice-email"
            />
          );
        }
        const label = authT(`choices.${choice}`);
        return (
          <WelcomeButton
            key={choice}
            label={busy === choice ? authT("choices.connecting") : label}
            accessibilityLabel={label}
            onPress={() => onProvider(choice)}
            theme={theme}
            variant={variant}
            busy={busy === choice}
            disabled={anyBusy && busy !== choice}
            icon={
              choice === "apple" ? (
                <AppleLogo size={22} color={ink} />
              ) : (
                <Image source={googleIcon} style={styles.googleIcon} resizeMode="contain" />
              )
            }
            testID={`welcome-choice-${choice}`}
          />
        );
      })}
      <Text style={[styles.terms, { color: theme.text2 }]}>
        {authT("terms.lead")}{" "}
        <Text style={[styles.termsLink, { color: theme.text1 }]} onPress={onTerms} accessibilityRole="link">
          {authT("terms.terms")}
        </Text>{" "}
        {authT("terms.and")}{" "}
        <Text style={[styles.termsLink, { color: theme.text1 }]} onPress={onPrivacy} accessibilityRole="link">
          {authT("terms.privacy")}
        </Text>
        .
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  group: { width: "100%", gap: space[3] },
  googleIcon: { width: 20, height: 20 },
  terms: { ...type.caption, textAlign: "center", marginTop: space[2] },
  termsLink: { textDecorationLine: "underline" },
});
