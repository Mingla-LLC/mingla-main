// #4737 — "Your links" in Edit brand (section + lazy sheet), rendered under
// the RN preset. `.render.test.tsx` suites are skipped by the default config,
// so this config is the one that runs it (paired ci-batch sidecar).
const path = require("path");

const businessRoot = path.resolve(__dirname, "../../../..");
const modules = path.join(businessRoot, "node_modules");

module.exports = {
  rootDir: businessRoot,
  roots: [businessRoot, path.join(businessRoot, "..", "packages", "brand-rendering")],
  preset: "react-native",
  transform: {
    "^.+\\.(js|jsx|ts|tsx)$": [
      "babel-jest",
      { configFile: path.join(businessRoot, "jest.orch1118.babel.cjs") },
    ],
  },
  testMatch: [
    "**/src/components/brand/__tests__/issue_4737_brand_custom_links_editor.render.test.tsx",
    "**/src/components/brand/__tests__/issue_4737_brand_custom_links_drag.tester_adversarial.render.test.tsx",
    // #4737 rework — the lazy links block under the native renderer.
    "**/packages/brand-rendering/__tests__/issue_4737_custom_links_native.render.test.tsx",
  ],
  transformIgnorePatterns: [
    "node_modules/(?!(jest-)?react-native|@react-native|@react-native-community|test-renderer|react-clone-referenced-element|@react-native-async-storage|expo|@expo|react-native-safe-area-context|react-native-reanimated|react-native-svg)",
  ],
  modulePaths: [modules],
  moduleNameMapper: {
    "^@mingla/brand-rendering/(.+)$": path.join(businessRoot, "..", "packages", "brand-rendering", "$1"),
    "^@mingla/offering-rendering/(.+)$": path.join(businessRoot, "..", "packages", "offering-rendering", "$1"),
    "^react$": path.join(modules, "react"),
    "^react/(.*)$": path.join(modules, "react", "$1"),
    "^react-native$": path.join(modules, "react-native"),
    "^react-test-renderer$": path.join(modules, "react-test-renderer"),
    "^react-test-renderer/(.*)$": path.join(modules, "react-test-renderer", "$1"),
    "^expo-blur$": path.join(businessRoot, "__tests__/stubs/expoBlur.issue1180.stub.tsx"),
    "^expo-linear-gradient$": path.join(businessRoot, "__tests__/stubs/expoLinearGradient.issue1180.stub.tsx"),
  },
  haste: {
    defaultPlatform: "ios",
    platforms: ["ios", "android", "native"],
  },
};
