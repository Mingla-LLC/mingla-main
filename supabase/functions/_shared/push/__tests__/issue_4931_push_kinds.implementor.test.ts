// MINGLA-INVARIANT: I-4931-PUSH-KIND-HAS-ROW | issue #4931 | Every notification kind the code or a migration can send has exactly one row in the push kinds table; a new kind without a row fails here.
// MINGLA-INVARIANT: I-4931-PUSH-LINK-INSTALLED-APPS | issue #4931 | Every push link opens in the app versions already on phones: each row's link is run through the apps' own link code, with full and with minimal data.
// MINGLA-INVARIANT: I-4931-ROW-OPENS-LIKE-ITS-PUSH | issue #4931 | For every kind, the saved row and the push open the same place in the app that shows them. (The two payment kinds also carry a private web page, in the push only.)
// MINGLA-INVARIANT: I-4931-SHORT-LINE | issue #4931 | Every kind has a line under its title of 32 characters or fewer.
// MINGLA-INVARIANT: I-4931-PUSH-NAMES-ITS-BRAND | issue #4931 | A Host push never opens "whichever brand is on screen": its link names a brand or an item, or there is no link.
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { dispatchPushData, PUSH_KINDS, withPushLink } from "../pushKinds.ts";
import { explorerKinds } from "../kinds/explorer.ts";
import { hostKinds } from "../kinds/host.ts";
import { staffKinds } from "../kinds/staff.ts";
import { chatMomentsKinds } from "../kinds/chatMoments.ts";
import { guestMomentsKinds } from "../kinds/guestMoments.ts";
import { hostMomentsKinds } from "../kinds/hostMoments.ts";
import { staffMomentsKinds } from "../kinds/staffMoments.ts";
import { saveInboxRow } from "../inboxRow.ts";
import { SHORT_LINES } from "../shortLines.ts";
import { ownSenderMessage, resolveOneSignalApp } from "../../push-utils.ts";
import { parseDeepLink, typeFallbackDestination } from "../../../../../app-mobile/src/services/deepLinkService.ts";

const ROOT = new URL("../../../../../", import.meta.url);
const read = (path: string) => Deno.readTextFileSync(new URL(path, ROOT));

// ── The Host app's own link code, without its router, store and database ──────────────────
async function hostRouting() {
  // In memory: this lane may read but not write.
  const inline = (code: string) => `data:application/typescript,${encodeURIComponent(code)}`;
  const at = (path: string) => inline(read(`mingla-business/src/${path}`));
  const source = read("mingla-business/src/services/businessNotificationRouting.ts")
    .replace(/^import \{ useRouter \}.*$/m, "const useRouter: any = null;")
    .replace(/^import \{ supabase \}.*$/m, "const supabase: any = null;")
    .replace(/^import \{ mixpanelService \}.*$/m, "const mixpanelService: any = null;")
    .replace(/^import \{ useCurrentBrandStore \}.*$/m, "const useCurrentBrandStore: any = { getState: () => ({ currentBrand: null }) };")
    .replace('"../utils/routeForEventRow"', `"${at("utils/routeForEventRow.ts")}"`)
    .replace('"../constants/supportHostFacing"', `"${at("constants/supportHostFacing.ts")}"`);
  return await import(inline(source)) as {
    parseBusinessDeepLink: (link: string) => string | null;
    resolveBusinessNavTarget: (data: Record<string, unknown>) => string;
  };
}
const host = await hostRouting();
const opensInHost = (data: Record<string, unknown>) => host.resolveBusinessNavTarget(data);
// deno-lint-ignore no-explicit-any
const opensInExplorer = (data: Record<string, unknown>): any =>
  (typeof data.deepLink === "string" ? parseDeepLink(data.deepLink) : null) ??
    typeFallbackDestination(String(data.type), data);

