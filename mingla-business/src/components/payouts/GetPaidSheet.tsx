/**
 * #4736 — GetPaidSheet: the one standalone "get paid" entry. Any "Set up
 * payouts" button (Payments, the onboarding redesign #4764, a to-do) opens it
 * with only a `brandId`. It owns its steps and reads everything from the
 * server through the existing hooks (setup facts, role, team, terms, the
 * country-change answer). It never reads BrandCreationFlow wizard state.
 *
 *   intro    what you'll need (ID, bank details, about 5 minutes) + the payout
 *            country and the rule that locks it, BEFORE it locks
 *   country  pick the payout country (only while it can still change)
 *   terms    the shared terms row (skipped when already accepted; D2: asked once)
 *   bank     Nigeria: the bank form inline (no second terms ask);
 *            other countries: the secure setup screen
 *   done     bank attached ("You're set to get paid") or details being
 *            checked (calm amber, D6)
 * A teammate who is not the owner sees the owner's name instead (D3).
 *
 * Sheet at 0.85 with a pinned footer clear of the Android nav bar (#4756).
 * Copy is plain and provider-neutral. [TRANSITIONAL] English only, like the
 * rest of Payments — exit: the Payments copy moves to the locale files.
 */
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Linking, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { color, radius, space, type } from "../../constants/designSystem";
import { useAuth } from "../../context/AuthContext";
import { useBrandSetupChecklist } from "../../hooks/useBrandSetupChecklist";
import { useSetBrandPayoutCountry } from "../../hooks/useBrandSetupFlowWrites";
import { useBrandTeamMemberDirectory } from "../../hooks/useBrandTeamMemberDirectory";
import { useCurrentBrandRole } from "../../hooks/useCurrentBrandRole";
import { bankCountryChangeView, useBankCountryChangeStatus } from "../../hooks/useBankCountryChangeStatus";
import { CURRENT_MINGLA_TOS_VERSION, ORGANISER_TERMS_URL, useAcceptMinglaToS } from "../../hooks/useMinglaToSAcceptance";
import { BRAND_ROLE_RANK } from "../../utils/brandRole";
import { payoutBankAttached } from "../../utils/payoutBankAttached";
import { Button } from "../ui/Button";
import { TermsCheckboxRow } from "../ui/Checkbox";
import { Sheet } from "../ui/Sheet";
import { SheetScrollLayout } from "../ui/SheetScrollLayout";
import { Spinner } from "../ui/Spinner";
// #1834 — the Nigerian bank card's host scrolls through the keyboard-aware wrapper.
import { ScrollView } from "../../wrappers/SmartScrollView";
import { LazyChangeBankCountrySheet } from "../brand/bankCountryChangeParts";
import { BrandPaystackOnboardView } from "../brand/LazyBrandPaystackOnboardView";
import { PayoutCountryList } from "../brand/PayoutCountryList";
import { flagEmoji, payoutCountryOption } from "../brand/payoutCountryOptions";

export type GetPaidStep = "intro" | "country" | "terms" | "bank" | "done";

export interface GetPaidSheetProps {
  visible: boolean;
  brandId: string;
  onClose: () => void;
  /** "change": replace the bank on file (opens straight on the bank step). */
  mode?: "add" | "change";
  startAt?: "intro" | "bank";
  /** A bank was attached (or details sent for checking). */
  onDone?: () => void;
}

const SUPPORT_MAILTO = "mailto:support@usemingla.com";

