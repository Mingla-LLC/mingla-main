const base = require("../../../mingla-business/jest.issue679.cfg.cjs");

// issue #4685 — dish photos on the guest Menu tab and the ordering list.
module.exports = {
  ...base,
  testMatch: ["**/__tests__/issue_4685_dish_photos.render.test.tsx"],
};
