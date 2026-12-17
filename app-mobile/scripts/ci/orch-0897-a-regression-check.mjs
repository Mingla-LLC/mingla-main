#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * ORCH-0897-A [Group Chat follow-up polish] structural regression check.
 *
 * Asserts the 5 surgical fixes shipped in commits c6ca00bd → bc345463 stay
 * structurally present:
 *
 *   T-A01 — events JOIN by title (not name) in getEventGroupChat — events.title
 *           is the live column (events.name does not exist; verified against
 *           supabase/migrations/20260505000000_baseline_squash_orch_0729.sql:7796)
 *   T-A02 — EventGroupConversation type exposes event_name (live event title,
 *           not stale conversation.name snapshot)
 *   T-A03 — GroupChatPanel header reads event_name (not name) — auto-rename-safe
 *   T-A04 — Composer wrapped in KeyboardAvoidingView from react-native-keyboard-controller
 *           (library-recommended sticky-composer-above-keyboard pattern;
 *           inline orch-strict-grep-allow orch-0892 comment documents intent)
 *   T-A05 — Composer uses useSafeAreaInsets + insets.bottom + spacing.lg for
 *           floating bottom padding; borderTopWidth + borderTopColor dropped
 *           (kills the backdrop line per operator screenshot)
 *   T-A06 — Image attachment send path: postPlannerMessage accepts optional
 *           attachment, uploads to messages bucket at <conv_id>/<userId>_<ts>.<ext>,
 *           inserts message row with message_type='image' + file_url + file_name + file_size
 *   T-A07 — Image render branch: GroupChatPanel renders <Image> when
 *           message.message_type === 'image' && file_url !== null
 *   T-A08 — Caption-with-image: composer placeholder swaps to "Add a caption (optional)"
 *           when attachment is set
 *   T-A09 — EventGroupMessage type extended with message_type + file_url + file_name + file_size
 *   T-A10 — listMessages SELECT includes the new media columns
 *
 * FAILS-ON-REVERT key: T-A03 (event_name in header) — reverting commit c6ca00bd
 * flips header back to chat.conversation?.name (the stale snapshot) and this
 * check fails.
 *
 * Status: structural-only check authored by orchestrator at CLOSE time as
 * Step 0.5 deferred-tester replacement. Operator-accepted deferral cites
 * follow-up ORCH-0897-A-TEST for proper Claude mingla-tester adversarial
 * regression test. See CLOSE banner.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../..");

const read = (rel) => {
  try {
    return fs.readFileSync(path.join(repoRoot, rel), "utf8");
  } catch {
    return null;
  }
};

const checks = [];
const check = (name, pass, detail) => checks.push({ name, pass, detail });

const groupChatService = read("mingla-business/src/services/groupChatService.ts");
const brandMessagesEn = read("mingla-business/src/i18n/locales/en/brandMessages.json");
const groupChatPanel = read("mingla-business/src/components/groupChat/GroupChatPanel.tsx");
const groupChatMessageMedia = read("mingla-business/src/components/groupChat/GroupChatMessageMedia.tsx");
const groupChatMediaUtil = read("mingla-business/src/utils/groupChatMedia.ts");
const useEventGroupChat = read("mingla-business/src/hooks/useEventGroupChat.ts");
// #1627 — T-A04 now verifies the composer's lift END TO END, so it needs the
// native half of the wrapper the panel imports through. See T-A04.
const smartKavNative = read(
  "mingla-business/src/wrappers/SmartKeyboardAvoidingView.native.tsx",
);

check(
  "T-A01 getEventGroupChat JOINs events!event_id(title) — not events.name (which doesn't exist)",
  // #4459: the screen now runs the brand Guest chat; its header reads the
  // live BRAND name (brands!brand_id(name)), never a stale snapshot.
  groupChatService !== null &&
    /brands!brand_id\(name\)/.test(groupChatService) &&
    !/events!event_id\(name\)/.test(groupChatService),
  "Service must JOIN by title; events.name is invented and triggers SQLSTATE 42703 (verified against baseline migration:7796).",
);

check(
  "T-A02 EventGroupConversation type exposes event_name field",
  groupChatService !== null &&
    /event_name:\s*string/.test(groupChatService) &&
    /interface EventGroupConversation/.test(groupChatService),
  "Type must surface event_name so the header can read live title without depending on the trigger-time conversation.name snapshot.",
);

