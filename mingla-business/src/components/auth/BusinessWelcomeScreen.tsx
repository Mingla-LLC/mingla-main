/**
 * The Host sign-in and sign-up screen (#4764 Phase 1 redesign).
 *
 * Today's design kept: the welcome video with the line on it, and the choices
 * on a solid surface with the Mingla Host logo. One layout that adapts to the
 * window (welcome/welcomeLayout.ts), light and dark (hooks/useHostTheme.ts),
 * and one notice for every failure on every platform (no native Alert).
 *
 * This file is the frame: video, veil, surface, keyboard room, Android back
 * and web history. The steps live in ./welcome.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AccessibilityInfo,
  Animated,
  BackHandler,
  Keyboard,
  Platform,
  StatusBar,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from "react-native";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import * as WebBrowser from "expo-web-browser";

import { space } from "../../constants/designSystem";
import { useHostTheme } from "../../hooks/useHostTheme";
import { describeReportedError } from "../../utils/paidPublishGuards";
import { vs } from "../../utils/responsive";
import { ScrollView } from "../../wrappers/SmartScrollView";
import { HostLogo } from "../ui/HostLogo";
// @ts-ignore -- Expo resolves the required .native/.web implementation per platform.
import { WelcomeVideoBackground } from "./WelcomeVideoBackground";
import { WelcomeChoices } from "./welcome/WelcomeChoices";
import { WelcomeCodeStep } from "./welcome/WelcomeCodeStep";
import { WelcomeEmailStep } from "./welcome/WelcomeEmailStep";
import { authT, noticeBodyText } from "./welcome/welcomeCopy";
import {
  popWelcomeStep,
  pushWelcomeStep,
  rememberWelcomeStep,
  restampWelcomeStep,
  rewindWelcomeSteps,
  stepFromHistoryState,
  takeReloadedWelcomeStep,
  welcomeStepDepth,
} from "./welcome/welcomeHistory";
import { holdSignedInRedirect, releaseAfterHistoryMove } from "./welcome/signedInRedirectHold";
import { pickWelcomeLayout } from "./welcome/welcomeLayout";
import { signInDoneBarDraws } from "./welcome/signInDoneBar";
import { takeOAuthReturn } from "./welcome/oauthReturn";
import { noticeForOAuthReturn, type WelcomeStep } from "./welcome/welcomeNotices";
import { WelcomeBack, WelcomeNoticeView } from "./welcome/WelcomeParts";
import { useWelcomeFlow, type WelcomeFlowHandlers } from "./welcome/useWelcomeFlow";

const TERMS_URL = "https://usemingla.com/terms-of-service";
const PRIVACY_URL = "https://usemingla.com/privacy-policy";
// The video and the line on it look the same in both themes (Seth, 7 Dec).
const WELCOME_VIDEO_VEIL = "rgba(0, 0, 0, 0.74)";
const ON_VIDEO_TEXT = "#ffffff";
const ON_VIDEO_SHADOW = "rgba(0, 0, 0, 0.45)";
/** The choices, fields and notices never grow wider than this. */
const CONTROL_MAX_WIDTH = 400;
/** Phones: the paper sheet's top corners (light theme). */
const SHEET_RADIUS = 28;
/** Upright tablets and open foldables: the video's share of the height. */
const TABLET_MEDIA_SHARE = 0.42;
const LOGO_WIDTH = 120;
const LOGO_WIDTH_COMPACT = 96;

export interface BusinessWelcomeScreenProps extends WelcomeFlowHandlers {
  /** When set, shows a back control on the first step (e.g. /auth). */
  onBack?: () => void;
}

