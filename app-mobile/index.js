// #4656 — install the runtime polyfills (secure random, Intl.Segmenter) before
// any route module evaluates. Platform resolution picks the .native.ts file on
// iOS and Android and the empty web twin in the browser.
import "./src/lib/installRuntimePolyfills";
import "expo-router/entry";
