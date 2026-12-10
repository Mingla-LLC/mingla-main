#!/usr/bin/env node
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const rel = {
  explorerOwner: "app-mobile/src/components/signIn/WelcomeScreen.tsx",
  explorerBackground: "app-mobile/src/components/signIn/WelcomeVideoBackground.tsx",
  hostOwner: "mingla-business/src/components/auth/BusinessWelcomeScreen.tsx",
  hostNative: "mingla-business/src/components/auth/WelcomeVideoBackground.native.tsx",
  hostWeb: "mingla-business/src/components/auth/WelcomeVideoBackground.web.tsx",
  // #4764 Phase 1: the Host screen is now a frame plus step files; the logo,
  // the button order and the dark-theme button colours moved into these.
  hostLogo: "mingla-business/src/components/ui/HostLogo.tsx",
  hostChoices: "mingla-business/src/components/auth/welcome/WelcomeChoices.tsx",
  hostTheme: "mingla-business/src/hooks/useHostTheme.ts",
  hostCopy: "mingla-business/src/i18n/locales/en/auth.json",
};
const assets = {
  explorerPortraitVideo: ["app-mobile/assets/welcome/mingla-welcome-portrait.mp4", "7de5bbf7fe5b67200e446c6fd3bfe3749d67d13f5bb64c0298fc12547f2a24eb"],
  explorerPortraitPoster: ["app-mobile/assets/welcome/mingla-welcome-portrait-poster.jpg", "27d1c1b4df8e690d16805909a0db458d6f7813c19a474eb164f6bfb23a4202c0"],
  hostPortraitVideo: ["mingla-business/assets/welcome/mingla-welcome-portrait.mp4", "7de5bbf7fe5b67200e446c6fd3bfe3749d67d13f5bb64c0298fc12547f2a24eb"],
  hostPortraitPoster: ["mingla-business/assets/welcome/mingla-welcome-portrait-poster.jpg", "27d1c1b4df8e690d16805909a0db458d6f7813c19a474eb164f6bfb23a4202c0"],
  hostLandscapeVideo: ["mingla-business/assets/welcome/mingla-welcome-landscape.mp4", "0fd10d4d76b3da429f6a37f5ded97a63a826bee307f0c553796b6a4284aded02"],
  hostLandscapePoster: ["mingla-business/assets/welcome/mingla-welcome-landscape-poster.jpg", "af81e22dae69e51e52adff1a60e97a9bf22c582cc84049728aa36bba01da47bf"],
  hostWebWordmark: ["mingla-business/public/brand/mingla-wordmark.png", "561de62de16d9a3cc9fd839cf38ddd233ddc53408c0c3ea34d228a9cc2d354c4"],
};

const stripComments = (source) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1");
const sha256 = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");
const requireNeedles = (source, needles, label) => {
  for (const needle of needles) {
    assert.ok(source.includes(needle), `${label}: missing ${needle}`);
  }
};
const forbidNeedles = (source, needles, label) => {
  for (const needle of needles) {
    assert.ok(!source.includes(needle), `${label}: forbidden ${needle}`);
  }
};
const requireStyleNeedles = (source, styleName, needles, label) => {
  const match = source.match(new RegExp(`${styleName}:\\s*\\{([\\s\\S]*?)\\n\\s*\\},`));
  assert.ok(match, `${label}: missing style ${styleName}`);
  requireNeedles(match[1], needles, `${label} ${styleName}`);
};

function readLive() {
  return {
    source: Object.fromEntries(
      Object.entries(rel).map(([key, file]) => [
        key,
        stripComments(fs.readFileSync(path.join(repoRoot, file), "utf8")),
      ]),
    ),
    assetBytes: Object.fromEntries(
      Object.entries(assets).map(([key, [file]]) => [key, fs.readFileSync(path.join(repoRoot, file))]),
    ),
  };
}

