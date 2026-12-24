// MINGLA-INVARIANT: I-4931-EVENT-MESSAGE-COPY | issue #4931 | The chat copy of a message to an event's guests is written once: to the Guest chat when the database says it took it, else exactly where it goes today.
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { chatCopyForEveryone, writeBlastIntoEventChat } from "./index.ts";
import { dispatchV2, type MinimalClient, providerSafePayload } from "../_shared/notifyV2.ts";
import { pushKind, withPushLink } from "../_shared/push/pushKinds.ts";

// deno-lint-ignore no-explicit-any
type Any = any;
const EVENT = "33333333-3333-4333-8333-333333333333";
const CAMPAIGN = "44444444-4444-4444-8444-444444444444";
const OLD_CHAT = "55555555-5555-4555-8555-555555555555";
const HOST = "66666666-6666-4666-8666-666666666666";
const words: Any = { first_name: "", brand_name: "Night Brand", event_name: "Jazz Night" };
const content = { subject: "Doors", bodyHtml: "", bodyText: "Hi {first_name}, {event_name} opens at 9." };

async function send(answer: Any, query: Any = { kind: "event_buyers", event_id: EVENT }) {
  const wrote: Any[] = [];
  const asked: Any[] = [];
  const db: Any = {
    rpc: (name: string, args: Any) => {
      asked.push([name, args]);
      return answer === "throw" ? Promise.reject(new Error("down")) : Promise.resolve(answer);
    },
    from: (table: string) => {
      const q: Any = { insert: (row: Any) => (wrote.push([table, row]), Promise.resolve({ error: null })) };
      q.select = q.eq = q.in = () => q;
      q.maybeSingle = () => Promise.resolve({ data: { id: OLD_CHAT }, error: null });
      return q;
    },
  };
  await writeBlastIntoEventChat(db, { id: CAMPAIGN, name: "Doors", account_id: HOST } as Any, { query_definition: query } as Any, content, words);
  return { wrote, asked };
}

Deno.test("off, missing or failing: the copy is written where it goes today, word for word", async () => {
  for (const answer of [{ data: "off", error: null }, { data: null, error: { message: "no such function" } }, { data: null, error: null }, "throw"]) {
    assertEquals((await send(answer)).wrote, [["messages", {
      conversation_id: OLD_CHAT,
      sender_id: HOST,
      content: "Announcement: Doors\n\nHi {first_name}, {event_name} opens at 9.",
      message_type: "text",
      marketing_campaign_id: CAMPAIGN,
    }]]);
  }
});

Deno.test("on: the Guest chat gets it, with the blanks filled, and the old chat does not", async () => {
  for (const data of ["posted", "already"]) {
    const { wrote, asked } = await send({ data, error: null });
    assertEquals(wrote, []);
    assertEquals(asked, [["chat_moment_event_copy_v1", {
      p_campaign_id: CAMPAIGN,
      p_event_id: EVENT,
      p_content: "Announcement: Doors\n\nHi, Jazz Night opens at 9.",
    }]]);
  }
});

Deno.test("a message that is not about one event asks nothing", async () => {
  assertEquals(await send({ data: "posted", error: null }, { kind: "all_contacts" }), { wrote: [], asked: [] });
});

Deno.test("the words keep their lines", () => {
  assertEquals(chatCopyForEveryone("Hello {first_name}!\n\nSee you  there .", words), "Hello!\n\nSee you there.");
  // No event card in the message: the database knows the event's name and fills it in.
  assertEquals(chatCopyForEveryone("{event_name} is on", { ...words, event_name: null }), "{event_name} is on");
});

Deno.test("plans and join requests open their chat, pop, and wait for morning", () => {
  for (const kind of ["plan_cancelled", "plan_moved", "group_join_request"]) {
    const row = pushKind(kind);
    assertEquals([row.channel, row.loud, row.night], ["updates", "pop", "wait"]);
    const link = `mingla://chat/${OLD_CHAT}?type=group&messageId=${EVENT}`;
    assertEquals((withPushLink(kind, { deepLink: link, conversationId: OLD_CHAT }) as Any).deepLink, link);
    assertEquals(row.group?.({ conversationId: OLD_CHAT }), `group:${OLD_CHAT}`);
  }
});

Deno.test("Community: a reply is quiet, Mingla's answer is not; both keep the row's words and send ids only", async () => {
  assertEquals([pushKind("business.community_new_reply").loud, pushKind("business.community_answer").loud], ["quiet", "pop"]);
  const saved: Any[] = [];
  const client: Any = {
    from: (table: string) => ({
      select: () => ({ eq: (_: string, key: string) => ({ maybeSingle: () => Promise.resolve({ data: table === "notification_categories" ? { key, active: true, default_channels: ["inapp"] } : null, error: null }) }) }),
      insert: (row: Any) => {
        if (table === "notifications") saved.push(row);
        return { select: () => ({ single: () => Promise.resolve({ data: { id: EVENT }, error: null }) }), then: (r: Any) => r({ error: null }) };
      },
    }),
    rpc: () => Promise.resolve({ data: null, error: null }),
  };
  const payload = { post_id: EVENT, comment_id: CAMPAIGN, title: "Mingla answered your question", body: "How do refunds work" };
  const tell = (category_key: string, deep_link: string) =>
    dispatchV2(client as MinimalClient, { category_key, user_id: HOST, contact: null, idempotency_key: category_key, country_code: null, payload, deep_link } as Any);
  for (const kind of ["business.community_new_reply", "business.community_answer"]) {
    assert((await tell(kind, `mingla-business://community/post/${EVENT}`)).success);
    assertEquals(await tell(kind, "https://elsewhere.test"), { success: false, reason: "deep_link_invalid" });
    assertEquals(providerSafePayload(kind, payload), { post_id: EVENT, comment_id: CAMPAIGN });
  }
  assertEquals(saved.map((r) => [r.type, r.title, r.body]), [
    ["business.community_new_reply", payload.title, payload.body],
    ["business.community_answer", payload.title, payload.body],
  ]);
});
