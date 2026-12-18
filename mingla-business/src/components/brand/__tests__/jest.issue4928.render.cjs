// #4928 — rendered Host surfaces under the RN preset: Payments waiting-sales
// states, Home > Recent tiles and the Hub > Events grid. Every
// issue_4928_*.render.test.tsx in src/ and app/ runs here; the CI descriptor
// next to issue_4928_payout_waiting.render.test.tsx registers this command.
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
    "**/src/**/__tests__/issue_4928_*.render.test.tsx",
    "**/app/**/__tests__/issue_4928_*.render.test.tsx",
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
