// MINGLA-INVARIANT: I-ARI-CONFIRM-LEAD-PLAIN-WORDS | issue #4599 | The sentence Ari writes above a confirm card names the item once and gives at most two facts in the host's words: it never restates the title as a field, never says "when mode" or a raw time zone id, and shows visibility as the event screens' words ("guest list only"), not the stored value.
//
// Live failure (12-13, demo brand Harmattan Club): "Review Card design check:
// title Card design check, when mode Single, visibility Guest list only.
// Confirm to save it."
//
// FAILS-ON-REVERT: W1 fails on the old "Review X: title X, when mode …" lead.

import {
  assert,
  assertStringIncludes,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import { proposalOwnerLead } from "../ariPresentation/registry.ts";

Deno.test("#4599 W1: the confirm lead names the item once, in plain words", () => {
  const lead = proposalOwnerLead("create_event", {
    title: "Card design check (test, do not book)",
    when_mode: "single",
    visibility: "private",
    start_at: "2026-12-28T18:00:00Z",
    end_at: "2026-12-28T22:00:00Z",
    timezone: "Africa/Lagos",
  });
  assertStringIncludes(
    lead,
    "Here's Card design check (test, do not book), ready to save",
  );
  assertStringIncludes(lead, "Tap Confirm to save it, or Edit to change it.");
  assert(!/\btitle\b/i.test(lead), lead);
  assert(!/when mode/i.test(lead), lead);
  assert(!/Africa\/Lagos/.test(lead), lead);
  assert(!/^Review\b/.test(lead), lead);
  assert(lead.split("Card design check").length === 2, `named once: ${lead}`);
});
