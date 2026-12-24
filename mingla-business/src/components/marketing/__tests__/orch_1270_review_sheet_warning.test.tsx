/**
 * ORCH-1270 F-1 — ComposerReviewSheet SMS timing info-note contract.
 *
 * Run: npx jest src/components/marketing/__tests__/orch_1270_review_sheet_warning.test.tsx --runInBand
 *
 * This is a SOURCE-CONTRACT test (not an RTL mount): @testing-library/react-native
 * and react-test-renderer are NOT committed deps of mingla-business (they are
 * provisioned per-worktree for the dedicated render configs), and the sheet
 * pulls in the Sheet primitive → reanimated/gesture-handler which the default
 * node/ts-jest config cannot mount. Per feedback_biz_web_authed_runtime_unreachable_cap_claims,
 * source-contract is the honest ceiling here.
 *
 * An SMS "Send now" always carries a short note about timing. #4931: texts go at any hour, so the
 * note says so, and the host can still choose to schedule the blast for the morning (Seth, 24 Dec
 * 2026). fails-on-revert: a note that says texts wait, or a missing button, fails here.
 */

import { readFileSync } from "fs";
import path from "path";

const SRC = readFileSync(
  path.join(__dirname, "../ComposerReviewSheet.tsx"),
  "utf8",
);

describe("ORCH-1270 F-1 ComposerReviewSheet — SMS timing info note", () => {
  it("shows the note for every SMS send-now (isSendNow && smsInfoNote — always-on, not conditional)", () => {
    // The derived predicate requires ONLY send-now + the SMS flag — there is no
    // longer an in/out-of-window gate (F-1 removed the dead conditional).
    expect(SRC).toMatch(
      /isSendNow\s*&&\s*smsInfoNote\s*===\s*true/,
    );
    // …and the block is conditionally rendered on it.
    expect(SRC).toMatch(/showSmsInfoNote\s*\?/);
    // The dead out-of-window predicate must be gone.
    expect(SRC).not.toMatch(/isAnyMarketInSendWindow|smsOutsideWindow/);
  });

  it("says texts go now, and that Nigerian networks may drop some at night", () => {
    expect(SRC).toContain("How SMS timing works");
    expect(SRC).toContain("Texts go out right away, day or night.");
    expect(SRC).toContain("Nigerian networks may not deliver some texts sent between 8 PM and 8 AM there.");
    expect(SRC).not.toMatch(/local hours|automatically held|those wait/);
  });

  it("keeps 'Send now' as the primary CTA and offers 'Schedule for {morning}' as secondary", () => {
    expect(SRC).toMatch(/const ctaLabel = isSendNow \? "Send now" : "Schedule";/);
    expect(SRC).toContain("Schedule for ${morningLabel");
    expect(SRC).toMatch(/onPress=\{onScheduleForMorning\}/);
    expect(SRC).toMatch(/scheduleForBtn:\s*\{[\s\S]*?minHeight:\s*44/);
    expect(SRC).toMatch(/accessibilityRole="button"[\s\S]*?accessibilityLabel=\{scheduleForLabel\}/);
  });
});