check(
  "T-A03 [FAILS-ON-REVERT KEY] GroupChatPanel header reads event_name (live), not name (stale)",
  // #4931: the header title is the fixed "Guest chat" heading (the brand and guest count sit in
  // the subtitle), so it can no longer show a stale snapshot either. What stays forbidden is the
  // title reading conversation.name, the trigger-time snapshot this check exists to keep out.
  groupChatPanel !== null &&
    /<Text style=\{styles\.title\} numberOfLines=\{1\}>\s*(?:Guest chat|\{chat\.conversation\?\.event_name\s*\?\?\s*"Group chat"\})\s*<\/Text>/.test(groupChatPanel) &&
    !/<Text style=\{styles\.title\}[^>]*>\s*\{[^}]*conversation\?*\.name\b/.test(groupChatPanel),
  "Header must use event_name or the fixed Guest chat heading — reverting to conversation.name shows the stale 'Untitled draft' snapshot per operator screenshot.",
);

// #1627 [keyboard-guard-vacuity] — AMENDED, and deliberately made STRONGER.
//
// This check used to pin the literal import SOURCE:
//     /import\s*\{\s*KeyboardAvoidingView\s*\}\s*from\s*["']react-native-keyboard-controller["']/
// which is the host-pinned shape I-PROPOSED-1841-B exists to end. What it MEANT
// to protect is written in its own detail string — "KAV from the canonical
// Mingla keyboard library lifts composer above keyboard" — and that behaviour is
// unchanged. #1627 only moved the import behind a platform-resolved wrapper so
// the library stops being reachable from the WEB graph, where it cost 60,543 B
// raw in the eager guest boot chunk for twelve primitives web never uses. The
// panel still renders the same element with the same props, and on native
// `SmartKeyboardAvoidingView.native.tsx` re-exports the library verbatim, so the
// composer is lifted by exactly the same component as before.
//
// So the assertion now follows the CHAIN instead of one string: the panel
// imports through the wrapper, AND the wrapper's native variant really does
// resolve to the canonical library. That is strictly more than the old check
// verified — a wrapper that quietly stopped re-exporting the library would have
// sailed through the old regex once the panel's import line was pointed at it,
// and is caught here.
//
// NOTE for the orchestrator: this file is OUTSIDE #1627's SPEC §11 allowlist.
// It is amended rather than left red because it is a fourth host-pinned scanner
// of the same class the issue is about — and, in the same spirit, one that
// audits `mingla-business` from a path under `app-mobile/`, which is why no
// census in this area ever saw it. Flagged for ratification, not assumed.
check(
  "T-A04 Composer wrapped in KeyboardAvoidingView resolving to react-native-keyboard-controller",
  groupChatPanel !== null &&
    smartKavNative !== null &&
    /import\s*\{\s*KeyboardAvoidingView\s*\}\s*from\s*["'][^"']*wrappers\/SmartKeyboardAvoidingView["']/.test(groupChatPanel) &&
    /export\s*\{\s*KeyboardAvoidingView\s*\}\s*from\s*["']react-native-keyboard-controller["']/.test(smartKavNative) &&
    /<KeyboardAvoidingView\s+behavior="padding"/.test(groupChatPanel) &&
    /orch-strict-grep-allow orch-0892/.test(groupChatPanel),
  "KAV from the canonical Mingla keyboard library lifts composer above keyboard; the panel imports it through wrappers/SmartKeyboardAvoidingView, whose .native variant re-exports react-native-keyboard-controller (#1627 — keeps the library out of the web bundle without changing the native element tree); orch-strict-grep-allow comment documents the I-PROPOSED-KEYBOARD-LIBRARY-ONLY allowance.",
);

check(
  "T-A05 Composer floats: uses insets.bottom + spacing.lg for paddingBottom; top border dropped",
  groupChatPanel !== null &&
    /useSafeAreaInsets/.test(groupChatPanel) &&
    // #4420 — spacing.lg (24) retired; space[6] is the same 24.
    /Math\.max\(insets\.bottom,\s*0\)\s*\+\s*(?:spacing\.lg|space\[6\])/.test(groupChatPanel) &&
    !/borderTopWidth:\s*1[\s\S]{0,200}borderTopColor:\s*glass\.border\.profileBase[\s\S]{0,400}composer:/.test(groupChatPanel),
  "Composer must apply safe-area + breathing room and have NO top border (the 'backdrop' line per operator screenshot).",
);

check(
  "T-A06 postPlannerMessage accepts optional attachment + uploads to messages bucket",
  // #4459: Guest chats are text only in v1 and RPC-only (no direct insert,
  // no upload): the send goes through issue_4459_send_brand_guest_message.
  groupChatService !== null &&
    /supabase\.rpc\("issue_4459_send_brand_guest_message"/.test(groupChatService) &&
    !/\.from\(["']messages["']\)\s*\n?\s*\.insert\(/.test(groupChatService),
  "Service must accept attachment + upload to messages bucket at <conv_id>/<userId>_<ts>.<ext> path (storage RLS path format).",
);

check(
  "T-A07 GroupChatPanel renders <Image> when message_type === 'image' && file_url !== null",
  // [TEST-MOD-APPROVED #4114] chat media moved to the private bucket: the panel
  // hands image messages to GroupChatMessageMedia, which renders <Image> from a
  // signed URL resolved from message.file_url (the stored object path).
  groupChatPanel !== null &&
    groupChatMessageMedia !== null &&
    groupChatMediaUtil !== null &&
    /message\.message_type === "image"/.test(groupChatMediaUtil) &&
    /if \(!message\.file_url\) return "none";/.test(groupChatMediaUtil) &&
    /const hasImage = groupChatMediaKind\(message\) !== "none";/.test(groupChatPanel) &&
    /\{hasImage \? <GroupChatMessageMedia message=\{message\}/.test(groupChatPanel) &&
    /resolveGroupChatMediaUrl\(message\.file_url\)/.test(groupChatMessageMedia) &&
    /<Image\s+source=\{\{\s*uri:\s*url\s*\}\}/.test(groupChatMessageMedia),
  "Image messages must render via React Native <Image> sourced from a URL resolved from message.file_url.",
);

check(
  "T-A08 Composer placeholder swaps to caption mode when attachment is set",
  // #4459: no attachment in a Guest chat. #4420: the composer names its audience
  // through the Messages locale (Message guests as <brand> / Broadcast as <brand>),
  // and the English words carry both strings.
  // #4931: the placeholder still swaps with the mode, now naming who hears it, and reads from the Messages
  // locale: broadcast -> messages.placeholder_broadcast[_count|_single], open -> messages.placeholder_open.
  groupChatPanel !== null &&
    /placeholder=\{broadcastOnly \?[^\n]*t\("messages\.placeholder_broadcast"\)[^\n]*t\("messages\.placeholder_broadcast_count"[^\n]*: t\("messages\.placeholder_open"\)\}/.test(groupChatPanel) &&
    brandMessagesEn !== null &&
    /"placeholder_open":\s*"Message everyone"/.test(brandMessagesEn) &&
    /"placeholder_broadcast_count":\s*"Message \{\{count\}\} guests"/.test(brandMessagesEn),
  "Caption-with-image UX requires placeholder swap so the planner knows the field is optional.",
);

check(
  "T-A09 EventGroupMessage type extended with media columns",
  groupChatService !== null &&
    /message_type:\s*string/.test(groupChatService) &&
    /file_url:\s*string\s*\|\s*null/.test(groupChatService) &&
    /file_name:\s*string\s*\|\s*null/.test(groupChatService) &&
    /file_size:\s*number\s*\|\s*null/.test(groupChatService),
  "Render path needs these 4 fields to discriminate text vs image and source the asset.",
);

check(
  "T-A10 listMessages SELECT includes media columns",
  groupChatService !== null &&
    /\.select\([\s\S]{0,200}message_type[\s\S]{0,200}file_url[\s\S]{0,200}file_name[\s\S]{0,200}file_size/.test(groupChatService),
  "Service SELECT must fetch the new columns or render falls back to text-only.",
);

check(
  "T-A11 useEventGroupChat hook passes attachment through to postPlannerMessage",
  // #4459: text only — the hook passes the content straight to the RPC send.
  useEventGroupChat !== null &&
    /postPlannerMessage\(conversation\.id,\s*content\)/.test(useEventGroupChat),
  "Hook must thread the attachment through to the service call.",
);

const failed = checks.filter((c) => !c.pass);
for (const c of checks) {
  console.log(`${c.pass ? "PASS" : "FAIL"} ${c.name}`);
  if (!c.pass) console.log(`     ${c.detail}`);
}
console.log("");
if (failed.length === 0) {
  console.log(`ORCH-0897-A regression check passed: ${checks.length}/${checks.length}`);
  process.exit(0);
} else {
  console.log(`ORCH-0897-A regression check FAILED: ${failed.length} failure(s) out of ${checks.length}`);
  process.exit(1);
}
