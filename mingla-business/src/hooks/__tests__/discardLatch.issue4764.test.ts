// MINGLA-INVARIANT: I-4764-DISCARD-KEEPS-WIZARD-MOUNTED | issue #4764 | While a creator wizard's work is being discarded, its route keeps rendering the wizard against the last loaded record and skips its missing-record redirects; the wizard's own exit is the only navigation.
/**
 * #4764 — Android crash on "Discard this RSVP?" → Discard, still present after
 * #4878 (device-proven on the store Host app, live critical-10 OTA, Samsung
 * A72, 14 Dec 2026; also on critical 9).
 *
 * Root cause: Discard deletes the draft while the dialog is still closing. The
 * creator routes read the draft from that store, so `draft` became null and the
 * route swapped the whole wizard for its "Loading…" / "Trip not found" surface,
 * and fired its own missing-draft redirect, underneath the dialog's native
 * Modal. Android Fabric throws `addViewAt: The specified child already has a
 * parent` on that teardown. #4878 deferred only the wizard's own exit, so it
 * could not help: the crash came from the delete, ~5 s before the exit ran.
 *
 * Fix: `useDiscardLatch`. The route raises it when a discard starts; while it
 * is up the route renders the last draft and skips the redirect. The wizards
 * hand every discard (local and server) to the route when it passes a handler.
 *
 * The pure pieces are tested directly; the route and wizard wiring is asserted
 * over SOURCE TEXT (they carry native deps the node env cannot render).
 * FAILS-ON-REVERT: drop the latch from a route, or put the wizard's local-draft
 * short-cut back, and a case below goes RED.
 */
import { readFileSync } from "fs";
import { join } from "path";

import { describe, expect, test } from "@jest/globals";

import { heldDuringDiscard, withDiscardLatch } from "../useDiscardLatch";

const ROOT = join(__dirname, "..", "..", "..");
const read = (rel: string): string => readFileSync(join(ROOT, rel), "utf8");
const stripComments = (s: string): string =>
  s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

describe("#4764 heldDuringDiscard", () => {
  const live = { id: "live" };
  const last = { id: "last" };

  test("the live draft always wins", () => {
    expect(heldDuringDiscard(live, last, false)).toBe(live);
    expect(heldDuringDiscard(live, last, true)).toBe(live);
  });

  test("while leaving, a deleted draft falls back to the last one (the wizard stays mounted)", () => {
    expect(heldDuringDiscard(null, last, true)).toBe(last);
  });

  test("when not leaving, a missing draft stays missing (normal not-found handling)", () => {
    expect(heldDuringDiscard(null, last, false)).toBeNull();
  });
});

describe("#4764 withDiscardLatch", () => {
  test("raises the latch BEFORE the delete runs and leaves it up on success", async () => {
    const events: string[] = [];
    const latch = { begin: () => events.push("begin"), cancel: () => events.push("cancel") };
    await withDiscardLatch(latch, () => {
      events.push("delete");
    });
    expect(events).toEqual(["begin", "delete"]);
  });

  test("lowers the latch and rethrows when the delete fails (the wizard stays as it was)", async () => {
    const events: string[] = [];
    const latch = { begin: () => events.push("begin"), cancel: () => events.push("cancel") };
    const failure = new Error("server refused");
    await expect(
      withDiscardLatch(latch, async () => {
        events.push("delete");
        throw failure;
      }),
    ).rejects.toBe(failure);
    expect(events).toEqual(["begin", "delete", "cancel"]);
  });
});

describe("#4764 the creator routes hold the wizard while a discard is in flight", () => {
  for (const route of ["app/rsvp/[id]/edit.tsx", "app/event/[id]/edit.tsx"] as const) {
    test(`${route}: discard raises the latch, renderDraft holds the last draft, the redirect waits`, () => {
      const src = stripComments(read(route));
      expect(src).toMatch(/const discardLatch = useDiscardLatch\(\);/);
      expect(src).toMatch(/withDiscardLatch\(discardLatch, async \(\): Promise<void> => \{\s*if \(isLocalOnlyDraft\(draftToDiscard\)\)/);
      expect(src).toMatch(
        /renderDraft: DraftEvent \| null = heldDuringDiscard\(\s*draft,\s*lastResolvedDraftRef\.current,\s*migrationInFlight \|\| isLegacyLocalDraftId \|\| discardLatch\.leaving,/,
      );
      // The missing-draft redirect effect returns before any router.replace.
      const guard = src.indexOf("if (discardLatch.leavingRef.current) return undefined;");
      const firstReplace = src.indexOf("router.replace(safeEventsExitRoute() as never);");
      expect(guard).toBeGreaterThan(-1);
      expect(guard).toBeLessThan(firstReplace);
      expect(src).toMatch(/draft === null && missingDraftTimedOut && !discardLatch\.leaving/);
    });
  }

  test("app/trip/[id]/edit.tsx: discard raises the latch and the trip is held past the loading / not-found branches", () => {
    const src = stripComments(read("app/trip/[id]/edit.tsx"));
    expect(src).toMatch(/onDiscardTrip=\{async \(\) => withDiscardLatch\(discardLatch, async \(\) => \{/);
    expect(src).toMatch(/!discardLatch\.leaving && \(tripQuery\.isLoading \|\| !tripQuery\.isFetchedAfterMount\)/);
    expect(src).toMatch(/!discardLatch\.leaving && tripQuery\.isError/);
    expect(src).toMatch(/const trip = heldDuringDiscard\(tripQuery\.data \?\? null, lastTripRef\.current, discardLatch\.leaving\);/);
  });
});

describe("#4764 the wizards hand every discard to the route when it passes a handler", () => {
  for (const wizard of [
    "src/components/rsvp/RsvpCreatorWizard.tsx",
    "src/components/event/EventCreatorWizard.tsx",
  ] as const) {
    test(`${wizard}: no local-draft short-cut past onDiscardServerDraft`, () => {
      const src = stripComments(read(wizard));
      expect(src).toMatch(/if \(onDiscardServerDraft === undefined\) \{\s*deleteDraft\(draft\.id\);\s*return;\s*\}\s*await onDiscardServerDraft\(draft\);/);
      expect(src).not.toMatch(/isLocalOnlyDraft\(draft\) \|\| onDiscardServerDraft === undefined/);
    });
  }
});