// ── Data ─────────────────────────────────────────────────────────────────────────────
const id = (n: number) => `49310000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ID = {
  brandId: id(1), eventId: id(2), orderId: id(3), guestId: id(4), registrationId: id(5), conversationId: id(6),
  messageId: id(7), cardId: id(8), requestId: id(9), payoutId: id(10), disputeId: id(11), discountId: id(12),
  venueId: id(13), contractId: id(14), inviteId: id(15), bookingId: id(16), ticketId: id(17), threadId: id(18),
  userId: id(19), sessionId: id(20), actorId: id(21), planId: id(22), enquiryId: id(23), reservation_id: id(24),
  waitlist_id: id(25), subscription_id: id(26), form_id: id(27),
};

// ── 1. Every kind has a row ─────────────────────────────────────────────────────────────
function* sources(dir: URL): Generator<URL> {
  for (const entry of Deno.readDirSync(dir)) {
    if (entry.isDirectory) {
      if (entry.name !== "__tests__" && entry.name !== "node_modules") yield* sources(new URL(`${entry.name}/`, dir));
    } else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) yield new URL(entry.name, dir);
  }
}
const withoutComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

/** Strings that look like a kind but never reach a phone. */
const NOT_A_PUSH = new Set([
  // Email or in-app only.
  "admin.team_mention", "admin.support_staff_ticket", "admin.support_assigned", "admin.support_overdue",
  "admin.product_signal_assigned", "admin.product_signal_progress", "business.community_reply",
  "business.brand_enquiry_nudge", "buyer_event_updated", "buyer_venue_order_receipt", "buyer_door_receipt",
  "buyer_till_receipt", "buyer_till_refund_failed", "buyer_venue_order_sold_out", "buyer_ticket_sent", "venue_waitlist_joined",
  "venue_membership_lapsed", "venue_membership_paid", "venue_membership_ended",
  // The older name some senders keep inside `data`; the push's own type replaces it.
  "friend_request", "pair_request", "pair_accepted", "collaboration_invite_response",
  // Settings a person switches, and the queue guest moments go through.
  "friend_requests", "messages", "collaboration_invites", "reminders", "marketing", "loyalty_updates", "legacy_quiet_hours_push",
  // Not notifications: audit words, web addresses, a sign-in link, the start of a name.
  "admin.provider_read.succeeded", "admin.provider_read.success", "admin.edge_probe", "stripe.com",
  "business.facebook.com", "business.reddithelp.com", "magiclink", "direct", "explorer.support_", "business.support_",
]);

function kindsInCode(): Map<string, string> {
  const found = new Map<string, string>();
  const base = new URL("supabase/functions/", ROOT);
  for (const file of sources(base)) {
    const name = file.href.slice(base.href.length);
    if (name.startsWith("_shared/push/kinds/") || name.startsWith("_shared/push/pushKinds")) continue;
    const code = withoutComments(Deno.readTextFileSync(file));
    const add = (kind: string | undefined) => kind && found.set(kind, name);
    for (const m of code.matchAll(/["'`]((?:business|stripe|creator|consumer|explorer|admin|payee)\.[a-z0-9_.]+)["'`]/g)) add(m[1]);
    if (/notify-dispatch|dispatchNotification|notifyBrandRoles|sendPush/.test(code)) {
      const literal = /\b(?:type|notificationType|NUDGE_TYPE)\s*[:=]\s*(?:[^,;\n]*\?\s*)?["']([a-z][a-z0-9_]+)["'](?:\s*:\s*["']([a-z0-9_]+)["'])?/g;
      for (const m of code.matchAll(literal)) [m[1], m[2]].forEach(add);
    }
  }
  // The types a preference covers and the ids a kind may carry are lists of kinds too.
  const listOf = (path: string, start: RegExp) => {
    const code = read(path);
    const from = code.search(start);
    assert(from > 0, `${path}: list not found`);
    for (const m of code.slice(from, code.slice(from).search(/\n\s*\};/) + from)
      .matchAll(/^\s{2,4}"?([a-z][a-z0-9_.]+)"?:/gm)) found.set(m[1], path);
  };
  listOf("supabase/functions/notify-dispatch/index.ts", /const typeToPreference/);
  listOf("supabase/functions/_shared/notifyV2.ts", /const CONSUMER_PROVIDER_SAFE_KEYS/);
  return found;
}

