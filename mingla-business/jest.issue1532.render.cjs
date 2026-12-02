// Issue #1532 [stay-manager-ux] — render-proof jest config.
//
// The four defects Seth reported are all RENDERED facts — a gap that measures
// zero, a chip row that inflates to keyboard height, a tab that turns orange
// while the content does not change, a heading that contradicts the button that
// opened it. None of them can be proved by reading source text, and three of
// them were invisible to the render suites that were green when they shipped.
//
// Same preset + transforms as `jest.issue1501.render.cjs`, plus the boundary
// stubs the canonical `Sheet` needs (gesture-handler / keyboard-controller /
// safe-area-context) now that the Stay editor is a committed task inside one.
//
// Run:
//   cd mingla-business && npx jest --config jest.issue1532.render.cjs --runInBand

const path = require("path");

const businessRoot = __dirname;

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
    "**/__tests__/stayManagerUx.issue1532.render.test.tsx",
    // #4718 — the editor keeps the host's work on the device (same mounts).
    "**/__tests__/stayOfferingDraft.issue4718.render.test.tsx",
  ],
  transformIgnorePatterns: [
    "node_modules/(?!(jest-)?react-native|@react-native|@react-native-community|test-renderer|react-clone-referenced-element|@react-native-async-storage|expo|@expo|react-native-safe-area-context|@gorhom|react-native-svg|lucide-react-native|react-native-keyboard-controller)",
  ],
  moduleNameMapper: {
    // #4490 venue owners — jest-only lazy stand-ins for the two owner barrels:
    // a suite loads only the screens it opens (see the stub's header).
    "^\\./venueHostScreens$": path.join(businessRoot, "jest.issue4490.venue-host-owner-stub.cjs"),
    "^\\./venueGuestScreens$": path.join(businessRoot, "jest.issue4490.venue-guest-owner-stub.cjs"),
    "^expo-haptics$": path.join(businessRoot, "jest.orch1147r2.haptics-stub.cjs"),
    // #4718 — the shipped AsyncStorage jest mock, so the kept-draft proofs
    // read and write real (in-memory) storage instead of a missing module.
    "^@react-native-async-storage/async-storage$": path.join(
      businessRoot,
      "node_modules",
      "@react-native-async-storage",
      "async-storage",
      "jest",
      "async-storage-mock.js",
    ),
    "^expo-blur$": path.join(businessRoot, "jest.orch1147r2.blur-stub.cjs"),
    "^react-native-gesture-handler$": path.join(
      businessRoot,
      "jest.issue1532.gesture-handler-stub.cjs",
    ),
    "^react-native-safe-area-context$": path.join(
      businessRoot,
      "jest.issue1532.safearea-stub.cjs",
    ),
    "^react-native-keyboard-controller$": path.join(
      businessRoot,
      "node_modules",
      "react-native-keyboard-controller",
      "jest",
    ),
  },
  haste: {
    defaultPlatform: "ios",
    platforms: ["ios", "android", "native"],
  },
};
