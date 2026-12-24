/**
 * #4273 — what the composer tells a host must match what the sender does.
 *
 * Run: npx jest src/components/marketing/__tests__/issue_4273_honest_sms_window_and_skips.test.tsx --maxWorkers=2
 *
 * fails-on-revert: restoring a per-country window in the copy, or the old
 * "safely skipped because …" line, fails these assertions.
 */

// MINGLA-INVARIANT: I-4273-SMS-WINDOW-COPY-FROM-SENDER-HOURS | issue #4273 | The composer's SMS timing note states the hours the sender uses: any hour, except Nigerian numbers, held from 8 PM to 8 AM (#4931).
// MINGLA-INVARIANT: I-4273-SKIPPED-LINE-GIVES-NO-REASON | issue #4273 | The send-now confirmation reports recipients sealed and not sent as "couldn't be reached" with no reason.

import { readFileSync } from "fs";
import path from "path";

const REVIEW = readFileSync(path.join(__dirname, "../ComposerReviewSheet.tsx"), "utf8");
const SENT = readFileSync(path.join(__dirname, "../ComposerSentConfirmation.tsx"), "utf8");
const EDGE = readFileSync(
  path.join(__dirname, "../../../../../supabase/functions/_shared/ngSmsEmbargo.ts"),
  "utf8",
);

describe("#4273 SMS window copy", () => {
  it("names the hours the sender holds Nigerian texts, and no others (#4931)", () => {
    expect(EDGE).toMatch(/NG_GENERIC_EMBARGO_START_HOUR = 20;/);
    expect(EDGE).toMatch(/NG_GENERIC_EMBARGO_END_HOUR = 8;/);
    expect(REVIEW).toContain("between 8 PM and 8 AM");
    expect(REVIEW).not.toMatch(/8 AM–9 PM|9:30 PM|France/);
  });
});

describe("#4273 skipped line", () => {
  it("says couldn't be reached, without a reason", () => {
    expect(SENT).toContain("couldn't be reached.");
    expect(SENT).not.toMatch(/safely skipped because/);
  });
});
