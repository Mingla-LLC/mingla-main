const base = require("../../../mingla-business/jest.issue679.cfg.cjs");

// issue #4737 — a brand's own links: the rules module, the About tab (links,
// See more, the empty-About peek, About as the default tab) and the one-line
// Message button. Real RNW mounts, the same harness as #4420 / #4685.
module.exports = {
  ...base,
  testMatch: [
    "**/__tests__/issue_4737_custom_links_rules.test.ts",
    "**/__tests__/issue_4737_about_links.render.test.tsx",
    "**/__tests__/issue_4737_message_one_line.render.test.tsx",
    "**/__tests__/issue_4737_custom_links.tester_adversarial.test.ts",
  ],
};
