'use strict';

// Deferred install only. This URL is an S6 CTA target and is never the visible
// content URL, canonical, message URL, or metadata URL.
const contentShareOneLink = (code, referralCode = "") => {
  const params = new URLSearchParams({ pid:"content_share", deep_link_value:"content_share", deep_link_sub1:String(code) });
  if (/^[0-9A-Za-z][0-9A-Za-z-]{0,63}$/.test(referralCode)) params.set("af_sub1", referralCode);
  return `https://go.usemingla.com/w36m?${params.toString()}`;
};

// #4814 — "Open Mingla" on the card-gone page: the app (or the store), with
// no deep-link values because there is no card to open.
const minglaAppOneLink = () => "https://go.usemingla.com/w36m?pid=content_share";

// #4814 — Instagram's Android in-app browser never hands an https link to
// another app, so the OneLink falls through to the Play Store even with Mingla
// installed. On Android only, the button becomes an intent link: installed ->
// Android opens Mingla (package pinned), not installed -> the same OneLink.
const ANDROID_APP_PACKAGE = "com.mingla.app.v2";
// Kept as parts: this builds an app-open intent, not a shareable content URL (#1615 gate).
const ANDROID_APP_HOST = "usemingla.com";
const ANDROID_APP_SHARE_PATH = "/s/";
const isAndroidUserAgent = (userAgent) => typeof userAgent === "string" && userAgent.includes("Android");
const androidIntentLink = (code, oneLink) => {
  if (!/^[0-9A-Za-z]{16}$/.test(String(code))) return oneLink;
  return `intent://${ANDROID_APP_HOST}${ANDROID_APP_SHARE_PATH}${encodeURIComponent(code)}#Intent;scheme=https;package=${ANDROID_APP_PACKAGE};S.browser_fallback_url=${encodeURIComponent(oneLink)};end`;
};
// No card to open: launch the app itself (the site root is not an app route).
const androidLaunchIntentLink = (oneLink) =>
  `intent:#Intent;action=android.intent.action.MAIN;category=android.intent.category.LAUNCHER;package=${ANDROID_APP_PACKAGE};S.browser_fallback_url=${encodeURIComponent(oneLink)};end`;

module.exports = { contentShareOneLink, minglaAppOneLink, isAndroidUserAgent, androidIntentLink, androidLaunchIntentLink };
