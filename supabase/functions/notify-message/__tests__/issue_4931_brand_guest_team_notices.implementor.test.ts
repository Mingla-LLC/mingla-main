// #4931 F-1 + N1 + O1: a guest's post in a brand Guest chat tells the brand
// team in the Host app (business.brand_guest_message, grouped per chat), and
// guests keep their Explorer notice. A brand post notifies no team member, and
// nothing a guest receives names a team member (I-4459-BRAND-POST-AUTHOR-TEAM-ONLY preserved).
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  type BrandGuestsMember,
  brandGuestsGuestRecipients,
  brandGuestsTeamRecipients,
  brandGuestsTeamSpellItem,
} from "../messageKeys.ts";

const members: BrandGuestsMember[] = [
  { userId: "owner", muted: false, isTeam: true },
  { userId: "mgr", muted: false, isTeam: true },
  { userId: "muted-team", muted: true, isTeam: true },
  { userId: "blocked-team", muted: false, isTeam: true },
  { userId: "guest-a", muted: false, isTeam: false },
  { userId: "guest-b", muted: false, isTeam: false },
];
const base = {
  senderId: "guest-a",
  senderKind: "guest",
  replyToAuthorId: null,
  mentionedUserIds: [] as string[],
  members,
  blockedWithSender: new Set(["blocked-team"]),
};

Deno.test("#4931 N1: a guest's plain post reaches every unmuted team member, not blocked ones", () => {
  assertEquals(brandGuestsTeamRecipients(base), ["owner", "mgr"]);
  // No guest hears a plain post (unchanged #4459 rule).
  assertEquals(brandGuestsGuestRecipients(base), []);
});

Deno.test("#4931 O1: a tag or a reply still reaches a muted team member", () => {
  assertEquals(brandGuestsTeamRecipients({ ...base, mentionedUserIds: ["muted-team"] }), ["owner", "mgr", "muted-team"]);
  assertEquals(brandGuestsTeamRecipients({ ...base, replyToAuthorId: "muted-team" }), ["owner", "mgr", "muted-team"]);
  // A tag never brings back a blocked member.
  assertEquals(brandGuestsTeamRecipients({ ...base, mentionedUserIds: ["blocked-team"] }), ["owner", "mgr"]);
});

Deno.test("#4931 F-1: a tagged team member leaves the Explorer notice; a tagged guest keeps it", () => {
  const tagged = { ...base, mentionedUserIds: ["mgr", "guest-b"] };
  assertEquals(brandGuestsGuestRecipients(tagged), ["guest-b"]);
});

Deno.test("#4931 SC-4: a brand post notifies guests as before and no team member", () => {
  const brandPost = { ...base, senderId: "mgr", senderKind: "brand" };
  assertEquals(brandGuestsTeamRecipients(brandPost), []);
  assertEquals(brandGuestsGuestRecipients(brandPost), ["guest-a", "guest-b"]);
});

Deno.test("#4931: the spell item names the sender by first name only and opens the Host chat", () => {
  const item = brandGuestsTeamSpellItem({
    conversationId: "c1", messageId: "m1", senderName: "Ana Smith", preview: "hello",
  });
  assertEquals(item, {
    name: "Ana", preview: "hello", conversation_id: "c1", message_id: "m1", deep_link: "mingla-business://messages/c1",
  });
  assertEquals(brandGuestsTeamSpellItem({ conversationId: "c1", messageId: "m1", senderName: null, preview: "" }).name, null);
});

Deno.test("#4931 source: the handler sends the team through the spell, guests through the legacy notice", async () => {
  const src = await Deno.readTextFile(new URL("../index.ts", import.meta.url));
  assert(src.includes('rpc("issue_4931_enqueue_host_spell"'), "team notices must use the spell RPC");
  assert(src.includes('p_category: "business.brand_guest_message"'));
  assert(src.includes("const recipients = brandGuestsGuestRecipients(recipientInput);"));
  assert(!/brandGuestsRecipients\(/.test(src), "the legacy notice must not reach the team");
  // I-4459-BRAND-POST-AUTHOR-TEAM-ONLY: a guest-facing row never names the team member behind a brand post.
  assert(src.includes("actorId: fromBrand ? null : senderId"));
});
