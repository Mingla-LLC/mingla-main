// MINGLA-INVARIANT: I-4931-NEVER-GUESS-WORDS | issue #4931 | A message an app wrote is matched to an alert's words only when a sentence made from what the server knows is exactly the same. Otherwise it goes out as the app wrote it.
// #4931: gigs, referrals, reviews, the website builder, ad notices, the app's group alerts and the
// team's alerts follow the words the team chose. Runs the real notify-dispatch; the payloads are what
// the database queues (issue_4931_more_alert_words.implementor.pg17.test.sql).
// FAILS-ON-REVERT: a sender that forgets its words fails "edited words reach the message"; without the
// second try or the queue, "settings that cannot be read" fails.
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { ANNA, calls, db, id, oldProvider, post, queued, reset, type Row, rpcs, SENDER, start, test } from "../../_shared/push/__tests__/issue_4931_inbox_harness.ts";
import { ALERT_WORDS } from "../../_shared/push/alerts.ts";
import { MANY_LANGUAGES } from "../../_shared/push/alerts/types.ts";
import { say } from "../../_shared/push/words.ts";
import { renderCategoryMessage } from "../../_shared/notifyTemplates.ts";
import { type HostAdNotice, renderHostAdNotice, sendHostAdNotices } from "../../_shared/hostAdNotices.ts";
import { HOST_AD_NOTICE_COPY_KEYS, HOST_AD_NOTICE_LOCALES, hostAdNoticeText } from "../../_shared/hostAdNoticeCopy.ts";
import { DISCOVER_CITY_WATCH_COPY } from "../../_shared/discoverCityWatchCopy.ts";
import { appNoticeWords } from "../appNoticeWords.ts";

// deno-lint-ignore no-explicit-any
type Loose = any;
const speak = say as (alert: string, outcome: string, details: Record<string, string>) => ReturnType<typeof say>;
await start("notify-dispatch");
const rows = () => db.notifications ?? [];
const down = () => new Response(JSON.stringify({ message: "down" }), { status: 500, headers: { "content-type": "application/json" } });

/** A message as the queue hands it over. */
function fromQueue(kind: string, payload: Row): Row {
  db.notification_categories = [{ key: kind, active: true, default_channels: ["inapp", "push"] }];
  rpcs.issue_3720_claim_notification_channel = () => ({ outcome: "claimed", deliveryId: id(80), status: "queued", providerMessageId: null });
  rpcs.issue_3720_complete_notification_channel = () => true;
  return { category_key: kind, user_id: ANNA, payload: { push: true, ...payload }, idempotency_key: `q:${kind}`, deep_link: payload.deep_link, queued_at: "2026-12-24T06:00:00.000Z" };
}
const mention = `mingla-business://team/mention/${id(61)}`;
const QUEUED: [string, string, Record<string, string>, Row][] = [
  ["business.gig.accepted", "all", {}, { contract_id: id(50), deep_link: `mingla-business://gigs/${id(51)}` }],
  ["business.gig.cancelled", "creator", { creator: "Ada", amount: "₦25,000", "open again": "" }, { contract_id: id(50), deep_link: `mingla-business://gigs/${id(51)}` }],
  ["business.referral.sale", "all", { name: "Ada", offer: "Friends" }, { deep_link: "mingla-business://referrals" }],
  ["creator.verify.state", "verified", {}, { deep_link: "mingla://creator/setup" }],
  ["consumer.local.application_update", "other", { status: "shortlisted" }, { deep_link: "mingla://locals" }],
  ["business.community_answer", "all", { post: "How do I refund?" }, { post_id: id(52), deep_link: `mingla-business://community/post/${id(52)}` }],
  ["business.site_domain", "activated", { address: "harmattan.example" }, { site_id: id(53), deep_link: `mingla-business://brand/${id(54)}/website` }],
  ["admin.venue_claim", "all", { "venue and city": "Lantern Room, Lagos" }, { mention_id: id(61), deep_link: mention }],
];

