// #3645 honest payout states — rendered Host payout copy (overview, detail,
// Home pulse and Visits tile) under the RN preset.
const path = require("path");

const businessRoot = path.resolve(__dirname, "../../../..");
const modules = path.join(businessRoot, "node_modules");

module.exports = {
  rootDir: businessRoot,
  preset: "react-native",
  transform: {
    "^.+\\.(js|jsx|ts|tsx)$": [
      "babel-jest",
      { configFile: path.join(businessRoot, "jest.orch1118.babel.cjs") },
    ],
  },
  testMatch: [
    "**/src/components/brand/__tests__/issue_3645_honest_payout_states.render.test.tsx",
  ],
  transformIgnorePatterns: [
    "node_modules/(?!(jest-)?react-native|@react-native|@react-native-community|test-renderer|react-clone-referenced-element|@react-native-async-storage|expo|@expo|react-native-safe-area-context|react-native-reanimated|react-native-svg)",
  ],
  modulePaths: [modules],
  moduleNameMapper: {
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
