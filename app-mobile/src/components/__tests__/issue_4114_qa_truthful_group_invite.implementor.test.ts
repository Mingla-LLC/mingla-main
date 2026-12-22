// @ts-nocheck — Deno-runtime source-contract suite; app-mobile's tsc sweep has no Deno globals.
//
// Issue #4114 simulator QA run 2 (evidence 09l): a group phone invite said
// "Text message sent" with no SMS provider. send-phone-invite now returns the
// real SMS outcome (smsStatus, as send-pair-request does since Wave 2b; its
// behaviour is pinned in supabase/functions/__tests__/issue_1541_sms_sole_send_path),
// and both group invite surfaces say "Invite not texted" with Share when the
// text did not go out.
//
// FAILS-ON-REVERT: treat a cold invite as texted without reading smsStatus, or
// show "Text message sent" unconditionally, and a case fails.

const root = new URL("../../", import.meta.url);
const read = (path: string) => Deno.readTextFile(new URL(path, root));
const strip = (source: string) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

Deno.test("QA run 2: a cold invite carries the server's real SMS outcome", async () => {
  const service = strip(await read("services/sessionInviteService.ts"));
  assert(/texted: sent\?\.smsStatus === 'sent',/.test(service), "texted only when the server says sent");
  assert(/inviteLink: typeof sent\?\.inviteLink === 'string'/.test(service), "the link to share");
  const types = strip(await read("types/phoneInvite.ts"));
  assert(/smsStatus\?: "sent" \| "failed";/.test(types), "response type has smsStatus");
});

// TEST-MOD-APPROVED #4943: BoardSettingsDropdown (dead Boards UI) is deleted. The texted
// rule now lives only in GroupPhoneInvite (below) and inviteNotTextedAlert.
Deno.test("QA run 2: 'Text message sent' copy is only in the texted alert", async () => {
  const alert = strip(await read("utils/inviteNotTextedAlert.ts"));
  assert(/invitedTextSent/.test(alert.slice(alert.indexOf("export function showInviteTextedAlert"))), "texted copy only in the texted alert");
});

// #4435: the pending collab sheet was deleted; its phone invite moved to Add
// people (GroupPhoneInvite) with the same not-texted rule.
Deno.test("QA run 2: Add people's phone invite does not claim a text went out", async () => {
  const sheet = strip(await read("components/chat/GroupPhoneInvite.tsx"));
  const cold = sheet.indexOf('if (outcome.kind === "cold" && !outcome.texted) {');
  assert(cold >= 0 && cold < sheet.indexOf("Alert.alert("), "not-texted branch comes before the success alert");
  assert(/showInviteNotTextedAlert\(t, outcome\.phoneE164, outcome\.inviteLink, sessionName\)/.test(sheet), "offers Share instead");
});

Deno.test("QA run 2: the not-texted alert says so and offers Share", async () => {
  const alert = strip(await read("utils/inviteNotTextedAlert.ts"));
  assert(/t\("connections:fs_sent_invite_not_texted"\)/.test(alert), "title");
  assert(/text: t\("connections:af_share"\)/.test(alert), "Share button");
  // [#4508 2.2] the message is built once (plan wording, else the friend wording).
  assert(/const message = sessionInviteMessage\(t, link, sessionName\);/.test(alert) && /Share\.share\(\{ message \}\)/.test(alert), "shares the link");
  assert(/t\("connections:af_share_message", \{ link \}\)/.test(alert), "friend wording when there is no plan");
  // #4943: the invite strings moved from the deleted `board` namespace to chat.groupInvite.
  const en = JSON.parse(await read("i18n/locales/en/chat.json"));
  assert(typeof en.groupInvite.inviteNotTextedBody === "string", "body copy");
});