test("edited words reach the message in every group, and the original words come back", async () => {
  for (const [kind, outcome, details, more] of QUEUED) {
    const was = speak(kind, outcome, details);
    for (const edited of [false, true]) {
      reset();
      const message = fromQueue(kind, { ...more, ...was });
      const [, title, body] = (ALERT_WORDS as Loose)[kind][outcome];
      rpcs.push_alert_rule_v1 = (asked) =>
        edited && asked.p_outcome === outcome ? { on: true, title: "Edited", body: `Now: ${title} ${body}` } : { on: true };
      const answer = await post("notify-dispatch", message);
      assertEquals(calls.find((c) => c.fn === "push_alert_rule_v1")?.args.p_outcome, outcome, `${kind} says which outcome it is`);
      assertEquals([queued.length, rows().length], [1, 1], `${kind} ${JSON.stringify(answer)}`);
      const want = edited ? ["Edited", `Now: ${was.title} ${was.body}`] : [was.title, was.body];
      assertEquals([queued[0].title, queued[0].body], want, kind);
      assertEquals([rows()[0].title, rows()[0].body], want, kind);
    }
  }
});

const review = () => ({
  userId: ANNA, type: "business.new_review", ...say("business.new_review", "rated", { stars: "5" }), relatedId: id(55), relatedType: "place_review",
  data: { reviewId: id(55), placePoolId: id(56) }, deepLink: "mingla-business://reviews", idempotencyKey: "review-1",
});

test("a review: edited words reach it, and an edit that comes out empty keeps the original", async () => {
  reset();
  rpcs.push_alert_rule_v1 = () => ({ on: true, title: "{stars} stars", body: "Read it." });
  await post("notify-dispatch", review());
  assertEquals([queued[0].title, queued[0].body], ["5 stars", "Read it."]);
  reset();
  rpcs.push_alert_rule_v1 = () => ({ on: true, title: "{open again}", body: "{open again}" });
  await post("notify-dispatch", { ...review(), words: { outcome: "rated", details: { stars: "5", "open again": "" } } });
  assertEquals([queued[0].title, queued[0].body], ["New review", "5★ — see what they said."], "never blank");
});

test("settings that cannot be read for a moment: the message still goes, in the right words", async () => {
  reset();
  let asked = 0;
  rpcs.push_alert_rule_v1 = () => ++asked === 1 ? down() : { on: true, title: "Edited", body: "Yes" };
  await post("notify-dispatch", review());
  assertEquals([asked, queued.length, queued[0].title], [2, 1, "Edited"]);
});

test("settings that stay unreadable: nothing is sent, and the message waits in the queue once", async () => {
  reset();
  rpcs.push_alert_rule_v1 = down;
  for (const _ of [1, 2]) assertEquals((await post("notify-dispatch", review(), 202)).retryPending, true);
  assertEquals([queued.length, oldProvider.length, rows().length, db.notification_outbox.length], [0, 0, 0, 1]);
  const [waiting] = db.notification_outbox;
  assertEquals([waiting.category_key, waiting.user_id, waiting.status], ["legacy_quiet_hours_push", ANNA, "pending"]);
  // The queue sends it again as it was. It is not put in a second time: the queue tries again itself.
  const again = { ...waiting.payload.legacy, queued_at: "2026-12-24T06:00:00.000Z" };
  await post("notify-dispatch", again, 500);
  assertEquals(db.notification_outbox.length, 1);
  rpcs.push_alert_rule_v1 = () => ({ on: true });
  await post("notify-dispatch", again);
  assertEquals([queued.length, rows().length, queued[0].title, queued[0].body], [1, 1, "New review", "5★ — see what they said."]);
  // A sender that tries again itself hears that it did not go.
  rpcs.push_alert_rule_v1 = down;
  await post("notify-dispatch", { ...review(), type: "business.order_paid", ...say("business.order_paid", "plain", { event: "Sundown" }), idempotencyKey: "sale-1" }, 500);
  assertEquals(db.notification_outbox.length, 1);
});

