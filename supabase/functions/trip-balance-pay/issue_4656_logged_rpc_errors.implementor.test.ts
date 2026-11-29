// #4656 SC-11 — trip-balance-pay: every unknown RPC failure that maps to the existing 502 (balance_lookup_failed / balance_payment_failed) is logged with its pg_code first; status codes and error codes are unchanged.
// Invariant: I-4656-MALFORMED-CLIENT-ID-IS-NAMED-400 (declared in
// marketing-send/issue_4656_malformed_client_id.implementor.test.ts).
// Checked in code (comments stripped): the existing 502 mappings are the contract the client already reads.
//
// FAILS-ON-REVERT: delete a logBalanceRpcError call and the matching case fails.
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";

const source = await Deno.readTextFile(new URL("./index.ts", import.meta.url));
/** Code only: comments may describe what the code must not do. */
const code = source.replace(/\/\*[\s\S]*?\*\//g, "").split("\n")
  .filter((line) => !line.trim().startsWith("//")).join("\n");
const UUID_SOURCE = "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$";

Deno.test("#4656 trip-balance-pay logs pg_code before each unknown-error 502", () => {
  assert(/function logBalanceRpcError\([\s\S]{0,400}pg_code: typeof error\?\.code === "string"/.test(code));
  assert(/logBalanceRpcError\("issue_4522_resolve_balance_link", error\);\s*return jsonResponse\(\{ error: "balance_lookup_failed" \}, 502\);/.test(code));
  assert(/logBalanceRpcError\("issue_4522_issue_balance_link", issueError\);\s*return jsonResponse\(\{ error: "balance_payment_failed" \}, 502\);/.test(code));
  assert(/logBalanceRpcError\("issue_4522_begin_flex_payment", error\);\s*return jsonResponse\(\{ error: "balance_payment_failed" \}, 502\);/.test(code));
});