function kindsInMigrations(): Map<string, string> {
  const found = new Map<string, string>();
  const dir = new URL("supabase/migrations/", ROOT);
  const names = [...Deno.readDirSync(dir)].map((e) => e.name).filter((n) => n.endsWith(".sql")).sort();
  for (const name of names) {
    const sql = Deno.readTextFileSync(new URL(name, dir)).replace(/--.*$/gm, "");
    for (const m of sql.matchAll(/'((?:business|creator|consumer|explorer)\.[a-z][a-z0-9_]*(?:\.[a-z0-9_]+)*)'/g)) found.set(m[1], name);
    for (const insert of sql.matchAll(/INSERT INTO (?:public\.)?"?notification_categories"?[\s\S]*?(?:ON CONFLICT|;\s*\n)/gi)) {
      for (const row of insert[0].matchAll(/\(\s*'([a-z][a-z0-9_.]+)'([\s\S]*?)(?=\n\s*\(\s*'|ON CONFLICT|;\s*$|$)/g)) {
        if (/ARRAY\s*\[[^\]]*'push'|'\{[^}]*push/.test(row[2])) found.set(row[1], name);
      }
    }
  }
  return found;
}

Deno.test("every kind the code or a migration can send has one row", () => {
  const code = kindsInCode();
  const sql = kindsInMigrations();
  // The collector itself still sees the kinds it is meant to see.
  for (const kind of ["friend_request_received", "session_card_locked", "session_plan_scheduled", "rsvp_pass", "business.order_paid", "board_card_voted", "re_engagement_7d"]) {
    assert(code.has(kind), `the collector lost ${kind}`);
  }
  for (const kind of ["creator.gig.offer", "consumer.local.paid", "buyer_event_reminder", "business.gig.interest", "stay_payment_required"]) {
    assert(sql.has(kind) || code.has(kind), `the collector lost ${kind}`);
  }
  assert(code.size + sql.size > 250);
  const missing = [...code, ...sql].filter(([kind]) => !PUSH_KINDS[kind] && !NOT_A_PUSH.has(kind));
  assertEquals(missing, [], "add a row in _shared/push/kinds for each of these");
  // Stripe's warning name is built from the days left.
  const days = /const DEADLINE_TIERS = \[([^\]]+)\]/.exec(read("supabase/functions/_shared/stripeKycReminderSchedule.ts"))![1];
  for (const day of days.split(",")) assert(PUSH_KINDS[`stripe.deadline_warning_${day.trim()}d`], day);
  const nudge = /NUDGE_TYPE = "([^"]+)"/.exec(read("supabase/functions/explorer-save-nudge/nudge.ts"))![1];
  assert(PUSH_KINDS[nudge], nudge);
});

/** Pushes the team writes, and the alerts it builds. They make a sound (Seth, 24 Dec 2026); the marketing switch still stops them. */
const TO_EVERYONE = ["mingla_updates", "business.mingla_update", "custom_alert", "business.custom_alert"];
/** #5022: a reminder to use a reward is a promo too, by the approved loyalty design. */
const PROMOS = [...TO_EVERYONE, "loyalty_reward_ending"];

Deno.test("no kind has two rows; only news, pushes to everyone and the reward reminder are promos", () => {
  assertEquals(Object.keys(PUSH_KINDS).length,
    [explorerKinds, hostKinds, staffKinds, guestMomentsKinds, chatMomentsKinds, hostMomentsKinds, staffMomentsKinds].reduce((n, rows) => n + Object.keys(rows).length, 0));
  for (const [kind, row] of Object.entries(PUSH_KINDS)) {
    assertEquals(row.purpose === "promo", row.channel === "news" || PROMOS.includes(kind), kind);
  }
});

// ── 2. Every link opens ─────────────────────────────────────────────────────────────────
const full = (kind: string) => withPushLink(kind, { ...ID, notificationId: id(99), eventKind: "event" });
const bare = (kind: string) => withPushLink(kind, { notificationId: id(99) });

Deno.test("Explorer: every link opens in the installed app, with all the ids and with none", () => {
  for (const kind of Object.keys(explorerKinds)) {
    for (const data of [full(kind), bare(kind)]) {
      assertEquals(data.type, kind);
      if (data.deepLink !== undefined) assert(parseDeepLink(String(data.deepLink)), `${kind}: ${data.deepLink} opens nothing`);
      assert(opensInExplorer(data), kind);
    }
  }
});

Deno.test("Host: every link opens in the installed app and names its brand or its item", () => {
  const anyBrand = /^mingla-business:\/\/(payments|brand\/?$|home)/;
  for (const kind of [...Object.keys(hostKinds), ...Object.keys(staffKinds)]) {
    // The sender's own link must not matter where the row decides.
    for (const data of [full(kind), bare(kind)]) {
      assertEquals(data.type, kind);
      const link = data.deepLink as string | undefined;
      if (link !== undefined) {
        assert(host.parseBusinessDeepLink(link), `${kind}: ${link} opens nothing`);
        assert(!anyBrand.test(link), `${kind}: ${link} opens whichever brand is on screen`);
        assert(!/\/door$|undefined|null/.test(link), `${kind}: ${link}`);
      }
      assert(opensInHost(data).startsWith("/"), kind);
    }
  }
});

Deno.test("Host: a push about a brand carries the brand's id", () => {
  const perPerson = /^business\.(support_|community_|mingla_update|team_(message|group|mention|decision|due)|partner_)|^stripe\.partner_/;
  for (const kind of Object.keys(hostKinds).filter((k) => !perPerson.test(k))) {
    const legacy = dispatchPushData({ data: {}, type: kind, brandId: ID.brandId });
    assertEquals(withPushLink(kind, legacy).brandId, ID.brandId, kind);
    assertEquals(withPushLink(kind, { brand_id: ID.brandId }).brandId, ID.brandId, kind);
  }
  // The two doors every one of them goes through pass it on.
  assert(/brandId, actorId, relatedId, relatedType, deepLink \}\)/.test(read("supabase/functions/notify-dispatch/index.ts")));
  assert(read("supabase/functions/notify-outbox-drain/index.ts").includes("{ brand_id: row.brand_id }"));
  assert(read("supabase/functions/_shared/notifyV2.ts").includes("{ brandId: input.brand_id }"));
});