export const GET_PAID_COPY = {
  loading: "Getting your payout details…",
  loadError: "We couldn't load your payout details. Check your connection and try again.",
  retry: "Try again",
  title: (brand: string): string => (brand.length > 0 ? `Get paid for ${brand}` : "Get paid"),
  intro: "It takes about 5 minutes. Have these ready:",
  needId: "Photo ID",
  needIdBody: (ng: boolean): string => (ng ? "Only if we need it later" : "Passport or driving licence"),
  needBank: "Your bank details",
  needBankBody: (country: string | null): string =>
    country === "NG"
      ? "Bank name and 10-digit account number"
      : country === "GB"
        ? "Sort code and account number"
        : country === "US"
          ? "Routing and account number"
          : "Your bank account number",
  needTime: "About 5 minutes",
  needTimeBody: "You can stop and come back. We save as you go.",
  countryLabel: "Payout country",
  paidIn: (currency: string): string => `Paid in ${currency}`,
  noCountry: "Not chosen yet",
  change: "Change",
  choose: "Choose",
  lockOpen: "You can change this until you add a bank. After that it's fixed.",
  lockLocked: "Locked because a bank is attached. To get paid in another country, contact support.",
  contactSupport: "Contact support",
  countryTitle: "Where should we pay you?",
  countryBody: "Pick the country your bank is in. You can change it until you add a bank.",
  useCountry: (name: string): string => `Use ${name}`,
  pickCountry: "Pick a country to continue",
  continue: "Continue",
  notNow: "Not now",
  back: "Back",
  termsTitle: "The Organiser Terms",
  termsBody:
    "In short: you run your events, guests pay through Mingla, Mingla keeps a flat 4.5% and pays card fees, and refunds follow your policy.",
  termsRow: "I agree to the Mingla Organiser Terms",
  termsAccepted: "You accepted the Organiser Terms",
  readTerms: "Read the full terms",
  termsHint: "Tick the box to continue",
  agreeContinue: "Agree and continue",
  termsError: "We couldn't save that. Check your connection and try again.",
  bankTitleNg: "Your Nigerian bank",
  bankTitleChange: "Change your bank",
  bankBodyNg: "Payouts are paid in NGN. Your country stays Nigeria.",
  secureTitle: "Your bank",
  secureBody: "You'll add your ID and bank details on a secure screen. It takes a few minutes.",
  secureCta: "Continue to secure setup",
  successTitle: "You're set to get paid",
  successBody: "Money from your sales goes to this account about a day after each sale.",
  reviewTitle: "We're checking your details",
  reviewBody: "This usually takes a few minutes, sometimes a day. Keep selling. We'll tell you when payouts are on.",
  done: "Done",
  ownerTitle: "Only the brand owner can add a bank",
  ownerBody: (owner: string): string =>
    `Payouts go to the owner's bank, so ${owner} sets them up. Your sales keep coming in, and the money waits safely until a bank is added.`,
  ownerFallback: "the brand owner",
  close: "Close",
} as const;


