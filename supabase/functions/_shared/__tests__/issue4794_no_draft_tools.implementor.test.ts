// #4794 Phase 1: team drafts are retired from the team connector, and an
// agent may log a follow-up or an answer only once its send is confirmed (C-2).
// Run: deno test (deno 1.46).
//
// INVARIANT I-4794-NO-TEAM-DRAFTS: Admin and the team connector never store, list or count message drafts; agents show drafts in chat and only confirmed sends are logged (crm_record_log / log_activity). Enforced by this test.
//
// FAILS-ON-REVERT: put save_drafts (or any draft tool) back in TEAM_AGENT_TOOLS,
// a team_draft_* key back in SCREEN_FUNCTION_PARITY, "draft" back in the
// close_work / push_back proof kinds, or remove confirmed_sent / confirmed_how
// from log_activity's entry schema, and a check below goes red.
import { assert, assertEquals, assertMatch } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  checkArguments,
  findTool,
  SCREEN_FUNCTION_PARITY,
  TEAM_AGENT_TOOLS,
  toolListing,
  type ArgSchema,
} from "../teamAgentTools.ts";
import { findWorkTool, TEAM_AGENT_WORK_TOOLS } from "../teamAgentWorkTools.ts";
import { TEAM_AGENT_PRODUCT_TRUTH_TOOLS } from "../teamAgentProductTruth.ts";
import { INSTRUCTIONS } from "../teamAgentMcp.ts";

const DRAFT_TOOLS = ["save_drafts", "update_draft", "list_drafts", "withdraw_drafts"];

function itemProps(toolName: string, list: string): Record<string, ArgSchema> {
  const t = findTool(toolName);
  assert(t, `${toolName} is a tool`);
  const arg = t.inputSchema.properties[list];
  assert(arg && arg.type === "array" && arg.items.type === "object", `${toolName}.${list} is a list of objects`);
  return arg.items.properties;
}

Deno.test("#4794 SC-6: no draft tool is listed, found or reached", () => {
  const every = [...TEAM_AGENT_TOOLS, ...TEAM_AGENT_WORK_TOOLS, ...TEAM_AGENT_PRODUCT_TRUTH_TOOLS];
  for (const name of DRAFT_TOOLS) {
    assertEquals(findTool(name), undefined, name);
    assertEquals(findWorkTool(name), undefined, name);
    assert(!every.some((t) => t.name === name), name);
  }
  for (const t of every) {
    for (const fn of t.reaches) assert(!/^team_draft_/.test(fn), `${t.name} reaches ${fn}`);
    assert(!/save_drafts|list_drafts|update_draft|withdraw_drafts/.test(t.description), `${t.name} names a draft tool`);
    assert(String(t.group) !== "Drafts", `${t.name} sits in a Drafts group`);
  }
  assert(!Object.keys(SCREEN_FUNCTION_PARITY).some((fn) => fn.startsWith("team_draft_")), "a team_draft_* function is still in the parity census");
  // my_day reads only the home summary and the calls queue.
  assertEquals([...(findTool("my_day")?.reaches ?? [])], ["crm_home_summary", "crm_calls_queue"]);
});

Deno.test("#4794 SC-8: a card closes with text, record, event_public, content or card proof; never a draft", () => {
  for (const name of ["close_work", "push_back"]) {
    const t = findWorkTool(name);
    assert(t, name);
    const proof = t.inputSchema.properties.proof;
    assert(proof && proof.type === "array" && proof.items.type === "object", `${name}.proof`);
    const kind = proof.items.properties.kind;
    assert(kind && kind.type === "string", `${name}.proof.kind`);
    assertEquals([...(kind.enum ?? [])], ["text", "record", "event_public", "content", "card"], name);
    assert(!/draft/.test(kind.hint), name);
  }
  assert(!/a draft, a record/.test(findWorkTool("close_work")?.description ?? ""));
});

Deno.test("#4794 SC-17: log_activity takes confirmed_sent (true only) and confirmed_how; no other touch path does", () => {
  const entry = itemProps("log_activity", "entries");
  const sent = entry.confirmed_sent;
  assert(sent && sent.type === "boolean", "confirmed_sent is a boolean");
  assertEquals([...(sent.enum ?? [])], [true]);
  const how = entry.confirmed_how;
  assert(how && how.type === "string", "confirmed_how is a string");
  assertEquals([...(how.enum ?? [])], ["person_told_me", "seen_sent"]);
  // A client is shown the same: true is the only value.
  const listed = toolListing(findTool("log_activity")!) as {
    inputSchema: { properties: { entries: { items: { properties: Record<string, { enum?: unknown[] }> } } } };
  };
  assertEquals(listed.inputSchema.properties.entries.items.properties.confirmed_sent.enum, [true]);
  assertEquals(listed.inputSchema.properties.entries.items.properties.confirmed_how.enum, ["person_told_me", "seen_sent"]);
  // The connector checks it before the server does.
  const t = findTool("log_activity")!;
  const base = { id: "00000000-0000-4000-8000-000000004794", kind: "touch", direction: "outbound", channel: "email", body: "Hi again" };
  assert(checkArguments(t, { entries: [{ ...base, confirmed_sent: true, confirmed_how: "person_told_me" }], request_key: "issue4794-ok-1" }).ok);
  assert(checkArguments(t, { entries: [{ ...base, confirmed_sent: true, confirmed_how: "seen_sent", message_ref: "gmail:abc" }], request_key: "issue4794-ok-2" }).ok);
  for (const bad of [{ confirmed_sent: false }, { confirmed_sent: "yes" }, { confirmed_sent: true, confirmed_how: "i_think_so" }]) {
    assert(!checkArguments(t, { entries: [{ ...base, ...bad }], request_key: "issue4794-bad-1" }).ok, JSON.stringify(bad));
  }
  // record_reply, add_records and upsert_record do not offer the keys.
  assert(!("confirmed_sent" in itemProps("record_reply", "replies")));
  for (const name of ["add_records", "upsert_record"]) {
    const t2 = findTool(name)!;
    const all = JSON.stringify(t2.inputSchema);
    assert(!/confirmed_sent|confirmed_how/.test(all), `${name} offers a confirmation key`);
  }
  // The words: the confirmed-send rule, and not "your person's to send and log".
  assertMatch(t.description, /confirmed_sent true and confirmed_how/);
  assert(!/your person's to send and log/.test(t.description));
});

Deno.test("#4794 SC-7 / SC-17: the first words say to show drafts in chat and log only confirmed sends", () => {
  assertMatch(INSTRUCTIONS, /Show any message you write in this chat; your person decides whether to send it\./);
  assertMatch(INSTRUCTIONS, /a follow-up or an answer once your person confirms it was sent \(confirmed_sent\)\. You never send\./);
  assert(!/your person's to send and log/.test(INSTRUCTIONS));
  assert(!/draft/i.test(INSTRUCTIONS), "the first words mention drafts");
  assert(INSTRUCTIONS.length <= 1900, `${INSTRUCTIONS.length} characters`);
  const truth = TEAM_AGENT_PRODUCT_TRUTH_TOOLS[0];
  assertMatch(truth.description, /write it in this chat for their review/);
});
