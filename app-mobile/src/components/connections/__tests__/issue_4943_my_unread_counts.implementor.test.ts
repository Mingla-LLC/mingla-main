// @ts-nocheck — Deno-runtime suite; app-mobile's tsc sweep has no Deno globals.
//
// Issue #4943 — the Chats list reads unread counts from my_unread_counts()
// (the signed-in person's own chats only) instead of an unfiltered messages
// read across every chat on Mingla. The SQL side (same counts as the old
// row-security read) is proven by
// supabase/migrations/__tests__/issue_4943_my_unread_counts.implementor.pg17.test.sql.
//
// This suite proves the client side:
//   * parseUnreadCountRows turns RPC rows into the per-chat Map the list uses
//     (numbers or numeric strings; junk, zero and negative rows dropped);
//   * getConversations reads ONLY the RPC (no messages read, no fallback),
//     throws its error like any other read, and keeps the one Promise.all.
//
// FAILS-ON-REVERT: put the unfiltered messages read back, or add a fallback
// read, and this suite fails.

import { MY_UNREAD_COUNTS_RPC, parseUnreadCountRows } from "../chatListLoad.ts";

const root = new URL("../../../", import.meta.url);
const read = (path: string) => Deno.readTextFileSync(new URL(path, root));
const strip = (source: string) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
const sorted = (map: Map<string, number>) => JSON.stringify([...map].sort(([a], [b]) => a.localeCompare(b)));

Deno.test("#4943 parseUnreadCountRows reads the RPC rows", () => {
  const counts = parseUnreadCountRows([
    { conversation_id: "c1", unread_count: 3 },
    { conversation_id: "c2", unread_count: "12" },
    { conversation_id: "c3", unread_count: 0 },
    { conversation_id: "c4", unread_count: -1 },
    { conversation_id: "", unread_count: 4 },
    { conversation_id: null, unread_count: 4 },
    { conversation_id: "c5", unread_count: "not a number" },
    null,
    "junk",
  ]);
  assert(sorted(counts) === JSON.stringify([["c1", 3], ["c2", 12]]), `got ${sorted(counts)}`);
  assert(parseUnreadCountRows(null).size === 0, "null data is no unread");
  assert(parseUnreadCountRows({}).size === 0, "a non-array is no unread");
});

Deno.test("#4943 getConversations reads only my_unread_counts", () => {
  assert(MY_UNREAD_COUNTS_RPC === "my_unread_counts", "the RPC name matches the migration");
  const service = strip(read("services/messagingService.ts"));
  const start = service.indexOf("async getConversations(");
  const list = service.slice(start, service.indexOf("async getMessages(", start));
  assert(/const unreadPromise = supabase\.rpc\(MY_UNREAD_COUNTS_RPC\);/.test(list), "the unread read is my_unread_counts");
  assert(!/from\('messages'\)/.test(list.slice(list.indexOf("const unreadPromise"))), "no messages read after it (no fallback)");
  assert(!/PGRST202/.test(list), "no missing-function escape hatch");
  assert(/if \(unreadResult\.error\) throw unreadResult\.error;/.test(list), "an unread error fails the read");
  assert(/const unreadByConv = parseUnreadCountRows\(unreadResult\.data\);/.test(list), "the list uses the RPC counts");
  assert(/Promise\.all\(\[\s*accessPromise,\s*conversationsPromise,\s*unreadPromise,\s*\]\)/.test(list),
    "access, conversations and unread still run together");
});
