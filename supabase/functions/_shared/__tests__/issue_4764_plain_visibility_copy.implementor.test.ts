// #4764 — Ari says the same three plain visibility words the Host app does.
// Words only: tool enums stay public | unlisted | private.
import { assert, assertEquals } from "jsr:@std/assert@1";
import { ARI_ENUM_WORDS } from "../ariOwnerCopy.ts";
import { extractEventBrief } from "../agentConversationPlanner.ts";

Deno.test("#4764 Ari enum words match the app's three choices", () => {
  assertEquals(ARI_ENUM_WORDS.public, "Anyone can find it");
  assertEquals(ARI_ENUM_WORDS.unlisted, "Only people with the link");
  assertEquals(ARI_ENUM_WORDS.private, "Guest list only");
});

Deno.test("#4764 the event flow asks 'Who can see it' and the refusals use the new words", async () => {
  const flow = await Deno.readTextFile(new URL("../ariFlows/offerings/event.ts", import.meta.url));
  assert(flow.includes('{ id: "public", label: "Anyone can find it" }'));
  assert(flow.includes('{ id: "unlisted", label: "Only people with the link" }'));
  assert(flow.includes("Who should see it once it's live? Anyone can find it, or only people with the link."));
  assert(!flow.includes("Unlisted — only people"));
  const tools = await Deno.readTextFile(new URL("../agentTools.ts", import.meta.url));
  assert(tools.includes("Guest list only isn't ready yet. Pick Anyone can find it or Only people with the link."));
  assert(!tools.includes('"Choose Public or Unlisted."'));
  assert(tools.includes("This event is Guest list only, and it can't be changed here yet."));
  // the stored enum values are untouched
  assert(flow.includes('"unlisted"'));
});

Deno.test("#4764 the planner reads 'link only' wording as unlisted (behaviour change)", () => {
  for (const text of ["Make it link only", "Create a link-only supper", "only people with the link can see it"]) {
    assert(extractEventBrief(text).concepts.includes("unlisted"), text);
  }
  assert(extractEventBrief("a public dinner").concepts.includes("public"));
});
