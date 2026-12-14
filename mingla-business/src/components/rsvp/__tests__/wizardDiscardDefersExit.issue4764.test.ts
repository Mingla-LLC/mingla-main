// MINGLA-INVARIANT: I-WIZARD-DISCARD-EXIT-DEFERRED-PAST-DIALOG-DISMISS | issue #4764 | A creator wizard (RSVP, event, trip) never leaves its route in the same tick it closes the discard dialog; it waits CONFIRM_DIALOG_EXIT_SETTLE_MS so Android Fabric does not crash.
/**
 * #4764 — Android crash on "Discard this RSVP?" → Discard (device-proven on the
 * store Host 1.3.1 app, Samsung A72, 13 Dec 2026). Same shape as #1360 / #1376.
 *
 * The creator wizards closed the discard ConfirmDialog and left the wizard
 * screen in the SAME synchronous tick: `setDiscardDialogVisible(false);
 * onExit(...)`. `onExit` replaces the route, so the wizard (and the closing
 * dialog's native <Modal>, still inside its 200ms unmount window) is torn down
 * mid-dismissal. On Android Fabric that throws `addViewAt: ... The specified
 * child already has a parent` and the app crashes to a white screen.
 *
 * Fix: close the dialog FIRST, then leave only after it has fully dismissed:
 * `setTimeout(onExit, CONFIRM_DIALOG_EXIT_SETTLE_MS)`, the settle window owned by
 * ConfirmDialog and derived from Modal's own UNMOUNT_DELAY_MS (no new import
 * boundary for the wizards). All three creator wizards (RSVP, ticketed event,
 * trip) share the shape.
 *
 * The wizards carry native deps the node env cannot render, so — like
 * RsvpGuestConsole.removeConfirmDeferred.issue1376 — the wiring is asserted over
 * SOURCE TEXT. FAILS-ON-REVERT: put `onExit(...)` back in the same tick and the
 * deferred `setTimeout(` call disappears from the confirm handler → RED.
 */
import { readFileSync } from "fs";
import { join } from "path";

import { describe, expect, test } from "@jest/globals";

const COMPONENTS_DIR = join(__dirname, "..", "..");
const read = (rel: string): string => readFileSync(join(COMPONENTS_DIR, rel), "utf8");

const stripComments = (s: string): string =>
  s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

function sliceHandler(src: string, marker: string): string {
  const m = src.indexOf(marker);
  if (m < 0) throw new Error(`marker not found: ${marker}`);
  const open = src.indexOf("{", src.indexOf("=>", m));
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}") {
      depth--;
      if (depth === 0) return src.slice(open, i + 1);
    }
  }
  throw new Error(`unbalanced block after: ${marker}`);
}

const WIZARDS = [
  "rsvp/RsvpCreatorWizard.tsx",
  "event/EventCreatorWizard.tsx",
  "trip/TripCreatorWizard.tsx",
] as const;

describe("#4764 creator wizards leave only after the discard dialog has dismissed", () => {
  test("the settle window is owned by ConfirmDialog and derived from Modal's unmount window", () => {
    const src = stripComments(read("ui/ConfirmDialog.tsx"));
    expect(src).toMatch(/import\s*\{\s*Modal,\s*UNMOUNT_DELAY_MS\s*\}\s*from\s*"\.\/Modal"/);
    expect(src).toMatch(/export const CONFIRM_DIALOG_EXIT_SETTLE_MS = UNMOUNT_DELAY_MS \+ \d+;/);
  });

  test.each(WIZARDS)("%s imports the settle window from ConfirmDialog", (file) => {
    const src = stripComments(read(file));
    expect(src).toMatch(/import\s*\{[^}]*\bCONFIRM_DIALOG_EXIT_SETTLE_MS\b[^}]*\}\s*from\s*"\.\.\/ui\/ConfirmDialog"/);
  });

  test.each(WIZARDS)("%s never calls onExit in the same tick as closing the dialog", (file) => {
    const handler = sliceHandler(stripComments(read(file)), "const handleConfirmDiscard = useCallback(");
    // Every exit from the confirm handler waits past the dialog dismissal.
    expect(handler).toMatch(/setTimeout\([^;]*onExit[^;]*CONFIRM_DIALOG_EXIT_SETTLE_MS\)/);
    expect(handler).not.toMatch(/setDiscardDialogVisible\(false\);\s*onExit\(/);
    const bareExits = handler
      .split("\n")
      .filter((line) => /\bonExit\b/.test(line) && !/CONFIRM_DIALOG_EXIT_SETTLE_MS/.test(line));
    expect(bareExits).toEqual([]);
    // The dialog is closed BEFORE the deferred exit is scheduled.
    expect(handler.indexOf("setDiscardDialogVisible(false)")).toBeLessThan(
      handler.indexOf("CONFIRM_DIALOG_EXIT_SETTLE_MS"),
    );
  });
});