// ── The six the Explorer app writes itself ──────────────────────────────────────────────────────
const token = `x.${btoa(JSON.stringify({ role: "authenticated", sub: SENDER }))}.y`;
const [group, card] = [id(57), id(58)];
/** Each sentence every installed app writes (boardNotificationService.ts), and the outcome it is. */
const APP: [string, string, string, string, Row?][] = [
  ["session_member_joined", "joined", "Ada joined the crew", "Saturday crew just got better — start planning together!"],
  ["session_member_joined", "added", "Ada added you to Saturday crew", "Open the chat to start planning together.", { addedBy: SENDER }],
  ["session_member_left", "all", "Ada left Saturday crew", "The session is still going — keep planning!"],
  ["session_deleted", "all", "Saturday crew was deleted", "Ada deleted the board."],
  ["board_card_saved", "named", "Ada saved a spot", '"Lantern Room" was added to Saturday crew', { savedCardId: card }],
  ["board_card_saved", "plain", "Ada saved a spot", "New experience added to Saturday crew", { savedCardId: card }],
  ["board_card_voted", "yes", "Ada voted 👍", 'on "Lantern Room" in Saturday crew', { savedCardId: card }],
  ["board_card_voted", "no", "Ada voted 👎", 'on "Lantern Room" in Saturday crew', { savedCardId: card }],
  ["board_card_voted", "yes_plain", "Ada voted 👍", "on a card in Saturday crew", { savedCardId: card }],
  ["board_card_voted", "no_plain", "Ada voted 👎", "on a card in Saturday crew", { savedCardId: card }],
  ["board_card_rsvp", "named", "Ada is in!", `RSVP'd to "Lantern Room" in Saturday crew`, { savedCardId: card }],
  ["board_card_rsvp", "plain", "Ada is in!", "RSVP'd to an experience in Saturday crew", { savedCardId: card }],
];
const names = { plan: "Saturday crew", place: "Lantern Room" };

test("each sentence the app writes is known by an exact match, and nothing else is", async () => {
  const known = new Set<string>();
  for (const [type, outcome, title, body, more] of APP) {
    const notice = { type, title, body, data: { senderName: "Ada", ...more } };
    assertEquals(appNoticeWords(notice, names)?.outcome, outcome, `${type} ${outcome}`);
    known.add(`${type}/${outcome}`);
    for (const other of [
      { ...notice, title: `${title}!` }, { ...notice, body: "" }, { ...notice, body: `${body} ` },
      { ...notice, data: { ...notice.data, senderName: "Bisi" } }, { ...notice, data: undefined }, { ...notice, type: "business.order_paid" },
    ]) assertEquals(appNoticeWords(other, names), null, JSON.stringify(other));
    assertEquals(appNoticeWords(notice, { ...names, plan: null }), null, "the group could not be read");
    // Only what the words say has to match: a voted card's place, not a place the message never named.
    const renamed = appNoticeWords(notice, { plan: "Sunday crew", place: "Lantern Room" });
    assertEquals(renamed, null, `${type}: the group was renamed since`);
  }
  const words = ALERT_WORDS as Loose;
  for (const type of new Set(APP.map(([t]) => t))) {
    for (const outcome of Object.keys(words[type])) {
      if ("fixed" in words[type][outcome]) continue;
      assert(known.has(`${type}/${outcome}`), `${type}/${outcome} is a sentence the app writes`);
    }
  }
});

