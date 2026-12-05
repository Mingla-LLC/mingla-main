/**
 * MinglaToSAcceptanceGate — mandatory Organiser Terms gate for Mingla Host.
 *
 * Per B2a Path C V3 SPEC §6 + DEC-V3-17 + I-PROPOSED-U + #3645 PR11c.
 *
 * Behavior:
 *  - If user has accepted CURRENT_MINGLA_TOS_VERSION → renders nothing; fires onPassed.
 *  - Otherwise → sheet with short summary, link to the public
 *    Organiser Terms, checkbox, and Accept CTA.
 *
 * Full legal text lives at ORGANISER_TERMS_URL (usemingla.com/organiser-terms).
 * This sheet does not duplicate the website body.
 */

import React, { useCallback, useState } from "react";
import {
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import * as Haptics from "expo-haptics";

import { Sheet } from "../ui/Sheet";
import { Button } from "../ui/Button";
import { TermsCheckboxRow } from "../ui/Checkbox";
import {
  radius,
  space,
  type,
  color,
} from "../../constants/designSystem";
import {
  CURRENT_MINGLA_TOS_VERSION,
  ORGANISER_TERMS_URL,
  isCurrentMinglaToSAccepted,
  useAcceptMinglaToS,
  useMinglaToSAcceptance,
} from "../../hooks/useMinglaToSAcceptance";

interface MinglaToSAcceptanceGateProps {
  brandId: string;
  userId: string;
  /** Fired when acceptance succeeds OR if already-accepted on mount */
  onPassed: () => void;
  /**
   * N135 (#4490): when given, Escape and a tap outside close the sheet (the
   * host can back out without accepting; nothing is written). #4736 (Seth,
   * 2026-12-04): Nigeria payout onboarding passes it too. Absent, the sheet
   * stays non-dismissible.
   */
  onDismiss?: () => void;
  /**
   * Optional context line under the title (defaults to a rail-neutral prompt).
   * Keep free of payout lies — #1180 scans this file.
   */
  subtitle?: string;
  /**
   * #4389 — fired once the gate knows it must ask (terms not accepted, or the
   * acceptance could not be read), so a screen that opens setup by itself can
   * show the gate alone instead of a "loading" line behind it.
   */
  onShown?: () => void;
  /** #4677 A — live-edit wording ("Accept the Organiser Terms to sell tickets"). */
  title?: string;
  /** #4677 A — the accept button ("Accept and save" on a live edit). */
  ctaLabel?: string;
  /**
   * #4677 A — a secondary "Not now" button that closes the sheet through
   * `onDismiss` (the host's edits stay on screen). Shown only with onDismiss.
   */
  dismissLabel?: string;
}

/** Short summary only — full text is on the website. Keep #1180 timing honest. */
const ORGANISER_TERMS_SUMMARY = [
  "Mingla Host lets you list and sell events, trips, experiences, stays and more. You are the seller; Mingla provides the software and payment rails.",
  "",
  "By continuing you agree to the Mingla Organiser Terms (Version " +
    CURRENT_MINGLA_TOS_VERSION +
    "). Those terms cover who sells, fees, refunds and chargebacks, payouts, and when Mingla may pause payouts.",
  "",
  // #1180 — honest payout timing (binding meaning; legal source of truth is the website).
  "Ticket and booking revenue is released to your payout account about a day after each payment, and typically arrives within 1–2 business days. In Nigeria, bank transfer fees and stamp duty are deducted from your payout.",
  "",
  "Open the full Organiser Terms below before you accept.",
].join("\n");

export function MinglaToSAcceptanceGate({
  brandId,
  userId,
  onPassed,
  subtitle = "A quick read before you sell or connect payouts.",
  onShown,
  onDismiss,
  title = "Accept Organiser Terms",
  ctaLabel = "Accept and continue",
  dismissLabel,
}: MinglaToSAcceptanceGateProps): React.ReactElement | null {
  const acceptanceQuery = useMinglaToSAcceptance(brandId, userId);
  const acceptMutation = useAcceptMinglaToS();
  const [agreed, setAgreed] = useState(false);

  const accepted = isCurrentMinglaToSAccepted(acceptanceQuery.data);

  React.useEffect(() => {
    if (accepted) onPassed();
  }, [accepted, onPassed]);

  const mustAsk = !acceptanceQuery.isLoading && !accepted;
  React.useEffect(() => {
    if (mustAsk) onShown?.();
  }, [mustAsk, onShown]);

  const handleOpenTerms = useCallback((): void => {
    void Linking.openURL(ORGANISER_TERMS_URL);
  }, []);

  const handleAccept = useCallback((): void => {
    if (!agreed || acceptMutation.isPending) return;
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    acceptMutation.mutate(
      { brandId, userId, version: CURRENT_MINGLA_TOS_VERSION },
      {
        onSuccess: () => {
          onPassed();
        },
      },
    );
  }, [agreed, acceptMutation, brandId, userId, onPassed]);

  if (acceptanceQuery.isLoading || accepted) {
    return null;
  }

  if (acceptanceQuery.isError) {
    return (
      <Sheet visible onClose={onDismiss ?? ((): void => undefined)}>
        <ScrollView style={styles.scrollArea} contentContainerStyle={styles.body} testID="tos-gate-error-scroll">
          <Text style={styles.title}>Couldn{"'"}t load Organiser Terms</Text>
          <Text style={styles.bodyText}>
            We need to confirm you{"'"}ve accepted Mingla{"'"}s Organiser Terms
            before you continue. Try again in a moment.
          </Text>
          <Button
            label="Try again"
            onPress={(): void => {
              void acceptanceQuery.refetch();
            }}
            variant="primary"
            size="lg"
            fullWidth
            accessibilityLabel="Retry loading terms"
          />
        </ScrollView>
      </Sheet>
    );
  }

  return (
    <Sheet visible onClose={onDismiss ?? ((): void => undefined)}>
      <View style={styles.body}>
        {/* #4389 — everything but the agree row and the CTA scrolls, so at a
            large text size on a small phone the CTA stays inside the sheet. */}
        <ScrollView
          style={styles.scrollArea}
          contentContainerStyle={styles.scrollAreaContent}
          testID="tos-gate-scroll"
        >
          <Text style={styles.title}>{title}</Text>
          <Text style={styles.subtitle}>{subtitle}</Text>
          <View style={[styles.scroll, styles.scrollContent]}>
          <Text style={styles.tosBody}>{ORGANISER_TERMS_SUMMARY}</Text>
          <Pressable
            onPress={handleOpenTerms}
            accessibilityRole="link"
            accessibilityLabel="Open Mingla Organiser Terms in browser"
            style={styles.linkRow}
          >
            <Text style={styles.linkText}>
              Read the full Organiser Terms at usemingla.com/organiser-terms
            </Text>
          </Pressable>
          </View>
        </ScrollView>

        {/* #4736 — the shared terms row (whole row toggles, tick when on). */}
        <TermsCheckboxRow
          testID="tos-gate-agree"
          checked={agreed}
          onToggle={(): void => {
            void Promise.resolve(Haptics.selectionAsync()).catch((error: unknown) =>
              console.warn("[tos-gate] haptics unavailable", error),
            );
            setAgreed((prev) => !prev);
          }}
          label={`I agree to the Mingla Organiser Terms (Version ${CURRENT_MINGLA_TOS_VERSION}).`}
          acceptedLabel="You accepted the Organiser Terms"
        />

        {acceptMutation.isError ? (
          <Text style={styles.error}>
            Couldn{"'"}t save your acceptance. Tap {ctaLabel} to retry.
          </Text>
        ) : null}

        {/* #4736 D5 — the shared paper / ink primary button (the orange CTA
            with white text read 2.9:1). */}
        <Button
          testID="tos-gate-accept"
          label={ctaLabel}
          onPress={handleAccept}
          variant="primary"
          size="lg"
          fullWidth
          disabled={!agreed || acceptMutation.isPending}
          loading={acceptMutation.isPending}
          accessibilityLabel={ctaLabel}
        />
        {dismissLabel !== undefined && onDismiss !== undefined ? (
          <Pressable
            onPress={onDismiss}
            accessibilityRole="button"
            accessibilityLabel={dismissLabel}
            style={styles.secondaryCta}
            testID="tos-gate-not-now"
          >
            <Text style={styles.secondaryCtaText}>{dismissLabel}</Text>
          </Pressable>
        ) : null}
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  // #4736 S-3 — flexShrink, not flex 1: inside the content-sized web card a
  // flex 1 body could collapse and clip the agree row.
  body: {
    flexShrink: 1,
    paddingHorizontal: space[4],
    paddingTop: space[4],
    paddingBottom: space[6],
    gap: space[2],
  },
  title: {
    fontSize: type.h1.fontSize,
    lineHeight: type.h1.lineHeight,
    fontWeight: type.h1.fontWeight,
    color: color.text1,
  },
  subtitle: {
    fontSize: type.small.fontSize,
    color: color.text2,
  },
  bodyText: {
    fontSize: type.small.fontSize,
    color: color.text2,
    paddingVertical: space[2],
  },
  // #4389 — the scrolling area above the agree row and CTA.
  scrollArea: { flexShrink: 1 },
  scrollAreaContent: { gap: space[2], paddingBottom: space[2] },
  scroll: {
    borderRadius: radius.md,
    overflow: "hidden",
    backgroundColor: color.fill.inset,
    borderWidth: 1,
    borderColor: color.line,
    paddingHorizontal: space[2],
  },
  scrollContent: {
    paddingVertical: space[4],
    gap: space[2],
  },
  tosBody: {
    fontSize: type.small.fontSize,
    lineHeight: type.small.lineHeight,
    color: color.text2,
  },
  linkRow: {
    minHeight: 44,
    justifyContent: "center",
    paddingVertical: space[1],
  },
  linkText: {
    fontSize: type.small.fontSize,
    lineHeight: type.small.lineHeight,
    color: color.accent,
    fontWeight: "600",
    textDecorationLine: "underline",
  },
  error: {
    fontSize: type.small.fontSize,
    color: color.danger,
  },
  // #4677 A — "Not now": a quiet text button under the CTA (44pt target).
  secondaryCta: {
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  secondaryCtaText: {
    fontSize: type.body.fontSize,
    color: color.text2,
    fontWeight: "600",
  },
});

export default MinglaToSAcceptanceGate;
