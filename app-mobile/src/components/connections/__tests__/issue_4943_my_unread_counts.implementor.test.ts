// @ts-nocheck — Deno-runtime suite; app-mobile's tsc sweep has no Deno globals.
//
// Issue #4943 — the Chats list reads unread counts from my_unread_counts()
// (the signed-in person's own chats only) instead of an unfiltered messages
// read across every chat on Mingla. The SQL side (same counts as the old
// row-security read) is proven by
// supabase/migrations/__tests__/issue_4943_my_unread_counts.implementor.pg17.test.sql.
//
// This suite proves the client side:
//   * parseUnreadCountRows turns RPC rows into the same Map the list used
//     (numbers or numeric strings; junk, zero and negative rows dropped);
//   * the RPC result gives the same per-chat numbers as the old algorithm
//     (countUnreadRows over the anti-join rows) for the same messages;
//   * PGRST202 (migration not applied yet) is the ONLY error that falls back;
//   * getConversations calls the RPC first, falls back only on PGRST202,
//     throws any other error, and keeps the one Promise.all.
//
// FAILS-ON-REVERT: put the unfiltered messages read back as the only unread
// read, or fall back on every error, and this suite fails.

import {
  MY_UNREAD_COUNTS_RPC,
  countUnreadRows,
  isMissingRpcError,
  parseUnreadCountRows,
} from "../chatListLoad.ts";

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

Deno.test("#4943 the RPC numbers equal the old per-row count for the same unread messages", () => {
  // The anti-join returned one row per unread message; the RPC returns one row per chat.
  const oldRows = [
    { conversation_id: "a" }, { conversation_id: "a" }, { conversation_id: "b" },
    { conversation_id: "a" }, { conversation_id: "c" }, { conversation_id: "c" },
  ];
  const rpcRows = [
    { conversation_id: "a", unread_count: 3 },
    { conversation_id: "b", unread_count: 1 },
    { conversation_id: "c", unread_count: 2 },
  ];
  assert(sorted(parseUnreadCountRows(rpcRows)) === sorted(countUnreadRows(oldRows)), "same counts as before");
});

Deno.test("#4943 only a missing RPC falls back", () => {
  assert(isMissingRpcError({ code: "PGRST202", message: "Could not find the function" }), "PGRST202 falls back");
  assert(!isMissingRpcError({ code: "57014", message: "statement timeout" }), "a timeout is a real error");
  assert(!isMissingRpcError({ code: "42501" }), "permission denied is a real error");
  assert(!isMissingRpcError(null) && !isMissingRpcError(undefined) && !isMissingRpcError("PGRST202"), "no error is no fallback");
  assert(MY_UNREAD_COUNTS_RPC === "my_unread_counts", "the RPC name matches the migration");
});

Deno.test("#4943 getConversations asks the server first and keeps one parallel wave", () => {
  const service = strip(read("services/messagingService.ts"));
  const start = service.indexOf("async getConversations(");
  const list = service.slice(start, service.indexOf("async getMessages(", start));
  const rpcAt = list.indexOf("supabase.rpc(MY_UNREAD_COUNTS_RPC)");
  const fallbackAt = list.indexOf("supabase.from('messages').select(UNREAD_MESSAGES_SELECT)");
  assert(rpcAt > 0, "the unread read is my_unread_counts");
  assert(fallbackAt > rpcAt, "the old read only runs after the RPC");
  assert(/if \(!rpc\.error\) return \{ counts: parseUnreadCountRows\(rpc\.data\), error: null \};/.test(list),
    "the RPC rows are the counts");
  assert(/if \(!isMissingRpcError\(rpc\.error\)\) return \{ counts: new Map\(\), error: rpc\.error \};/.test(list),
    "any other RPC error is surfaced, not hidden by the fallback");
  assert(/if \(unreadResult\.error\) throw unreadResult\.error;/.test(list), "an unread error still fails the read");
  assert(/const unreadByConv = unreadResult\.counts;/.test(list), "the list uses the counts");
  assert(/Promise\.all\(\[\s*accessPromise,\s*conversationsPromise,\s*unreadPromise,\s*\]\)/.test(list),
    "access, conversations and unread still run together");
});
