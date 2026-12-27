// Issue #4931: when either person has blocked the other, a friend or pair alert
// sender hands nothing to notify-dispatch, which is the one place the bell row,
// the push and the email are made. The
// same when the block check fails, and that is logged. The caller gets one and
// the same answer, sent to a phone or not, blocked or not, so it never learns
// there is a block.
//
// Drives the four real handlers with a real Request. Take mayAlertEachOther out
// of a sender, or put pushSent back in its answer, and that sender's test fails.
//
//   deno test -A --no-check supabase/functions/__tests__/issue_4931_blocked_pair_alerts.implementor.test.ts

import { assertEquals } from "https://deno.land/std@0.168.0/testing/asserts.ts";

// `serve(handler)` at module scope never binds a port here.
// deno-lint-ignore no-explicit-any
(Deno as any).listen = (): unknown => ({
  addr: { transport: "tcp", hostname: "127.0.0.1", port: 0 },
  close(): void {},
  accept: () => new Promise<never>(() => {}),
  [Symbol.asyncIterator]: () => ({ next: () => new Promise<never>(() => {}) }),
});

const ME = "00000000-0000-4000-8000-000000000001";
const THEM = "00000000-0000-4000-8000-000000000002";
const ASK = "00000000-0000-4000-8000-0000000000aa";
const URL_ = "https://example-test.supabase.co";
type Block = "none" | "blocked" | "error";

async function call(name: string, body: Record<string, unknown>, block: Block, phone = true) {
  const keys = { SUPABASE_URL: URL_, SUPABASE_ANON_KEY: "anon-test", SUPABASE_SERVICE_ROLE_KEY: "service-test" };
  const before = Object.keys(keys).map((k) => [k, Deno.env.get(k)] as const);
  for (const [k, v] of Object.entries(keys)) Deno.env.set(k, v);
  const realFetch = globalThis.fetch;
  const realError = console.error;
  const sent: Record<string, unknown>[] = [];
  const asked: Record<string, unknown>[] = [];
  const logged: string[] = [];
  console.error = (...a: unknown[]) => { logged.push(a.map(String).join(" ")); };
  const json = (v: unknown, status = 200) =>
    Promise.resolve(new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } }));
  globalThis.fetch = ((input: unknown, init?: RequestInit) => {
    const { pathname } = new URL(typeof input === "string" ? input : (input as Request).url ?? String(input));
    if (pathname === "/auth/v1/user") return json({ id: ME, aud: "authenticated", role: "authenticated" });
    if (pathname === "/rest/v1/rpc/has_block_between") {
      asked.push(JSON.parse(String(init?.body)));
      return block === "error" ? json({ message: "database away" }, 500) : json(block === "blocked");
    }
    if (pathname === "/rest/v1/profiles") return json({ display_name: "Ada" });
    if (pathname === "/rest/v1/pair_requests") {
      return json({ id: ASK, sender_id: ME, receiver_id: THEM, status: "pending", visibility: "visible" });
    }
    if (pathname === "/functions/v1/notify-dispatch") {
      sent.push(JSON.parse(String(init?.body)));
      return json({ success: true, pushSent: phone });
    }
    throw new Error(`not expected: ${pathname}`);
  }) as typeof fetch;
  try {
    const { handler } = await import(`../${name}/index.ts`);
    const res: Response = await handler(
      new Request(`${URL_}/functions/v1/${name}`, {
        method: "POST",
        headers: { Authorization: "Bearer user-test", "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
    return { status: res.status, answer: await res.json(), sent, asked, logged };
  } finally {
    globalThis.fetch = realFetch;
    console.error = realError;
    for (const [k, v] of before) v === undefined ? Deno.env.delete(k) : Deno.env.set(k, v);
  }
}

const SENDERS: [string, string, Record<string, unknown>][] = [
  ["send-friend-request-email", "friend_request_received", {
    senderId: ME, receiverId: THEM, receiverEmail: "", senderUsername: "ada", requestId: ASK, userExists: true,
  }],
  ["send-friend-accepted-notification", "friend_request_accepted", { accepterId: ME, senderId: THEM, requestId: ASK }],
  ["send-pair-accepted-notification", "pair_request_accepted", { accepterId: ME, senderId: THEM, requestId: ASK }],
  ["notify-pair-request-visible", "pair_request_received", { pairRequestId: ASK }],
];

Deno.test({
  name: "notify-pair-request-visible: the alert carries the asker's name, as send-pair-request's does",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const { sent } = await call("notify-pair-request-visible", { pairRequestId: ASK }, "none");
    assertEquals(sent.map((s) => (s.data as Record<string, unknown>).senderName), ["Ada"]);
  },
});

for (const [name, type, body] of SENDERS) {
  Deno.test({
    name: `${name}: nothing goes out across a block, or when the block check fails`,
    sanitizeOps: false,
    sanitizeResources: false,
    fn: async () => {
      const open = await call(name, body, "none");
      assertEquals(open.sent.map((s) => [s.type, s.userId]), [[type, THEM]]);
      assertEquals(open.asked, [{ user1: ME, user2: THEM }]);

      const noPhone = await call(name, body, "none", false);
      assertEquals(noPhone.sent.length, 1);
      assertEquals([noPhone.status, noPhone.answer], [open.status, open.answer]);

      const blocked = await call(name, body, "blocked");
      assertEquals(blocked.sent, []);
      assertEquals([blocked.status, blocked.answer], [open.status, open.answer]);

      const failed = await call(name, body, "error");
      assertEquals(failed.sent, []);
      assertEquals([failed.status, failed.answer], [open.status, open.answer]);
      assertEquals(failed.logged.filter((l) => l.includes(`[${name}] block check failed, nothing sent`)).length, 1);
    },
  });
}