export const GetPaidSheet: React.FC<GetPaidSheetProps> = ({
  visible,
  brandId,
  onClose,
  mode = "add",
  startAt = mode === "change" ? "bank" : "intro",
  onDone,
}) => {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { user } = useAuth();
  const checklistQuery = useBrandSetupChecklist(visible ? brandId : null);
  const facts = checklistQuery.data?.facts ?? null;
  const brandName = checklistQuery.data?.readiness.items.find((i) => i.key === "brand.name")?.valuePreview ?? "";
  const role = useCurrentBrandRole(brandId);
  const notOwner = !role.isLoading && !role.isError && role.role !== null && role.rank < BRAND_ROLE_RANK.brand_owner;
  const team = useBrandTeamMemberDirectory(visible && notOwner ? brandId : null);
  const ownerName = useMemo(() => {
    const owner = team.data?.find((m) => m.role === "brand_owner" && (m.displayName ?? "").trim().length > 0);
    return owner?.displayName?.trim() ?? GET_PAID_COPY.ownerFallback;
  }, [team.data]);
  const country = facts?.payoutCountry ?? null;
  const changeQuery = useBankCountryChangeStatus(brandId, visible && country !== null);
  const changeView = bankCountryChangeView(changeQuery.data);
  const countryLocked = changeView === "locked";
  const option = payoutCountryOption(country);
  const isNg = facts?.provider === "paystack" || country === "NG";

  const [step, setStep] = useState<GetPaidStep>(startAt);
  const [ticked, setTicked] = useState(false);
  const [termsError, setTermsError] = useState<string | null>(null);
  const [pick, setPick] = useState<string | null>(country);
  const [confirmTo, setConfirmTo] = useState<string | null>(null);
  const accept = useAcceptMinglaToS();
  const saveCountry = useSetBrandPayoutCountry(brandId);

  useEffect(() => {
    if (visible) {
      setStep(startAt);
      setTermsError(null);
    }
  }, [visible, startAt]);
  useEffect(() => {
    if (facts?.terms === true) setTicked(true);
  }, [facts?.terms]);
  useEffect(() => {
    setPick(country);
  }, [country]);

  const afterIntro = useCallback((): void => {
    setStep(facts?.terms === true ? "bank" : "terms");
  }, [facts?.terms]);

  const agree = async (): Promise<void> => {
    if (facts?.terms === true) {
      setStep("bank");
      return;
    }
    if (!ticked || user === null || accept.isPending) return;
    setTermsError(null);
    try {
      await accept.mutateAsync({ brandId, userId: user.id, version: CURRENT_MINGLA_TOS_VERSION });
      void checklistQuery.refetch();
      setStep("bank");
    } catch (error) {
      console.warn("[GetPaidSheet] terms not saved", error);
      setTermsError(GET_PAID_COPY.termsError);
    }
  };

  const useCountry = (): void => {
    if (pick === null) return;
    if (pick === country) {
      setStep("intro");
      return;
    }
    if (country !== null) {
      setConfirmTo(pick);
      return;
    }
    saveCountry.mutate(pick, {
      onSuccess: () => {
        void checklistQuery.refetch();
        setStep("intro");
      },
      onError: (error: unknown) => {
        console.warn("[GetPaidSheet] country not saved", error);
        setTermsError(GET_PAID_COPY.termsError);
      },
    });
  };

  const openSecureSetup = (): void => {
    onClose();
    router.push(`/brand/${brandId}/connect` as never);
  };

  const footerPad = { paddingBottom: Math.max(insets.bottom, 16) + 24 };
  const primary = (label: string, onPress: () => void, opts: { disabled?: boolean; loading?: boolean; testID: string }): React.ReactElement => (
    <Button label={label} onPress={onPress} variant="primary" size="lg" fullWidth disabled={opts.disabled} loading={opts.loading} testID={opts.testID} accessibilityLabel={label} />
  );
  const quiet = (label: string, onPress: () => void, testID: string): React.ReactElement => (
    <Button label={label} onPress={onPress} variant="secondary" size="md" fullWidth testID={testID} accessibilityLabel={label} />
  );

  let body: React.ReactNode;
  let footer: React.ReactNode = null;

  if (checklistQuery.isError) {
    body = <Text style={styles.sub} accessibilityRole="alert">{GET_PAID_COPY.loadError}</Text>;
    footer = primary(GET_PAID_COPY.retry, () => void checklistQuery.refetch(), { testID: "get-paid-retry" });
  } else if (facts === null || role.isLoading) {
    body = (
      <View style={styles.loading} testID="get-paid-loading">
        <Spinner size={24} color={color.text2} />
        <Text style={[styles.sub, styles.center]}>{GET_PAID_COPY.loading}</Text>
      </View>
    );
  } else if (notOwner) {
    body = (
      <View testID="get-paid-owner-only" style={styles.gap}>
        <Text style={styles.h1} accessibilityRole="header">{GET_PAID_COPY.ownerTitle}</Text>
        <Text style={styles.sub}>{GET_PAID_COPY.ownerBody(ownerName)}</Text>
      </View>
    );
    footer = primary(GET_PAID_COPY.close, onClose, { testID: "get-paid-close" });
  } else if (step === "done") {
    const attached = payoutBankAttached(facts);
    body = (
      <View testID={attached ? "get-paid-success" : "get-paid-review"} style={styles.gap}>
        <Text style={[styles.h1, styles.center]} accessibilityRole="header">
          {attached ? GET_PAID_COPY.successTitle : GET_PAID_COPY.reviewTitle}
        </Text>
        <Text style={[styles.sub, styles.center]}>{attached ? GET_PAID_COPY.successBody : GET_PAID_COPY.reviewBody}</Text>
        {!attached ? <View style={styles.reviewPill}><Text style={styles.reviewText}>{GET_PAID_COPY.reviewTitle}</Text></View> : null}
      </View>
    );
    footer = primary(GET_PAID_COPY.done, () => { onDone?.(); onClose(); }, { testID: "get-paid-done" });
  } else if (step === "country") {
    body = (
      <View style={styles.gap} testID="get-paid-country">
        <Text style={styles.h1} accessibilityRole="header">{GET_PAID_COPY.countryTitle}</Text>
        <Text style={styles.sub}>{GET_PAID_COPY.countryBody}</Text>
        <PayoutCountryList selected={pick} onSelect={setPick} disabled={countryLocked || saveCountry.isPending} testID="get-paid-country-list" />
      </View>
    );
    const pickName = payoutCountryOption(pick)?.name ?? null;
    footer = (
      <>
        {primary(pickName === null ? GET_PAID_COPY.pickCountry : GET_PAID_COPY.useCountry(pickName), useCountry, {
          disabled: pick === null || saveCountry.isPending,
          loading: saveCountry.isPending,
          testID: "get-paid-use-country",
        })}
        {quiet(GET_PAID_COPY.back, () => setStep("intro"), "get-paid-country-back")}
      </>
    );
  } else if (step === "terms") {
    body = (
      <View style={styles.gap} testID="get-paid-terms">
        <Text style={styles.h1} accessibilityRole="header">{GET_PAID_COPY.termsTitle}</Text>
        <Text style={styles.sub}>{GET_PAID_COPY.termsBody}</Text>
        <TermsCheckboxRow
          testID="get-paid-terms-row"
          checked={ticked}
          accepted={facts.terms}
          onToggle={() => setTicked((v) => !v)}
          label={GET_PAID_COPY.termsRow}
          acceptedLabel={GET_PAID_COPY.termsAccepted}
          readTermsLabel={GET_PAID_COPY.readTerms}
          onReadTerms={() => void Linking.openURL(ORGANISER_TERMS_URL)}
        />
        {termsError !== null ? <Text style={styles.error} accessibilityRole="alert">{termsError}</Text> : null}
      </View>
    );
    const ready = ticked || facts.terms;
    footer = primary(facts.terms ? GET_PAID_COPY.continue : ready ? GET_PAID_COPY.agreeContinue : GET_PAID_COPY.termsHint, () => void agree(), {
      disabled: !ready,
      loading: accept.isPending,
      testID: "get-paid-agree",
    });
  } else if (step === "bank") {
    if (isNg) {
      body = (
        <View style={styles.gap} testID="get-paid-bank-ng">
          <Text style={styles.h1} accessibilityRole="header">{mode === "change" ? GET_PAID_COPY.bankTitleChange : GET_PAID_COPY.bankTitleNg}</Text>
          <Text style={styles.sub}>{GET_PAID_COPY.bankBodyNg}</Text>
          {/* D2 — terms were taken at step 2 (or are on record): no second ask. */}
          <BrandPaystackOnboardView
            brandId={brandId}
            brandName={brandName}
            mode={mode === "change" ? "update" : "create"}
            hideIntro
            termsHandledByParent={facts.terms || mode === "change"}
            onConnected={() => {
              void checklistQuery.refetch();
              setStep("done");
            }}
          />
        </View>
      );
    } else {
      body = (
        <View style={styles.gap} testID="get-paid-bank-secure">
          <Text style={styles.h1} accessibilityRole="header">{GET_PAID_COPY.secureTitle}</Text>
          <Text style={styles.sub}>{GET_PAID_COPY.secureBody}</Text>
        </View>
      );
      footer = primary(GET_PAID_COPY.secureCta, openSecureSetup, { testID: "get-paid-secure-setup" });
    }
  } else {
    body = (
      <View style={styles.gap} testID="get-paid-intro">
        <Text style={styles.h1} accessibilityRole="header">{GET_PAID_COPY.title(brandName)}</Text>
        <Text style={styles.sub}>{GET_PAID_COPY.intro}</Text>
        <NeedRow title={GET_PAID_COPY.needId} body={GET_PAID_COPY.needIdBody(isNg)} />
        <NeedRow title={GET_PAID_COPY.needBank} body={GET_PAID_COPY.needBankBody(country)} />
        <NeedRow title={GET_PAID_COPY.needTime} body={GET_PAID_COPY.needTimeBody} />
        <Text style={styles.label}>{GET_PAID_COPY.countryLabel}</Text>
        <View style={styles.countryRow} testID="get-paid-country-row">
          <View style={styles.flex}>
            <Text style={styles.countryName}>{option !== null ? `${flagEmoji(option.country)} ${option.name}` : GET_PAID_COPY.noCountry}</Text>
            {option !== null ? <Text style={styles.caption}>{GET_PAID_COPY.paidIn(facts.currency ?? option.currency)}</Text> : null}
          </View>
          {!countryLocked ? (
            <Button
              label={option === null ? GET_PAID_COPY.choose : GET_PAID_COPY.change}
              onPress={() => setStep("country")}
              variant="ghost"
              size="sm"
              testID="get-paid-change-country"
              accessibilityLabel={option === null ? GET_PAID_COPY.choose : `${GET_PAID_COPY.change} ${GET_PAID_COPY.countryLabel.toLowerCase()}`}
            />
          ) : null}
        </View>
        {/* The lock rule, said up front — before it locks. */}
        <Text style={styles.caption} testID={countryLocked ? "get-paid-country-locked" : "get-paid-country-open"}>
          {countryLocked ? GET_PAID_COPY.lockLocked : GET_PAID_COPY.lockOpen}
        </Text>
        {countryLocked ? (
          <Button label={GET_PAID_COPY.contactSupport} onPress={() => void Linking.openURL(SUPPORT_MAILTO)} variant="ghost" size="sm" testID="get-paid-support" />
        ) : null}
      </View>
    );
    footer = (
      <>
        {primary(GET_PAID_COPY.continue, afterIntro, { disabled: country === null, testID: "get-paid-continue" })}
        {quiet(GET_PAID_COPY.notNow, onClose, "get-paid-not-now")}
      </>
    );
  }

  return (
    <Sheet visible={visible} onClose={onClose} snapPoint={0.85} testID="get-paid-sheet">
      {step === "bank" && isNg && !notOwner && facts !== null ? (
        // The bank form carries its own Connect button; its fields scroll
        // clear of the keyboard (SmartScrollView), footer padding included.
        <ScrollView
          testID="get-paid-scroll"
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={[styles.ngScroll, footerPad]}
        >
          {body}
        </ScrollView>
      ) : (
        <SheetScrollLayout
          testID="get-paid-scroll"
          keyboardAware={step === "country"}
          footer={footer === null ? undefined : <View style={[styles.footer, footerPad]}>{footer}</View>}
        >
          {body}
        </SheetScrollLayout>
      )}
      {country !== null && confirmTo !== null ? (
        <LazyChangeBankCountrySheet
          visible
          from={country}
          to={confirmTo}
          change={async (to) => {
            const { changeBrandPayoutCountry } = await import("../../services/brandSetupService");
            return changeBrandPayoutCountry(brandId, to);
          }}
          onClose={() => {
            setConfirmTo(null);
            setPick(country);
          }}
          onRefused={() => {
            setConfirmTo(null);
            setPick(country);
            void changeQuery.refetch();
          }}
          onDone={() => {
            setConfirmTo(null);
            void checklistQuery.refetch();
            void changeQuery.refetch();
            setStep("intro");
          }}
          onSupport={() => void Linking.openURL(SUPPORT_MAILTO)}
        />
      ) : null}
    </Sheet>
  );
};

