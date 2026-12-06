const base = require("./jest.issue1403.render.cjs");

module.exports = {
  ...base,
  // #3729: floorModel (imported by the detail sheet and the Tables view) pulls a
  // deep `@mingla/brand-rendering/<sub>` path; map it like the stock config does.
  moduleNameMapper: {
    ...(base.moduleNameMapper ?? {}),
    "^@mingla/brand-rendering/(.+)$": "<rootDir>/../packages/brand-rendering/$1",
  },
  testMatch: [
    "**/__tests__/reservationCalendar.issue2737.happy.render.test.tsx",
    "**/__tests__/reservationCalendarModel.issue2737.tester.adversarial.test.ts",
    "**/__tests__/reservationCalendar.issue2737.states.render.test.tsx",
    "**/__tests__/reservationCalendar.issue2737.a11y.render.test.tsx",
    "**/__tests__/reservationCalendar.issue2737.shellScroll.render.test.tsx",
    "**/__tests__/reservationCalendar.issue2737.offscreenDay.render.test.tsx",
    "**/__tests__/reservationCalendar.issue2737.detailVenueTime.render.test.tsx",
    // #4490 R4J-N20: the Stay's scroll-with-list form of the same screen.
    "**/__tests__/reservationCalendar.issue4490.chromeScroll.render.test.tsx",
    // #3729: group-booking table words and the armed Cancel label.
    "**/__tests__/reservationCalendar.issue3729.groupLabel.render.test.tsx",
    "**/__tests__/reservationDetailSheet.issue3729.armedLabel.render.test.tsx",
  ],
};