export function checkContract(fixture) {
  const s = fixture.source;
  for (const [key, [, expectedHash]] of Object.entries(assets)) {
    assert.equal(sha256(fixture.assetBytes[key]), expectedHash, `asset hash: ${key}`);
  }

  requireNeedles(s.explorerOwner, [
    'const WELCOME_TAGLINE = "Places, plans, and experiences\\nworth showing up for"',
    '"Places, plans, and experiences worth showing up for"',
    "MINGLA_WORDMARK",
    'accessibilityLabel="Mingla"',
    'justifyContent: "space-evenly"',
    "styles.logoContainer",
    "styles.tagline",
    "styles.authGroup",
    'backgroundColor: WELCOME_VIDEO_VEIL',
    'const WELCOME_VIDEO_VEIL = "rgba(0, 0, 0, 0.74)"',
    "const WELCOME_LOGO_PILL_WIDTH = 140",
    "const WELCOME_LOGO_PILL_HEIGHT = 54",
    "const WELCOME_WORDMARK_WIDTH = 108",
    'backgroundColor: "#ffffff"',
    'barStyle="light-content"',
    'color: "#ffffff"',
    'textShadowColor: "rgba(0, 0, 0, 0.45)"',
    '<AppleLogo size={22} color="#111827" />',
    "Math.max(insets.bottom, WELCOME_CONTENT_GUTTER)",
    "<WelcomeVideoBackground />",
    'accessibilityLabel={t(\'auth:welcome.continue_with_google\')}',
    'accessibilityLabel={t(\'auth:welcome.continue_with_apple\')}',
    "LEGAL_URLS.termsOfService",
    "LEGAL_URLS.privacyPolicy",
  ], "explorer owner");
  forbidNeedles(s.explorerOwner, ["LinearGradient", "HEADLINE_WORDS", "Dates,", "headlineAccent"], "explorer owner");
  requireStyleNeedles(s.explorerOwner, "logoContainer", ['backgroundColor: "#ffffff"', "borderRadius: 999"], "explorer owner");
  requireStyleNeedles(s.explorerOwner, "tagline", ['color: "#ffffff"', 'textShadowColor: "rgba(0, 0, 0, 0.45)"'], "explorer owner");
  requireStyleNeedles(s.explorerOwner, "appleButton", ['backgroundColor: "#ffffff"'], "explorer owner");
  requireStyleNeedles(s.explorerOwner, "appleButtonText", ["color: colors.text.primary"], "explorer owner");
  requireStyleNeedles(s.explorerOwner, "googleButton", ["backgroundColor: colors.background.primary"], "explorer owner");
  requireStyleNeedles(s.explorerOwner, "termsText", ['color: "#ffffff"', 'textShadowColor: "rgba(0, 0, 0, 0.45)"'], "explorer owner");

  // #4764 Phase 1: the Host sign-in screen was redesigned on purpose (issue
  // #4764 build contract §3 / F12, and Seth's light/dark decision). It now
  // shows the Mingla Host logo (HostLogo) on every step instead of the white
  // Mingla wordmark pill, its words come from en/auth.json, and the button
  // order and colours live in the step file and theme tokens. What still
  // holds is pinned as before: the video, the 0.74 veil, white on-video text
  // with its shadow, the layer order and the keyboard offset.
  requireNeedles(s.hostCopy, [
    '"headline": "Great places and experiences deserve to be discovered."',
    '"apple": "Continue with Apple"',
    '"google": "Continue with Google"',
    '"email": "Continue with email"',
    '"logo": "Mingla Host"',
  ], "host copy");
  requireNeedles(s.hostOwner, [
    'import { HostLogo } from "../ui/HostLogo"',
    '{authT("headline")}',
    'const WELCOME_VIDEO_VEIL = "rgba(0, 0, 0, 0.74)"',
    'const ON_VIDEO_TEXT = "#ffffff"',
    'const ON_VIDEO_SHADOW = "rgba(0, 0, 0, 0.45)"',
    'barStyle={phone ? "light-content" : theme.statusBar}',
    "<WelcomeVideoBackground />",
    "<WelcomeChoices",
    "platform={Platform.OS}",
    "<WelcomeEmailStep",
    "<WelcomeCodeStep",
    "keyboardPad > 0 ? keyboardPad + 42 : 0",
    'const TERMS_URL = "https://usemingla.com/terms-of-service"',
    'const PRIVACY_URL = "https://usemingla.com/privacy-policy"',
  ], "host owner");
  // #4764 Phase 1: the logo is the Host logo, drawn only through HostLogo; the
  // Mingla wordmark (and any second copy of the Host logo source) is gone.
  forbidNeedles(s.hostOwner, [
    "Image.resolveAssetSource",
    "MINGLA_WORDMARK",
    "mingla-wordmark",
    "MINGLA_BUSINESS_LOGO",
    "mingla-business-logo",
    "@mingla/brand-assets",
    "Alert.alert",
    "HEADLINE_WORDS",
    "List experiences",
    "LinearGradient",
  ], "host owner");
  // #4764 Phase 1: one logo per layout branch (phone and panel), each drawn
  // unconditionally — never inside a step conditional — so it shows on every
  // step (choices, email and code).
  const hostLogoLines = s.hostOwner.split("\n").filter((line) => line.includes("<HostLogo"));
  assert.equal(hostLogoLines.length, 2, "host owner: HostLogo must render in both layout branches");
  for (const line of hostLogoLines) {
    assert.match(line, /^\s*<HostLogo width=\{logoWidth\} testID="welcome-logo" \/>\s*$/, "host owner: HostLogo must render on every step");
  }
  // Each logo is the first child of its brand container, so no step
  // conditional can sit between the container and the logo.
  assert.match(s.hostOwner, /<View style=\{styles\.phoneBrand\}>\s*\n\s*<HostLogo /, "host owner: phone logo must be the brand row's first child");
  assert.match(s.hostOwner, /<View style=\{styles\.panelCentre\}>\s*\n\s*<HostLogo /, "host owner: panel logo must be the panel's first child");
  requireStyleNeedles(s.hostOwner, "videoVeil", ["backgroundColor: WELCOME_VIDEO_VEIL"], "host owner");
  requireStyleNeedles(s.hostOwner, "headline", ["color: ON_VIDEO_TEXT", "textShadowColor: ON_VIDEO_SHADOW"], "host owner");
  requireNeedles(s.hostLogo, [
    'import { MINGLA_BUSINESS_LOGO } from "@mingla/brand-assets"',
    'const LOGO_WEB_SOURCE = { uri: "/brand/mingla-business-logo.svg" }',
    "source={useWeb ? LOGO_WEB_SOURCE : MINGLA_BUSINESS_LOGO}",
    'accessibilityLabel="Mingla Host"',
  ], "host logo");
  forbidNeedles(s.hostLogo, ["MINGLA_WORDMARK"], "host logo");
  // #4764 Phase 1 (F7): the white (primary) button is the first choice —
  // Apple on iPhone and web, Google on Android, which has no Apple button.
  requireNeedles(s.hostChoices, [
    'platform === "android" ? ["google", "email"] : ["apple", "google", "email"]',
    "const order = choiceOrderFor(platform)",
    'const variant = index === 0 ? "primary" : "secondary"',
    "<AppleLogo size={22} color={ink} />",
    'label={authT("choices.email")}',
  ], "host choices");
  // #4764 Phase 1: on the dark theme (phones today) the primary button keeps
  // the old Apple look — white fill, ink text; the others stay the Graphite
  // Glass control material with light text (#4420).
  const darkTheme = s.hostTheme.match(/export const DARK_THEME: HostTheme = \{([\s\S]*?)\n\};/);
  assert.ok(darkTheme, "host theme: missing DARK_THEME");
  requireNeedles(darkTheme[1], [
    "primaryFill: color.paper",
    "primaryText: color.ink",
    "secondaryFill: materials.control.glassFill",
    "secondaryBorder: edge.control.borderColor",
    "secondaryText: color.text1",
  ], "host dark theme");

  const backgroundCommon = [
    "useVideoPlayer(null",
    ".loop = true",
    ".muted = true",
    ".replaceAsync(",
    ".play()",
    ".pause()",
    'addListener("statusChange"',
    'status === "error"',
    "onFirstFrameRender={revealVideo}",
    'contentFit="cover"',
    'nativeControls={false}',
    "AppState.addEventListener",
    '"reduceMotionChanged"',
    "subscription.remove()",
    "console.warn(",
    'pointerEvents="none"',
    'importantForAccessibility="no-hide-descendants"',
    'accessible={false}',
  ];
  const nativeLifecycle = [
    "const shouldRenderVideo = reduceMotion === false && isActive && !failed",
    "{shouldRenderVideo ? (",
  ];
  requireNeedles(s.explorerBackground, [...backgroundCommon, ...nativeLifecycle, "PORTRAIT_VIDEO", "PORTRAIT_POSTER", '"textureView"', "eligibleRef.current = reduceMotion === false && isActive && !failed", "!eligibleRef.current"], "explorer background");
  requireNeedles(s.hostNative, [...backgroundCommon, ...nativeLifecycle, "PORTRAIT_VIDEO", "PORTRAIT_POSTER", '"textureView"', "eligibleRef.current = reduceMotion === false && isActive && !failed", "!eligibleRef.current"], "host native background");
  // #4764 Phase 1 (F10): web now plays the upright (portrait) cut when the
  // window is taller than wide, and the landscape cut otherwise, so both
  // sources must be present and chosen from the CSS orientation query.
  requireNeedles(s.hostWeb, [
    'require("../../../assets/welcome/mingla-welcome-portrait.mp4")',
    'require("../../../assets/welcome/mingla-welcome-portrait-poster.jpg")',
    'require("../../../assets/welcome/mingla-welcome-landscape.mp4")',
    'require("../../../assets/welcome/mingla-welcome-landscape-poster.jpg")',
    'const UPRIGHT_QUERY = "(orientation: portrait)"',
    "window.matchMedia(UPRIGHT_QUERY)",
    "const video = upright ? PORTRAIT_VIDEO : LANDSCAPE_VIDEO",
    "const poster = upright ? PORTRAIT_POSTER : LANDSCAPE_POSTER",
    "player.replaceAsync(video)",
    "<Image source={poster}",
    "loadedRef.current === video",
  ], "host web orientation");
  requireNeedles(s.hostWeb, [...backgroundCommon, "LANDSCAPE_VIDEO", "LANDSCAPE_POSTER", "PORTRAIT_VIDEO", "PORTRAIT_POSTER", "saveData", "matchMedia", "onConnectionChange", "playsInline", "eligibleRef.current = !reduceMotion && !saveData && isActive && !failed", "!eligibleRef.current"], "host web background");
  requireNeedles(s.hostWeb, ['const MEDIA_FILL_STYLE = { width: "100%", height: "100%" } as const'], "host web background");
  assert.equal(
    s.hostWeb.split("style={[StyleSheet.absoluteFill, MEDIA_FILL_STYLE]}").length - 1,
    2,
    "host web background: poster and video must both fill their parent",
  );
  const hostWebReveal = s.hostWeb.match(
    /const revealVideo = useCallback\(\(\) => \{([\s\S]*?)\n\s*\}, \[([^\]]*)\]\);/,
  );
  assert.ok(hostWebReveal, "host web background: missing stable revealVideo callback");
  requireNeedles(hostWebReveal[1], ["if (!eligibleRef.current) return;"], "host web reveal callback");
  assert.equal(hostWebReveal[2].trim(), "opacity", "host web reveal callback must not capture eligibility state");
  forbidNeedles(s.explorerBackground, ["landscape"], "explorer background orientation");
  forbidNeedles(s.hostNative, ["landscape"], "host native orientation");
  forbidNeedles(s.hostOwner, ["mingla-welcome-portrait", "mingla-welcome-landscape"], "host owner orientation isolation");

  for (const key of ["explorerBackground", "hostNative", "hostWeb"]) {
    const posterIndex = s[key].indexOf("<Image");
    const videoIndex = s[key].indexOf("<VideoView");
    assert.ok(posterIndex >= 0 && videoIndex > posterIndex, `${key}: poster must precede video`);
  }
  const explorerBackgroundIndex = s.explorerOwner.indexOf("<WelcomeVideoBackground />");
  const explorerVeilIndex = s.explorerOwner.indexOf('style={styles.videoVeil}');
  const explorerUiIndex = s.explorerOwner.indexOf("<SafeAreaView");
  assert.ok(explorerBackgroundIndex < explorerVeilIndex && explorerVeilIndex < explorerUiIndex, "explorer layer order");
  const hostBackgroundIndex = s.hostOwner.indexOf("<WelcomeVideoBackground />");
  const hostVeilIndex = s.hostOwner.indexOf('style={styles.videoVeil}');
  const hostUiIndex = s.hostOwner.indexOf("<SafeAreaView");
  assert.ok(hostBackgroundIndex < hostVeilIndex && hostVeilIndex < hostUiIndex, "host layer order");
}