const NeedRow: React.FC<{ title: string; body: string }> = ({ title, body }) => (
  <View style={styles.need}>
    <View style={styles.needDot} />
    <View style={styles.flex}>
      <Text style={styles.needTitle}>{title}</Text>
      <Text style={styles.caption}>{body}</Text>
    </View>
  </View>
);

const styles = StyleSheet.create({
  gap: { gap: space[3] },
  flex: { flex: 1, minWidth: 0 },
  center: { textAlign: "center" },
  loading: { alignItems: "center", gap: space[3], paddingVertical: space[8] },
  h1: { fontSize: type.h1.fontSize, lineHeight: type.h1.lineHeight, fontWeight: type.h1.fontWeight, color: color.text1 },
  sub: { fontSize: type.body.fontSize, lineHeight: type.body.lineHeight, color: color.text2 },
  label: { marginTop: space[2], fontSize: type.caption.fontSize, lineHeight: type.caption.lineHeight, fontWeight: "700", letterSpacing: 1.2, color: color.text3 },
  caption: { fontSize: type.small.fontSize, lineHeight: type.small.lineHeight, color: color.text2 },
  error: { fontSize: type.small.fontSize, lineHeight: type.small.lineHeight, color: color.errorText },
  need: { flexDirection: "row", gap: space[3], alignItems: "flex-start", paddingVertical: space[1] },
  needDot: { width: 8, height: 8, marginTop: 7, borderRadius: radius.full, backgroundColor: color.text2 },
  needTitle: { fontSize: type.body.fontSize, lineHeight: type.body.lineHeight, fontWeight: "700", color: color.text1 },
  countryRow: {
    minHeight: 56,
    flexDirection: "row",
    alignItems: "center",
    gap: space[2],
    paddingHorizontal: space[4],
    paddingVertical: space[2],
    borderRadius: radius.md,
    backgroundColor: color.fill.inset,
  },
  countryName: { fontSize: type.body.fontSize, lineHeight: type.body.lineHeight, fontWeight: "700", color: color.text1 },
  reviewPill: { alignSelf: "center", borderRadius: radius.full, paddingHorizontal: space[3], paddingVertical: space[1], backgroundColor: color.warningTint },
  reviewText: { fontSize: type.small.fontSize, lineHeight: type.small.lineHeight, fontWeight: "700", color: color.warningText },
  footer: { gap: space[2], paddingTop: space[2] },
  ngScroll: { paddingHorizontal: space[5], paddingTop: space[2], gap: space[3] },
});

export default GetPaidSheet;
