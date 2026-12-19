import { assertEquals, assertMatch, assertNotMatch } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { ARCHIVED_NOTE, OLD_BUILDER_NOTE, resolveRestoredSelection, restoreDraftAudience } from "../lib/emailDraftAudience.js";

// MINGLA-INVARIANT: I-3720-EMAIL-DRAFT-HOST-DEFAULT | issue #3720 | Restoring saved Admin email work never pre-selects Everyone, a segment or a Leads audience; it opens with nothing chosen and keeps the saved content (#4959). A saved audience or list comes back only by id and is counted again (no count tick carried over).
// [TEST-MOD-APPROVED #4959] spec §8.10 replaced the Hosts default with "nothing chosen" (a stricter form of the same rule).

const AUD = "49590000-0000-4000-b000-000000000001";

Deno.test("#3720 a saved Everyone draft restores with nothing chosen", () => {
  assertEquals(restoreDraftAudience({ version: 1, audienceMode: "everyone" }), { selection: null, chips: [], note: null });
});

Deno.test("#3720 old segment drafts (Explorer, all users, even Hosts) restore with nothing chosen and a note", () => {
  for (const userType of ["explorer", "all", "host", undefined]) {
    const restored = restoreDraftAudience({ version: 1, audienceMode: "segment", filters: { userType, country: "NG" } });
    assertEquals(restored, { selection: null, chips: [], note: OLD_BUILDER_NOTE });
  }
});

Deno.test("#3720 one chosen person is kept; a person with nothing to address is not", () => {
  const person = restoreDraftAudience({ version: 2, audienceMode: "person", selectedRecipient: { profile_id: "p1" } });
  assertEquals(person.selection, { type: "person", recipient: { profile_id: "p1" } });
  const orphan = restoreDraftAudience({ version: 2, audienceMode: "person" });
  assertEquals(orphan.selection, null);
  assertEquals(restoreDraftAudience(null).selection, null);
});

Deno.test("#4959 a saved audience comes back by id only, then is looked up fresh (archived: nothing chosen)", () => {
  const restored = restoreDraftAudience({ audienceMode: "audience", base: { kind: "saved", id: AUD, revision: 7 }, chips: [{ key: "country", value: "NG" }], count_ticked: true });
  assertEquals(restored.selection, { type: "saved", id: AUD });
  assertEquals(restored.chips, [{ key: "country", value: "NG" }]);
  const live = resolveRestoredSelection(restored.selection, { audiences: [{ id: AUD, kind: "play", name: "Stuck", revision: 9 }], lists: [] });
  assertEquals(live.selection, { type: "saved", id: AUD, revision: 9, name: "Stuck", kind: "play" });
  const archived = resolveRestoredSelection(restored.selection, { audiences: [{ id: AUD, revision: 9, archived_at: "2026-12-18T00:00:00Z" }], lists: [] });
  assertEquals(archived, { selection: null, note: ARCHIVED_NOTE });
  assertEquals(restoreDraftAudience({ audienceMode: "audience", base: { kind: "saved", id: "nope" } }).selection, null);
});

// #4255: drafts are shared on the server now. Every restore (a shared draft,
// the one-time move of a local draft, a crash-recovery copy) goes through
// composerStateFromDraft, which is the only reader of a stored audience.
Deno.test("#3720 the composer restores drafts only through the guard", async () => {
  const composer = await Deno.readTextFile(new URL("../components/email/EmailComposer.jsx", import.meta.url));
  const drafts = await Deno.readTextFile(new URL("../lib/emailDrafts.js", import.meta.url));
  assertMatch(drafts, /const restored = restoreDraftAudience\(audience\);/);
  for (const m of composer.matchAll(/applyComposerState\(([^;]*)\);/g)) {
    if (m[1].startsWith("(state)")) continue;
    assertMatch(m[1], /^(composerStateFromDraft\(|state\b)/, `applyComposerState(${m[1]}) bypasses the guard`);
  }
  assertMatch(composer, /const state = composerStateFromDraft\(row\);/);
  assertNotMatch(composer, /setSelection\((saved|row|recovery|legacy)\.(audience\.)?/);
});