function expectMutationToFail(base, mutate, label) {
  const fixture = {
    source: { ...base.source },
    assetBytes: { ...base.assetBytes },
  };
  mutate(fixture);
  assert.throws(() => checkContract(fixture), undefined, label);
}

function selfTest() {
  const good = readLive();
  checkContract(good);
  expectMutationToFail(good, (x) => { x.source.explorerOwner = x.source.explorerOwner.replace("Places, plans, and experiences\\nworth showing up for", "Dates and hangouts"); }, "copy/gradient family");
  // #4764 Phase 1: the logo family now guards the Host logo (HostLogo) on
  // every step; going back to the Mingla wordmark, or showing the logo on the
  // first step only, must fail.
  expectMutationToFail(good, (x) => { x.source.hostOwner = x.source.hostOwner.replace('<HostLogo width={logoWidth} testID="welcome-logo" />', '<Image source={MINGLA_WORDMARK} accessibilityLabel="Mingla" />'); }, "logo family");
  expectMutationToFail(good, (x) => { x.source.hostOwner = `import { MINGLA_WORDMARK } from "@mingla/brand-assets";\n${x.source.hostOwner}`; }, "logo family (wordmark import)");
  expectMutationToFail(good, (x) => { x.source.hostOwner = x.source.hostOwner.replace(/(<View style=\{styles\.phoneBrand\}>\s*\n)(\s*)(<HostLogo [^\n]*)/, '$1$2{step === "choices" ? (\n$2$3\n$2) : null}'); }, "logo on every step family");
  expectMutationToFail(good, (x) => { x.source.hostLogo = x.source.hostLogo.replace('"/brand/mingla-business-logo.svg"', '"/brand/mingla-wordmark.png"'); }, "host logo web source family");
  // #4764 Phase 1: the white primary button is a theme token now (dark
  // theme: paper fill, ink text), not an appleButton style.
  expectMutationToFail(good, (x) => { x.source.hostTheme = x.source.hostTheme.replace(/(DARK_THEME: HostTheme = \{[\s\S]*?)primaryFill: color\.paper/, "$1primaryFill: color.card"); }, "capsule/button contrast family");
  expectMutationToFail(good, (x) => { x.source.hostChoices = x.source.hostChoices.replace('platform === "android" ? ["google", "email"] : ["apple", "google", "email"]', 'platform === "android" ? ["email", "google"] : ["google", "apple", "email"]'); }, "button order family");
  expectMutationToFail(good, (x) => { x.source.hostNative = x.source.hostNative.replace(/portrait/g, "landscape"); }, "orientation family");
  // #4764 Phase 1 (F10): web must keep both cuts and pick by orientation.
  expectMutationToFail(good, (x) => { x.source.hostWeb = x.source.hostWeb.replace("const video = upright ? PORTRAIT_VIDEO : LANDSCAPE_VIDEO", "const video = LANDSCAPE_VIDEO"); }, "web upright video family");
  expectMutationToFail(good, (x) => { x.source.hostWeb = x.source.hostWeb.replace(/portrait/g, "landscape"); }, "web orientation family");
  // #4764 Phase 1: the dark Google/email button text is the secondaryText token.
  expectMutationToFail(good, (x) => { x.source.hostTheme = x.source.hostTheme.replace(/(DARK_THEME: HostTheme = \{[\s\S]*?)secondaryText: color\.text1/, "$1secondaryText: color.ink"); }, "dark button text legibility family");
  expectMutationToFail(good, (x) => { x.source.hostOwner = x.source.hostOwner.replace("color: ON_VIDEO_TEXT", "color: theme.text1"); }, "on-video text legibility family");
  expectMutationToFail(good, (x) => { x.source.hostOwner = x.source.hostOwner.replace("keyboardPad > 0 ? keyboardPad + 42 : 0", "keyboardPad"); }, "keyboard offset family");
  expectMutationToFail(good, (x) => { x.source.hostOwner = x.source.hostOwner.replace(/(\s*)<WelcomeVideoBackground \/>(\s*)(<View pointerEvents="none" style=\{styles\.videoVeil\} \/>)/, "$1$3$2<WelcomeVideoBackground />"); }, "layer order family");
  expectMutationToFail(good, (x) => { x.source.hostCopy = x.source.hostCopy.replace("Great places and experiences deserve to be discovered.", "Dates and hangouts"); }, "host copy family");
  expectMutationToFail(good, (x) => { x.source.hostOwner = x.source.hostOwner.replace("rgba(0, 0, 0, 0.74)", "rgba(255, 255, 255, 0.64)"); }, "overlay family");
  expectMutationToFail(good, (x) => { x.source.hostWeb = x.source.hostWeb.replace("status === \"error\"", "status === \"never\""); }, "error fallback family");
  expectMutationToFail(good, (x) => { x.source.hostNative = x.source.hostNative.replace("eligibleRef.current = reduceMotion === false", "eligibleRef.current = true || reduceMotion === false"); }, "reduced motion family");
  expectMutationToFail(good, (x) => { x.source.hostNative = x.source.hostNative.replace("{shouldRenderVideo ? (", "{true ? ("); }, "native lifecycle family");
  expectMutationToFail(good, (x) => { x.source.hostWeb = x.source.hostWeb.replace("if (!eligibleRef.current) return;", "if (failed || reduceMotion || saveData || !isActive) return;").replace("}, [opacity]);", "}, [failed, isActive, opacity, reduceMotion, saveData]);"); }, "host web retained reveal callback family");
  expectMutationToFail(good, (x) => { x.source.hostWeb = x.source.hostWeb.replace('width: "100%"', 'width: "auto"'); }, "host web responsive media fill family");
  expectMutationToFail(good, (x) => { x.assetBytes.hostLandscapeVideo = Buffer.from(x.assetBytes.hostLandscapeVideo); x.assetBytes.hostLandscapeVideo[100] ^= 1; }, "asset family");
  process.stdout.write("issue-2052 self-test: 1 GOOD + 22 BAD fixtures passed\n");
}

if (process.argv.includes("--self-test")) selfTest();
else {
  checkContract(readLive());
  process.stdout.write("issue-2052 video welcome contract: PASS\n");
}