Deno.test("every kind has a short line that fits, and only news and staff alerts share a row", () => {
  for (const [kind, row] of Object.entries(PUSH_KINDS)) {
    assert(row.short.trim().length > 0 && [...row.short].length <= 32, `${kind}: "${row.short}"`);
    // A push the team wrote joins the one news row, unless it is Important.
    if (kind === "mingla_updates" || kind === "business.mingla_update") {
      assert(typeof row.stack === "function");
      assertEquals([row.stack({}), row.stack({ importance: "news" }), row.stack({ importance: "important" })], ["mingla_news", "mingla_news", null], kind);
      continue;
    }
    assertEquals(row.stack, kind in staffKinds || kind in staffMomentsKinds ? "mingla_team" : undefined, kind);
  }
});

Deno.test("every kind: the saved row and the push open the same place", async () => {
  for (const kind of Object.keys(PUSH_KINDS)) {
    for (const ids of [ID, {}]) {
      const data = { ...ids, type: kind };
      // deno-lint-ignore no-explicit-any
      let row: any = null;
      const saved = await saveInboxRow({
        from: () => ({
          select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: null, error: null }) }) }),
          insert: (r) => ({ select: () => ({ single: () => Promise.resolve({ data: { id: id(99), ...(row = r) }, error: null }) }) }),
        }),
        rpc: () => Promise.resolve({ data: null, error: null }),
      }, { userId: ID.userId, kind, title: "t", body: "b", data, key: null });
      assert(saved.ok, kind);
      const push = ownSenderMessage({ targetUserId: ID.userId, rowId: saved.id, title: "t", body: "b", data }, false).data as Record<string, unknown>;
      assertEquals([row.type, row.data.deepLink, row.deep_link], [kind, push.deepLink, push.deepLink ?? null], kind);
      const { notificationId, recipientId: _phone, ...shared } = push;
      assertEquals([notificationId, row.data], [id(99), shared], kind);
      const opens = resolveOneSignalApp(kind) === "business" ? opensInHost : opensInExplorer;
      assertEquals(opens(row.data), opens(push), kind);
    }
  }
});

