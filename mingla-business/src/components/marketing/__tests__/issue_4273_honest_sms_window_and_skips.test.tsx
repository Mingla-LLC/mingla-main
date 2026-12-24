/**
 * #4273 — what the composer tells a host must match what the sender does.
 *
 * Run: npx jest src/components/marketing/__tests__/issue_4273_honest_sms_window_and_skips.test.tsx --maxWorkers=2
 *
 * fails-on-revert: restoring a per-country window in the copy, or the old
 * "safely skipped because …" line, fails these assertions.
 */

// MINGLA-INVARIANT: I-4273-SMS-WINDOW-COPY-FROM-SENDER-HOURS | issue #4273 | The composer's SMS timing note says what the sender does: texts go at any hour, Nigerian numbers included (#4931), and never names a window that holds them.
// MINGLA-INVARIANT: I-4273-SKIPPED-LINE-GIVES-NO-REASON | issue #4273 | The send-now confirmation reports recipients sealed and not sent as "couldn't be reached" with no reason.

import { readFileSync } from "fs";
import path from "path";

const REVIEW = readFileSync(path.join(__dirname, "../ComposerReviewSheet.tsx"), "utf8");
const SENT = readFileSync(path.join(__dirname, "../ComposerSentConfirmation.tsx"), "utf8");

describe("#4273 SMS window copy", () => {
  it("says texts go now, and names no window that holds them (#4931)", () => {
    expect(REVIEW).toContain("Texts go out right away, day or night.");
    expect(REVIEW).not.toMatch(/8 AM–9 PM|9:30 PM|France|those wait|go out at 8 AM/);
  });
});

describe("#4273 skipped line", () => {
  it("says couldn't be reached, without a reason", () => {
    expect(SENT).toContain("couldn't be reached.");
    expect(SENT).not.toMatch(/safely skipped because/);
  });
});
