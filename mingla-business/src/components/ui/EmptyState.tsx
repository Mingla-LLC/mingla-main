/**
 * EmptyState — helpful "nothing here yet" panel for any list / surface
 * that has no rows to show.
 *
 * Composition: optional illustration (Icon name OR custom node) + h3
 * title + bodySm description + optional CTA `Button`.
 *
 * Mingla domain rule (I-5): default copy must use organiser language.
 */

import React, { Suspense } from "react";
import { StyleSheet, Text, View } from "react-native";
import type { StyleProp, ViewStyle } from "react-native";

import { space, type } from "../../constants/designSystem";
import { color, themedStyles } from "../../theme/surfaceTokens";

import type { MarketingIllustrationKey } from "../marketing/MarketingEmptyIllustration";

// #4972 — the Blast illustrations (inline SVG) load on first render: EmptyState is used across
// the app, so a static import kept every guest downloading host-only artwork. The fallback holds
// the same square so nothing moves when it arrives.
const MarketingEmptyIllustration = React.lazy(() => import("../marketing/MarketingEmptyIllustration"));

import { Button } from "./Button";
import type { ButtonVariant } from "./Button";
import { Icon } from "./Icon";
import type { IconName } from "./Icon";

export interface EmptyStateCta {
  label: string;
  onPress: () => void | Promise<void>;
  variant?: ButtonVariant;
}

export interface EmptyStateProps {
  /** Either an icon name (renders 48px) or a custom React node. */
  illustration?: IconName | React.ReactNode;
  /**
   * ORCH-0891 M3 — Marketing-specific SVG illustration. When provided,
   * takes precedence over `illustration`. Renders a 120pt inline-SVG
   * via `react-native-svg`.
   */
  illustrationKey?: MarketingIllustrationKey;
  title: string;
  description?: string;
  cta?: EmptyStateCta;
  testID?: string;
  style?: StyleProp<ViewStyle>;
}

const ILLUSTRATION_SIZE = 48;
const MARKETING_ILLUSTRATION_SIZE = 120;

const isIconName = (value: IconName | React.ReactNode): value is IconName =>
  typeof value === "string";

export const EmptyState: React.FC<EmptyStateProps> = ({
  illustration,
  illustrationKey,
  title,
  description,
  cta,
  testID,
  style,
}) => {
  return (
    <View testID={testID} style={[styles.container, style]}>
      {illustrationKey !== undefined ? (
        <View style={styles.illustration}>
          <Suspense
            fallback={<View style={{ width: MARKETING_ILLUSTRATION_SIZE, height: MARKETING_ILLUSTRATION_SIZE }} />}
          >
            <MarketingEmptyIllustration
              illustration={illustrationKey}
              size={MARKETING_ILLUSTRATION_SIZE}
            />
          </Suspense>
        </View>
      ) : illustration !== undefined ? (
        <View style={styles.illustration}>
          {isIconName(illustration) ? (
            <Icon
              name={illustration}
              size={ILLUSTRATION_SIZE}
              color={color.text4}
            />
          ) : (
            illustration
          )}
        </View>
      ) : null}
      <Text style={styles.title}>{title}</Text>
      {description !== undefined ? (
        <Text style={styles.description}>{description}</Text>
      ) : null}
      {cta !== undefined ? (
        <View style={styles.ctaWrap}>
          <Button
            label={cta.label}
            onPress={cta.onPress}
            variant={cta.variant ?? "primary"}
            size="md"
          />
        </View>
      ) : null}
    </View>
  );
};

const styles = themedStyles(() => StyleSheet.create({
  container: {
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: space[6],
    paddingVertical: space[6],
    gap: space[1],
  },
  illustration: {
    marginBottom: space[4],
  },
  title: {
    fontSize: type.h1.fontSize,
    lineHeight: type.h1.lineHeight,
    fontWeight: type.h1.fontWeight,
    letterSpacing: type.h1.letterSpacing,
    color: color.text1,
    textAlign: "center",
  },
  description: {
    fontSize: type.small.fontSize,
    lineHeight: type.small.lineHeight,
    fontWeight: type.small.fontWeight,
    color: color.text2,
    textAlign: "center",
  },
  ctaWrap: {
    marginTop: space[6] - space[1],
  },
}));

export default EmptyState;
