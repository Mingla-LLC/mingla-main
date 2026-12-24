// ORCH-1270 — a text is sent once: a campaign the cron picks up again skips everyone already dealt with,
// and leaves one row each. Drives the shipped skip rule; the source checks keep the row's unique key and
// the finalizer. No text waits for an hour any more (#4931).
import { assert, assertEquals } from "jsr:@std/assert@1";
import { shouldSkipDispatchedRecipient } from "./index.ts";

const SRC = await Deno.readTextFile(new URL("./index.ts", import.meta.url));

Deno.test({ sanitizeResources: false, sanitizeOps: false, name: "three cron passes over one audience: one provider call and one row per person", fn: () => {
  const store = new Map<string, { status: string; provider_message_id: string | null }>([
    ["+13125550000", { status: "sent", provider_message_id: "SM0" }], // sent on an earlier run
    ["+2348000000000", { status: "deferred", provider_message_id: null }], // held by the old rule
  ]);
  const calls: string[] = [];
  const audience = ["+12125550000", "+14155550000", "+2348000000000", "+13125550000"];
  for (let pass = 0; pass < 3; pass += 1) {
    for (const phone of audience) {
      if (shouldSkipDispatchedRecipient(store.get(phone) ?? null)) continue;
      calls.push(phone);
      store.set(phone, { status: "sent", provider_message_id: `SM${calls.length}` });
    }
  }
  assertEquals(calls, ["+12125550000", "+14155550000", "+2348000000000"]);
  assertEquals(store.size, 4);
} });

Deno.test("source keeps the machinery that sends once", () => {
  for (const needle of ["shouldSkipDispatchedRecipient(existing)", 'onConflict: "campaign_id,recipient_phone"', "mkt_finalize_campaign"]) {
    assert(SRC.includes(needle), `marketing-send/index.ts must contain ${needle}`);
  }
});