// ── 3. The plan's destinations ───────────────────────────────────────────────────────────
const dispatched = (type: string, data: Record<string, unknown>, beside: Record<string, unknown> = {}) =>
  withPushLink(type, dispatchPushData({ data, type, ...beside }));

Deno.test("Explorer: the taps this fixes on the server", () => {
  const page = (kind: string, id: string) => ({ kind: "purchase", purchaseKind: kind, purchaseId: id, door: false });
  const cases: Array<[Record<string, unknown>, Record<string, unknown>]> = [
    [withPushLink("buyer_purchase_confirmation", { order_id: ID.orderId, event_id: ID.eventId }), page("order", ID.orderId)],
    [withPushLink("rsvp_pass", { rsvpId: ID.registrationId, deepLink: "https://host.usemingla.com/e/a/b" }), page("rsvp", ID.registrationId)],
    [withPushLink("rsvp_approved", { rsvp_id: ID.registrationId, event_id: ID.eventId }), page("rsvp", ID.registrationId)],
    [withPushLink("offering_invitation", { event_id: ID.eventId }), { kind: "route", path: `/event/${ID.eventId}` }],
    [withPushLink("buyer_reservation_changed", { reservation_id: ID.reservation_id }), page("reservation", ID.reservation_id)],
    [dispatched("installment_reminder", { orderId: ID.orderId }), page("order", ID.orderId)],
    [dispatched("installment_pay_link", { orderId: ID.orderId, deepLink: "https://host.usemingla.com/pay/x" }), page("order", ID.orderId)],
    [dispatched("friend_request_accepted", { type: "friend_accepted", accepterId: ID.userId }), { kind: "profile", userId: ID.userId }],
    [dispatched("pair_request_received", { type: "pair_request", requestId: ID.requestId }), { kind: "page", page: "connections", params: { tab: "requests" } }],
    [dispatched("paired_user_saved_card", { deepLink: "mingla://discover?paired=true" }, { actorId: ID.actorId }), { kind: "profile", userId: ID.actorId }],
    [withPushLink("creator.referral.tier_up", { deepLink: "mingla-business://promoting" }), { kind: "route", path: "/earnings" }],
  ];
  for (const [data, want] of cases) {
    const got = opensInExplorer(data);
    for (const [key, value] of Object.entries(want)) assertEquals(got[key], value, `${data.type}: ${key} of ${JSON.stringify(got)}`);
  }
});

Deno.test("Host: the taps this fixes on the server", () => {
  const { brandId, eventId, orderId, discountId, venueId, planId } = ID;
  const beside = { brandId };
  const cases: Array<[Record<string, unknown>, string]> = [
    [dispatched("business.order_paid", { eventId, orderId, eventKind: "event" }, beside), `/event/${eventId}/orders/${orderId}`],
    [dispatched("business.installment_failed", { eventId, orderId }, { ...beside, deepLink: `mingla-business://trip/${eventId}/money` }), `/trip/${eventId}/money`],
    [dispatched("business.installment_at_risk", { orderId }, beside), `/brand/${brandId}/payments`],
    [dispatched("business.payout_paid", {}, { ...beside, deepLink: "mingla-business://payments" }), `/brand/${brandId}/payments`],
    [dispatched("business.account_status_changed", {}, beside), `/brand/${brandId}/payments`],
    [dispatched("business.dispute_opened", {}, beside), `/brand/${brandId}/payments`],
    [dispatched("business.discount_ended", {}, { ...beside, relatedId: discountId, relatedType: "discount" }), `/brand/${brandId}/discounts?focus=${discountId}`],
    [dispatched("business.claim_decision", { venueId }, beside), `/brand/${brandId}/listing`],
    [dispatched("business.partner_transfer_completed", {}, { ...beside, deepLink: "mingla-business://partner/brands" }), "/partner/earnings"],
    [dispatched("business.ad_ended", { plan_id: planId }, beside), `/(tabs)/marketing/ads/${planId}?by=plan&brand=${brandId}`],
    // A door sale's stored link opens the event page; without it the app opens the door.
    [dispatched("business.door_tap_paid_unseen", { eventId }, { ...beside, deepLink: `mingla-business://event/${eventId}/door` }), `/event/${eventId}/door`],
  ];
  for (const [data, want] of cases) assertEquals(opensInHost(data), want, String(data.type));
  assertEquals(dispatched("business.claim_decision", { venueId }, beside).deepLink, `mingla-business://brand/${brandId}/listing?venue=${venueId}`);
});

