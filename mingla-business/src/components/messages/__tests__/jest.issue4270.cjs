const path = require("path");
const base = require("../../../../jest.config.cjs");

// #4656 — this suite ran the CI batch out of memory (exit 134 at ~4.3 GB): the
// base ts-jest transform TYPE-CHECKS every file it loads, and this suite pulls in
// the whole Messages / plan graph, so the type program alone held ~2.2 GB before
// a test ran. Transpile only here (the same choice as jest.issue1036.render.cjs);
// type errors in these files are still caught by the repo's `tsc` gate.
module.exports = {
  ...base,
  rootDir: path.resolve(__dirname, "../../../.."),
  transform: {
    ...base.transform,
    "^.+\\.(ts|tsx)$": [
      "ts-jest",
      { isolatedModules: true, tsconfig: { jsx: "react-jsx" } },
    ],
  },
  testMatch: [
    "**/src/components/messages/__tests__/issue_4270_brand_plan.test.tsx",
    "**/src/i18n/__tests__/issue_3988_locale_parity.test.ts",
  ],
};
