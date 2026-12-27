// #4931: a push the team wrote. The person's list keeps all of it, the lock screen gets the first
// part, and a host gets an email only when the team asked and the host allows it.
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { ANNA, db, id, post, queued, reset, type Row, rpcs, start, test } from "./issue_4931_inbox_harness.ts";
import { ADMIN_PUSH_DESTINATIONS, adminPushEmailCta, lockScreenText } from "../../adminPushDestinations.ts";
import { parseDeepLink } from "../../../../../app-mobile/src/services/deepLinkService.ts";
import { renderCategoryMessage } from "../../notifyTemplates.ts";
import { resolveIssue3720Contact } from "../../../notify-outbox-drain/index.ts";

await start("notify-dispatch");
const BODY = `Your new payments page is live.\n\nIt shows ${"each payout, what it is for and when it lands. ".repeat(6)}Thank you.`;
const push = (payload: Row = {}, category = "business.mingla_update", link = "mingla-business://(tabs)/home") => {
  reset();
  db.notification_categories = [{ key: category, active: true, is_transactional: true, default_channels: ["inapp", "push", "email"] }];
  rpcs.issue_3720_claim_notification_channel = () => ({ outcome: "claimed", deliveryId: id(80), status: "queued", providerMessageId: null });
  rpcs.issue_3720_complete_notification_channel = () => true;
  return post("notify-dispatch", {
    category_key: category, user_id: ANNA, idempotency_key: "p1", deep_link: link,
    payload: { campaign_id: id(60), push_id: id(61), title: "Payments moved", body: BODY, deep_link: link, ...payload },
  });
};

test("the list keeps the whole message with its line breaks, the phone shows whole words of the start", async () => {
  await push({ importance: "news", todo: "Check your bank.", button: "See payments" });
  const [row] = db.notifications;
  assertEquals(row.body, BODY);
  assertEquals([row.stack, row.data.todo, row.data.button, row.data.importance], ["mingla_news", "Check your bank.", "See payments", "news"]);
  const shown = queued[0].body as string;
  assert(shown.length <= 178 && !shown.includes("\n"));
  const whole = BODY.replace(/\s+/g, " ");
  assert(whole.startsWith(shown) && whole[shown.length] === " ", shown);
});

test("an Important push stands on its own", async () => {
  for (const category of ["business.mingla_update", "mingla_updates"]) {
    await push({ importance: "important" }, category, category === "mingla_updates" ? "mingla://home" : undefined);
    assertEquals(db.notifications[0].stack ?? null, null, category);
  }
});

test("it is emailed only when the team said so", async () => {
  const email = async (payload: Row) =>
    ((await push(payload)).deliveries ?? []).filter((d: Row) => d.channel === "email").length;
  assertEquals([await email({}), await email({ also_email: false }), await email({ also_email: true })], [0, 0, 1]);
  const asked: string[] = [];
  const admin = { rpc: (fn: string) => (asked.push(fn), Promise.resolve({ data: "anna@example.test", error: null })) };
  const contact = (category_key: string, payload: Row) => resolveIssue3720Contact(admin as never, { category_key, user_id: ANNA, payload } as never);
  assertEquals(await contact("business.mingla_update", {}), null);
  assertEquals(await contact("mingla_updates", { also_email: true }), null);
  assertEquals(await contact("business.mingla_update", { also_email: true }), "anna@example.test");
  assertEquals(asked, ["issue_3720_notification_email"]);
});

test("the email says all of it, then what to do, with the button the team named", async () => {
  const payload = { title: "Payments moved", body: BODY, todo: "Check your bank.", button: "See payments", also_email: true };
  const { email } = renderCategoryMessage("business.mingla_update", payload);
  assertEquals(email, { subject: "Payments moved", body: `${BODY}\n\nWhat you need to do\nCheck your bank.` });
  assertEquals(renderCategoryMessage("mingla_updates", payload).email, { subject: "", body: "" });
  const brand = id(5);
  for (const row of ADMIN_PUSH_DESTINATIONS.filter((d) => d.app === "host")) {
    const cta = adminPushEmailCta("business.mingla_update", payload, row.deepLink.replace("<brand>", brand));
    assert(cta?.label === "See payments" && /^https:\/\/host\.usemingla\.com\/[a-z/0-9-]+$/.test(cta.url), `${row.value}: ${cta?.url}`);
  }
  assertEquals(adminPushEmailCta("business.mingla_update", { ...payload, button: "" }, "mingla-business://community"), undefined);
});

test("the lock screen cut never splits a word or an emoji", async () => {
  assertEquals(lockScreenText("Short\n\nmessage"), "Short message");
  assertEquals(lockScreenText("one two three", 7), "one two");
  assertEquals(lockScreenText("one two three", 9), "one two");
  assertEquals(lockScreenText("a".repeat(200)).length, 178);
  const cut = lockScreenText("🎉".repeat(100), 177);
  assertEquals(cut, "🎉".repeat(88));
});

test("the Explorer app opens every place a push can name", async () => {
  const opened = ADMIN_PUSH_DESTINATIONS.filter((d) => d.app === "explorer").map((d) => {
    // deno-lint-ignore no-explicit-any
    const to = parseDeepLink(d.deepLink) as any;
    return `${d.value}: ${to?.kind} ${to?.page}${to?.params?.tab ? ` ${to.params.tab}` : ""}`;
  });
  assertEquals(opened, ["explore: page home", "discover: page discover", "likes: page likes", "tickets: page likes calendar", "profile: page profile"]);
});
