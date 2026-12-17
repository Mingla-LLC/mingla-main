/**
 * #4931 SC-7 / SC-8 — RSVP guests console contract. The console needs the router, query client and
 * the forms owner to mount, so this pins the source rules that make the screen what the design says
 * (react-test-renderer has no layout engine; the conductor walks the 360 layout on a device).
 * FAILS ON REVERT: put the Going-row Remove back, drop the c/of pill, or let the Pending column shrink.
 */
import { readFileSync } from "fs";
import { join } from "path";

const src = readFileSync(join(__dirname, "..", "RsvpGuestConsole.tsx"), "utf8");
const sheet = readFileSync(join(__dirname, "..", "RsvpGuestDetailSheet.tsx"), "utf8");

describe("RsvpGuestConsole (#4931)", () => {
  test("the header is the shared one-line ScreenHeader with going and checked-in counts", () => {
    expect(src).toMatch(/<ScreenHeader/);
    expect(src).toMatch(/\$\{goingAll\.length\} going · \$\{checkedInTotal\} checked in/);
  });

  test("rows carry a dot + one meta line and a c/of pill, and no row Remove", () => {
    expect(src).toMatch(/rsvp-answer-dot-/);
    expect(src).toMatch(/On Mingla/);
    expect(src).toMatch(/Web RSVP/);
    expect(src).toMatch(/CheckCountPill/);
    expect(src).not.toMatch(/rsvp-remove-\$\{g\.id\}/);
    expect(src).not.toMatch(/styles\.removeBtn\b[^}]*Remove/);
  });

  test("Remove lives in the guest sheet and the confirm reads Keep / Remove with the first name", () => {
    expect(sheet).toMatch(/rsvp-sheet-remove/);
    expect(src).toMatch(/They lose their spot and get a message saying so\. You can add them back later\./);
    expect(src).toMatch(/cancelLabel="Keep"/);
    expect(src).toMatch(/split\(\/\\s\+\/\)\[0\]\}\?/);
  });

  test("ADVERSARIAL: the Pending action column cannot shrink into the name", () => {
    expect(src).toMatch(/actionCol:[^\n]*flexShrink: 0/);
    expect(src).toMatch(/refundTrailing: \{[^}]*flexShrink: 0/s);
    expect(src).toMatch(/guestInfo: \{ flex: 1, minWidth: 0 \}/);
    expect(src).toMatch(/label="Approve"[\s\S]{0,120}size="sm"/);
    expect(src).toMatch(/label="Deny"[\s\S]{0,120}size="sm"/);
  });
});