test("an app's own message: edited when we are sure, untouched when we are not, never lost", async () => {
  const type = "board_card_saved", title = "Ada saved a spot", body = '"Lantern Room" was added to Saturday crew';
  const send = async (saved: Row | null, rule: (a: Row) => unknown, status = 200) => {
    reset();
    db.collaboration_sessions = saved ? [{ id: group, name: saved.name }] : [];
    db.board_saved_cards = [{ id: card, card_data: { title: "Lantern Room" } }];
    rpcs.issue_4435_session_notice_check = () => ({ session_exists: true, sender_member: true, recipient_member: true });
    rpcs.push_alert_rule_v1 = rule;
    return await post("notify-dispatch", {
      userId: ANNA, type, title, body, data: { sessionId: group, senderName: "Ada", savedCardId: card }, actorId: SENDER, relatedId: group,
      relatedType: "session", idempotencyKey: "a1", words: { outcome: "plain", details: {} },
    }, status, token);
  };
  // As the database answers: an outcome that was edited, or nothing for a message we could not match.
  const edited = (a: Row) => a.p_outcome === "named" ? { on: true, title: "{place}?", body: "{name} put it in {plan}." } : { on: true };
  await send({ name: "Saturday crew" }, edited);
  assertEquals([queued[0].title, queued[0].body], ["Lantern Room?", "Ada put it in Saturday crew."]);
  await send({ name: "Saturday crew" }, () => ({ on: true }));
  assertEquals([queued[0].title, queued[0].body], [title, body]);
  for (const saved of [{ name: "Sunday crew" }, null]) {
    await send(saved, edited);
    assertEquals([queued[0].title, queued[0].body, calls.find((c) => c.fn === "push_alert_rule_v1")!.args.p_outcome], [title, body, null]);
  }
  await send({ name: "Saturday crew" }, down, 202);
  assertEquals([queued.length, db.notification_outbox.length], [0, 1]);
  const waiting = db.notification_outbox[0].payload.legacy;
  assertEquals([waiting.title, waiting.body, waiting.words.outcome], [title, body, "named"]);
});

// ── Alerts kept in many languages ───────────────────────────────────────────────────────────────
const params = { event: "Rooftop Sundown", app: "Instagram", n: 2, name: "Ada", date: "2 Jan", amount: "₦25,000", spend: "₦40,000", results: 12 };
const NOTICES: [string, string, ...string[]][] = [
  ["business.ad_live", "live_title", "live_body"],
  ...HOST_AD_NOTICE_COPY_KEYS.filter((k) => k.startsWith("reason_") || k === "review_fallback").flatMap((k): [string, string, ...string[]][] => {
    const known = k.startsWith("reason_"), body = known ? [k, k.replace("reason_", "fix_")] : [k];
    return [["business.ad_rejected", "rejected_title", ...body], ["business.ad_part_rejected", "part_rejected_title", ...body, ...known ? ["part_suffix"] : []]];
  }),
  ...HOST_AD_NOTICE_COPY_KEYS.filter((k) => k.startsWith("paused_") && k !== "paused_title").map((k): [string, string, ...string[]] => ["business.ad_paused", "paused_title", k]),
  ["business.ad_credit_low", "credit_low_title", "credit_low_body"], ["business.ad_ended", "ended_title", "ended_returned"], ["business.ad_ended", "ended_title", "ended_nothing"],
  ["business.ad_slow_sales", "slow_title", "slow_body"], ["business.ad_creative_tired", "tired_title", "tired_body"], ["business.ad_last_tickets", "last_title", "last_body"],
];
const adNotice = (type: string, titleKey: string, ...body: string[]) =>
  ({ type, titleKey, bodyKeys: body, params, brandId: id(59), planId: id(60), idempotencyKey: `ad:${type}:${body}`, audience: "ads" }) as unknown as HostAdNotice;

test("every ad notice reads the same from the list as from the translations, and says its language", async () => {
  assertEquals([...MANY_LANGUAGES].sort(), HOST_AD_NOTICE_LOCALES.filter((l) => l !== "en").sort());
  for (const [type, titleKey, ...body] of NOTICES) {
    const text = (locale: Loose) => [titleKey, ...body].map((key) => hostAdNoticeText(locale, key as Loose, params));
    const lines = (locale: string) => { const [first, ...rest] = text(locale); return [first, rest.join(" ")]; };
    for (const locale of HOST_AD_NOTICE_LOCALES) {
      const now = renderHostAdNotice(adNotice(type, titleKey, ...body), locale);
      assertEquals([now.title, now.body], lines(locale));
      const english = speak(type, now.words.outcome, now.words.details);
      assertEquals([english.title, english.body], lines("en"), `${type} ${body}`);
      assertEquals(now.words.language, locale === "en" ? undefined : locale);
    }
  }
});