Deno.test("the sender's own data wins over what it passed beside it, and an unsafe id never reaches a link", () => {
  const data = dispatchPushData({
    data: { orderId: "mine", brandId: null }, type: "business.order_paid",
    brandId: ID.brandId, relatedId: ID.orderId, relatedType: "order",
  });
  assertEquals([data.orderId, data.brandId, data.type], ["mine", ID.brandId, "business.order_paid"]);
  const link = withPushLink("business.order_paid", { eventId: ID.eventId, orderId: "x/../../payments?a=1" }).deepLink;
  assertEquals(link, `mingla-business://event/${ID.eventId}`);
});

// ── 4. Buttons, pictures and the invitation's claim ───────────────────────────────────────────
Deno.test("Accept and Decline only where they do something", () => {
  const buttons = [{ id: "accept", text: "Accept" }, { id: "decline", text: "Decline" }];
  const message = (type: string) => ownSenderMessage({ targetUserId: ID.userId, rowId: id(99), title: "t", body: "b", buttons, data: { ...ID, type } }, false);
  for (const type of ["friend_request_received", "pair_request_received", "collaboration_invite_received"]) {
    assertEquals(message(type).buttons, buttons, type);
  }
  for (const type of ["trial_ending", "business.order_paid", "direct_message_received"]) assertEquals(message(type).buttons, undefined, type);
});

Deno.test("pictures: the person who wrote, the brand when it writes, the event for an order, none for money", () => {
  const picture = (type: string, data: Record<string, unknown> = ID) =>
    ownSenderMessage({ targetUserId: ID.userId, rowId: id(99), title: "t", body: "b", data: { ...data, type } }, false).picture;
  assertEquals(picture("direct_message_received"), { of: "person", id: ID.actorId });
  assertEquals(picture("board_message_received", { brandId: ID.brandId }), { of: "brand", id: ID.brandId });
  assertEquals(picture("business.order_paid"), { of: "event", id: ID.eventId });
  for (const [kind, row] of Object.entries(PUSH_KINDS)) if (row.channel === "money") assertEquals(row.picture, undefined, kind);
});

Deno.test("an invitation's own data is left exactly as it was claimed", () => {
  const data = { event_id: ID.eventId, category_key: "offering_invitation", offering_attempt_id: id(50) };
  const before = JSON.stringify(data);
  const message = ownSenderMessage({ targetUserId: ID.userId, rowId: id(99), title: "t", body: "b", data }, false);
  assertEquals(JSON.stringify(data), before);
  assertEquals((message.data as Record<string, unknown>).deepLink, `mingla://event/${ID.eventId}`);
});

Deno.test("Host and staff rows go to the Host app, except those still routed by name to Explorer", () => {
  const throughExplorer = Object.keys({ ...hostKinds, ...staffKinds }).filter((k) => resolveOneSignalApp(k) !== "business").sort();
  assertEquals(throughExplorer, [
    "source_refund_brand_state", "stay_reconciliation_attention", "stay_request_action_needed",
    "venue_request_action_needed", "venue_request_received",
  ]);
  assertEquals(Object.keys(explorerKinds).filter((k) => resolveOneSignalApp(k) === "business"), []);
});

Deno.test("every short line is written in each of the app's languages, and fits", () => {
  const english = [...new Set(Object.values(PUSH_KINDS).map((kind) => kind.short))].sort();
  assertEquals(Object.keys(SHORT_LINES).length, 27);
  for (const [language, lines] of Object.entries(SHORT_LINES)) {
    assertEquals(Object.keys(lines).sort(), english, language);
    for (const line of Object.values(lines)) assert(line.trim() === line && line.length > 0 && line.length <= 45, `${language}: ${line}`);
  }
});