export default function BusinessWelcomeScreen({
  onGoogleSignIn,
  onAppleSignIn,
  onEmailSignIn,
  onVerifyEmailOtp,
  onBack,
}: BusinessWelcomeScreenProps) {
  const insets = useSafeAreaInsets();
  const windowSize = useWindowDimensions();
  const layout = pickWelcomeLayout(windowSize);
  const theme = useHostTheme();
  // The step of the history entry we are on, as this screen knows it (the
  // router may rewrite history.state, so it is not the source of truth).
  const entryStep = useRef<WelcomeStep>("choices");
  const setEntryStep = useCallback((next: WelcomeStep): void => {
    entryStep.current = next;
    if (Platform.OS === "web") rememberWelcomeStep(next);
  }, []);
  // Set once the code is accepted: the screen is on its way out.
  const leaving = useRef(false);
  // F13 (PR review): while a code is being checked on web, the signed-in
  // redirect (/auth, /) waits; it goes only once the step entries are out of
  // history, so it replaces the first step's entry, never a step entry.
  const redirectHold = useRef<(() => void) | null>(null);
  const releaseRedirect = useCallback((): void => {
    const release = redirectHold.current;
    redirectHold.current = null;
    release?.();
  }, []);
  const handlers = useMemo(
    () => ({
      onGoogleSignIn,
      onAppleSignIn,
      onEmailSignIn,
      onVerifyEmailOtp: async (address: string, code: string) => {
        // Only step entries need taking out first; they exist on web only
        // (entryStep stays "choices", depth 0, on native).
        if (redirectHold.current === null && welcomeStepDepth(entryStep.current) > 0) {
          redirectHold.current = holdSignedInRedirect();
        }
        try {
          const result = await onVerifyEmailOtp(address, code);
          if (result.error) releaseRedirect();
          return result;
        } catch (error: unknown) {
          releaseRedirect();
          throw error;
        }
      },
      // F13: take the step entries back before the signed-in redirect, so
      // Back from home leaves instead of bouncing off them back to home.
      onCodeVerified: () => {
        if (Platform.OS !== "web") return;
        leaving.current = true;
        const moved = rewindWelcomeSteps(entryStep.current);
        setEntryStep("choices");
        const release = redirectHold.current;
        redirectHold.current = null;
        if (release === null) return;
        if (moved) releaseAfterHistoryMove(release);
        else release();
      },
    }),
    [onGoogleSignIn, onAppleSignIn, onEmailSignIn, onVerifyEmailOtp, releaseRedirect, setEntryStep],
  );
  // Never leave the redirect held behind an unmounted screen.
  useEffect(() => releaseRedirect, [releaseRedirect]);
  const flow = useWelcomeFlow(handlers);
  const { step, setNotice, showStep } = flow;
  // Memory rule feedback_keyboard_never_blocks_input — bottom room for the
  // soft keyboard on native so the field and its button stay above it.
  const [keyboardPad, setKeyboardPad] = useState(0);
  const fade = useRef(new Animated.Value(0)).current;

  // F6 (web): say once why a Google/Apple return came back without a session.
  useEffect(() => {
    if (Platform.OS !== "web") return;
    const value = takeOAuthReturn();
    const notice = noticeForOAuthReturn(value);
    if (notice === null) return;
    if (value === "failed") {
      // #4677: a failed return is reported, and the note carries its reference.
      const body = describeReportedError({
        cause: "oauth_return_failed",
        screen: "sign_in_oauth_return",
        fallback: noticeBodyText(notice.key),
        code: "oauth_return_failed",
      });
      setNotice({ ...notice, body });
    } else {
      setNotice(notice);
    }
  }, [setNotice]);

  useEffect(() => {
    let mounted = true;
    void AccessibilityInfo.isReduceMotionEnabled()
      .catch(() => false)
      .then((reduced) => {
        if (!mounted) return;
        if (reduced) fade.setValue(1);
        else Animated.timing(fade, { toValue: 1, duration: 300, useNativeDriver: true }).start();
      });
    return () => {
      mounted = false;
      fade.stopAnimation();
    };
  }, [fade]);

  // F13 (web): each forward step is a history entry, so browser Back steps
  // back through sign-in. popstate moves the screen to the entry's step.
  const previousStep = useRef<WelcomeStep>(step);
  const fromHistory = useRef(false);
  const showStepRef = useRef(showStep);
  showStepRef.current = showStep;
  useEffect(() => {
    if (Platform.OS !== "web" || typeof window === "undefined") return;
    // A reload on a step starts over at the first step, on the first step's
    // own entry (the email lived in memory).
    rewindWelcomeSteps(takeReloadedWelcomeStep());
    const onPop = (event: PopStateEvent): void => {
      if (leaving.current) return;
      const target = stepFromHistoryState(event.state);
      const shown = showStepRef.current(target);
      // Only a real step change consumes the flag (else the next forward
      // step would be mistaken for a history move and not pushed).
      if (shown !== previousStep.current) fromHistory.current = true;
      setEntryStep(shown);
      // After the router's own popstate handling has rewritten the entry:
      // put the entry's step back first, so this entry still leads there.
      setTimeout(() => {
        restampWelcomeStep(target);
        // Back while the code is being checked: stay, and add the entry back.
        if (shown === "code" && target !== "code") pushWelcomeStep("code");
        // Forward to the code step after the email changed (that code went
        // to another address): return to the email step's entry.
        else if (shown !== target) popWelcomeStep();
      }, 0);
    };
    window.addEventListener("popstate", onPop);
    return () => {
      window.removeEventListener("popstate", onPop);
      rememberWelcomeStep("choices");
    };
  }, [setEntryStep]);
  useEffect(() => {
    const from = previousStep.current;
    previousStep.current = step;
    if (Platform.OS !== "web" || from === step) return;
    if (fromHistory.current) {
      fromHistory.current = false;
      return;
    }
    const forward = (from === "choices" && step !== "choices") || (from === "email" && step === "code");
    if (forward) {
      pushWelcomeStep(step);
      setEntryStep(step);
    }
  }, [step, setEntryStep]);

  // One back for every step (F12): code → email → choices, then the route's
  // own back. On web it walks the history entries the steps added.
  const goBack = useCallback((): boolean => {
    // Nothing moves while the code is being checked.
    if (flow.verifying) return true;
    if (Platform.OS === "web" && entryStep.current !== "choices") {
      popWelcomeStep();
      return true;
    }
    if (flow.back()) return true;
    if (onBack) {
      onBack();
      return true;
    }
    return false;
  }, [flow, onBack]);

  // F8: Android back steps back, then leaves the app (returns false) instead
  // of being swallowed on the first step.
  useEffect(() => {
    const subscription = BackHandler.addEventListener("hardwareBackPress", goBack);
    return () => subscription.remove();
  }, [goBack]);

  useEffect(() => {
    if (Platform.OS === "web") return;
    // #4420 round-3 item 3 — iOS listens to the WILL events so the field and
    // its button ride up WITH the keyboard animation. Android keeps Did.
    const showEvent = Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow";
    const hideEvent = Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide";
    // orch-strict-grep-allow orch-0892 — sign-in owns its keyboard room (its scroll has the library off)
    const showSub = Keyboard.addListener(showEvent, (e) => {
      setKeyboardPad(e.endCoordinates.height);
    });
    // orch-strict-grep-allow orch-0892 — sign-in owns its keyboard room (its scroll has the library off)
    const hideSub = Keyboard.addListener(hideEvent, () => {
      setKeyboardPad(0);
    });
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, []);

  // With the keyboard open on the email or code step, show the end of the
  // form (the field, Send code / Resend, Change email) rather than the top:
  // the keyboard room grows the content, and that size change scrolls.
  const scrollRef = useRef<React.ElementRef<typeof ScrollView> | null>(null);
  const keepFormInView = useCallback(() => {
    if (keyboardPad > 0 && step !== "choices") scrollRef.current?.scrollToEnd({ animated: false });
  }, [keyboardPad, step]);

  const phone = layout.kind === "phone";
  const split = layout.kind === "wide" || layout.kind === "phoneLandscape";
  const tablet = layout.kind === "tabletPortrait";
  const mediaHeight = tablet ? Math.round(windowSize.height * TABLET_MEDIA_SHARE) : 0;
  // ORCH-1165: +42pt (KEYBOARD_TOOLBAR_HEIGHT) only with the keyboard open,
  // so the Done bar never covers the field or its button. Android sign-in
  // hides the bar (welcome/signInDoneBar), so it takes the keyboard alone.
  const keyboardRoomWithDoneBar = keyboardPad > 0 ? keyboardPad + 42 : 0;
  const bottomPad =
    Math.max(insets.bottom, vs(24)) + (signInDoneBarDraws(Platform.OS) ? keyboardRoomWithDoneBar : keyboardPad);
  const logoWidth = layout.compact ? LOGO_WIDTH_COMPACT : LOGO_WIDTH;

  const headline = (
    <Text
      style={[styles.headline, { fontSize: layout.headlineSize, lineHeight: Math.round(layout.headlineSize * 1.15) }]}
      accessibilityRole="header"
      testID="welcome-headline"
    >
      {authT("headline")}
    </Text>
  );

  const changeEmail = (): void => {
    if (Platform.OS === "web" && entryStep.current !== "choices") popWelcomeStep();
    else flow.changeEmail();
  };

  const stepContent = (
    <View style={styles.column}>
      {/* Send a new code clears this note as it starts; the code step shows the send. */}
      <WelcomeNoticeView notice={flow.notice} theme={theme} onAction={() => void flow.sendNewCode()} />
      {step === "choices" ? (
        <WelcomeChoices
          platform={Platform.OS}
          theme={theme}
          busy={flow.providerBusy}
          onProvider={(kind) => void flow.signInWith(kind)}
          onEmail={flow.startEmail}
          onTerms={() => void WebBrowser.openBrowserAsync(TERMS_URL)}
          onPrivacy={() => void WebBrowser.openBrowserAsync(PRIVACY_URL)}
        />
      ) : step === "email" ? (
        <WelcomeEmailStep
          theme={theme}
          email={flow.email}
          sendable={flow.emailSendable}
          showHint={flow.emailHint}
          sending={flow.sending}
          onChange={flow.setEmail}
          onBlur={flow.blurEmail}
          onSend={() => void flow.sendCode()}
        />
      ) : (
        <WelcomeCodeStep
          theme={theme}
          email={flow.email}
          code={flow.code}
          verifying={flow.verifying}
          sending={flow.sending}
          resendSecondsLeft={flow.resendSecondsLeft}
          onChange={flow.setCode}
          onResend={() => void flow.resendCode()}
          onChangeEmail={changeEmail}
        />
      )}
    </View>
  );

  const showBack = !flow.verifying && (step !== "choices" || onBack !== undefined);
  const back = (onVideo: boolean) =>
    showBack ? (
      <View style={styles.backRow}>
        <WelcomeBack onPress={() => void goBack()} color={onVideo ? ON_VIDEO_TEXT : theme.text1} />
      </View>
    ) : null;

  const content = phone ? (
    <>
      <View style={[styles.phoneTop, layout.compact && styles.phoneTopCompact]}>
        {back(true)}
        <View style={styles.phoneBrand}>
          <HostLogo width={logoWidth} testID="welcome-logo" />
          {step === "choices" ? headline : null}
        </View>
      </View>
      <View
        style={[
          styles.sheet,
          // Light: the choices sit on a paper sheet rising over the video.
          theme.scheme === "light" && {
            backgroundColor: theme.canvas,
            borderTopLeftRadius: SHEET_RADIUS,
            borderTopRightRadius: SHEET_RADIUS,
          },
          { paddingBottom: bottomPad },
        ]}
        testID="welcome-sheet"
      >
        {stepContent}
      </View>
    </>
  ) : (
    <View
      style={[
        styles.panelBody,
        layout.compact && styles.panelBodyCompact,
        // The back arrow sits above the scroll (panelBack), which keeps this top room.
        showBack && styles.panelBodyUnderBack,
        { paddingBottom: bottomPad },
      ]}
      testID="welcome-panel-body"
    >
      <View style={styles.panelCentre}>
        <HostLogo width={logoWidth} testID="welcome-logo" />
        {stepContent}
      </View>
    </View>
  );

  return (
    <View style={[styles.root, { backgroundColor: theme.canvas }]}>
      <View
        pointerEvents="none"
        style={
          split
            ? [styles.mediaPane, { right: layout.panelWidth, bottom: 0 }]
            : tablet
              ? [styles.mediaPane, { right: 0, height: mediaHeight }]
              : StyleSheet.absoluteFill
        }
      >
        <WelcomeVideoBackground />
        <View pointerEvents="none" style={styles.videoVeil} />
        {phone ? null : <View style={styles.mediaHeadline}>{headline}</View>}
      </View>
      <SafeAreaView
        style={
          split
            ? [styles.panel, { width: layout.panelWidth, backgroundColor: theme.canvas, borderLeftColor: theme.line }]
            : tablet
              ? [styles.panel, styles.panelBelow, { top: mediaHeight, backgroundColor: theme.canvas }]
              : styles.fill
        }
        edges={phone ? ["top", "left", "right"] : split ? ["top", "right"] : ["left", "right"]}
      >
        <StatusBar barStyle={phone ? "light-content" : theme.statusBar} backgroundColor="transparent" translucent />
        <Animated.View style={[styles.fill, { opacity: fade }]}>
          {/* iPad portrait (Seth, 7653065561): with the keyboard up the form
              scrolls to its end, so a back arrow inside the scroll left the
              screen. In the panel layouts it stays pinned above the scroll. */}
          {!phone && showBack ? (
            <View style={[styles.panelBack, layout.compact && styles.panelBackCompact]} testID="welcome-panel-back">
              {back(false)}
            </View>
          ) : null}
          {/* Every step scrolls when the window is too short for it (a long
              notice, a short window, the phone keyboard). The keyboard room is
              keyboardPad alone: the scroll's own keyboard handling is off on
              native so the two never add up. */}
          <ScrollView
            ref={scrollRef}
            onContentSizeChange={keepFormInView}
            style={styles.fill}
            contentContainerStyle={styles.grow}
            bounces={false}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            // Native: the keyboard-aware scroll's own keyboard padding stays off.
            {...(Platform.OS === "web" ? null : { enabled: false })}
            testID="welcome-scroll"
          >
            {content}
          </ScrollView>
        </Animated.View>
      </SafeAreaView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  fill: { flex: 1 },
  grow: { flexGrow: 1 },
  mediaPane: {
    position: "absolute",
    top: 0,
    left: 0,
    overflow: "hidden",
  },
  videoVeil: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: WELCOME_VIDEO_VEIL,
  },
  mediaHeadline: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: space[8],
  },
  headline: {
    color: ON_VIDEO_TEXT,
    fontWeight: "700",
    textAlign: "center",
    maxWidth: 560,
    textShadowColor: ON_VIDEO_SHADOW,
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 2,
  },
  panel: {
    position: "absolute",
    top: 0,
    bottom: 0,
    right: 0,
    borderLeftWidth: StyleSheet.hairlineWidth,
  },
  panelBelow: { left: 0, borderLeftWidth: 0 },
  phoneTop: { flexGrow: 1, minHeight: 200, paddingHorizontal: space[6] },
  phoneTopCompact: { minHeight: 150 },
  phoneBrand: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: space[4],
    paddingVertical: space[4],
  },
  backRow: { minHeight: 44, justifyContent: "center", alignSelf: "stretch" },
  sheet: { paddingTop: space[6], paddingHorizontal: space[6] },
  panelBody: { flexGrow: 1, paddingHorizontal: space[8], paddingTop: space[4] },
  panelBodyCompact: { paddingHorizontal: space[6], paddingTop: space[2] },
  panelBodyUnderBack: { paddingTop: 0 },
  panelBack: { paddingHorizontal: space[8], paddingTop: space[4] },
  panelBackCompact: { paddingHorizontal: space[6], paddingTop: space[2] },
  panelCentre: {
    flexGrow: 1,
    justifyContent: "center",
    alignItems: "center",
    gap: space[6],
    paddingVertical: space[4],
  },
  column: { width: "100%", maxWidth: CONTROL_MAX_WIDTH, gap: space[4], alignSelf: "center" },
});