test("a new city reads the same in every language", async () => {
  assertEquals([...MANY_LANGUAGES].sort(), Object.keys(DISCOVER_CITY_WATCH_COPY).filter((l) => l !== "en").sort());
  for (const lang of [...MANY_LANGUAGES, "en", "FR", "xx", null]) {
    const { push } = renderCategoryMessage("discover_city_plans_live", { lang, city_label: "Lagos" });
    const own = MANY_LANGUAGES.find((l) => l === lang?.toLowerCase());
    const english = speak("discover_city_plans_live", "all", { city: "Lagos" });
    assertEquals(push.words, { ...english.words, ...(own && { language: own }) });
    assertEquals([push.title, push.body], own
      ? [DISCOVER_CITY_WATCH_COPY[own].pushTitle.replaceAll("{{city}}", "Lagos"), DISCOVER_CITY_WATCH_COPY[own].pushBody.replaceAll("{{city}}", "Lagos")]
      : [english.title, english.body]);
  }
});

test("an ad notice: the edit changes the English, and French stays French", async () => {
  for (const [language, title] of [["en", "Edited"], ["fr", hostAdNoticeText("fr", "live_title", params)]]) {
    reset({ language });
    db.brands = [{ id: id(59), account_id: ANNA }];
    rpcs.push_alert_rule_v1 = () => ({ on: true, title: "Edited", body: "{event} on {app}" });
    const notice = adNotice("business.ad_live", "live_title", "live_body");
    await post("notify-dispatch", {
      userId: ANNA, brandId: id(59), type: notice.type, ...renderHostAdNotice(notice, language), data: {}, relatedId: id(60), relatedType: "ad_plan",
      idempotencyKey: `n:${language}`, deepLink: `mingla-business://brand/${id(59)}/ads/${id(60)}`,
    });
    assertEquals(queued[0].title, title, language);
  }
});

test("the ad sender hands over the words with the text", async () => {
  const sent: Row[] = [];
  const answer = (data: unknown) => {
    const q: Loose = new Proxy({}, { get: (_t, name) => name === "then" ? (ok: (v: unknown) => void) => ok({ data, error: null }) : name === "maybeSingle" ? () => Promise.resolve({ data: Array.isArray(data) ? data[0] : data, error: null }) : () => q });
    return q;
  };
  const client = { from: (t: string) => answer(t === "brands" ? { account_id: ANNA } : t === "brand_team_members" ? [] : [{ id: ANNA, preferred_language: "en" }]) };
  await (sendHostAdNotices as Loose)(client, [adNotice("business.ad_live", "live_title", "live_body")], (input: Row) => { sent.push(input); return Promise.resolve({ ok: true }); });
  assertEquals(sent.map((s) => s.words), [{ outcome: "all", details: { event: "Rooftop Sundown", app: "Instagram" } }]);
});

test("the team's card alerts carry their words", async () => {
  const due = renderCategoryMessage("business.team_due", { team_sender: "Ada", team_excerpt: "2 due today", source_kind: "work_card" }).push;
  assertEquals(due.words, { outcome: "all", details: { cards: "2 due today" } });
  const decision = (more: Row) => renderCategoryMessage("business.team_decision", { team_sender: "Ada", source_kind: "work_card", ...more }).push;
  for (const more of [{ team_excerpt: "Pick one", team_card_number: 12 }, { team_excerpt: "Pick one" }, {}]) {
    const now = decision(more), again = speak("business.team_decision", now.words!.outcome, now.words!.details);
    assertEquals([again.title, again.body], [now.title, now.body]);
  }
});
