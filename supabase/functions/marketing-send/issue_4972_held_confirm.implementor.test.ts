// #4972 (H) — a Blast confirmed with Send now while the brand's email is paused. The claim leaves
// it scheduled with held_at set (mkt_claim_campaigns), so the direct dispatch processes nothing.
// The confirm must answer "held" (it waits like a scheduled campaign), never "complete" with an
// arithmetic skipped count the Host app rejects as a failed confirmation. Demo brand: Harmattan Club.
import { assert, assertEquals, assertRejects } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  dispatchConfirmedBookSend,
  existingBookSendResponse,
  unclaimedSendNowState,
  withHeldReplayState,
} from "./index.ts";

const CAMPAIGN = "49720000-0000-4000-8000-0000000000c1";

function campaignRow(row: { status: string; held_at: string | null } | null, error: string | null = null) {
  const reads: string[] = [];
  const client = {
    reads,
    from(table: string) {
      reads.push(table);
      const chain = {
        select: () => chain,
        eq: (_column: string, value: string) => {
          assertEquals(value, CAMPAIGN);
          return chain;
        },
        maybeSingle: async () => ({ data: error === null ? row : null, error: error === null ? null : { message: error } }),
      };
      return chain;
    },
    rpc: async (name: string) => {
      // The held brand's campaign is not claimed: the claim answers no rows.
      if (name === "mkt_claim_campaigns") return { data: [], error: null };
      throw new Error(`unexpected_rpc:${name}`);
    },
  };
  return client;
}

Deno.test("#4972 H: a held send-now is not dispatched, and the confirm reads it as held", async () => {
  const client = campaignRow({ status: "scheduled", held_at: "2026-12-20T02:05:00.000Z" });
  let dispatched = 0;
  const summary = await dispatchConfirmedBookSend(client, CAMPAIGN, null, { live: false, resendApiKey: "" }, async () => {
    dispatched += 1;
    return { delivered: 0, deferred: 0, failed: 0, preview_skipped: 0 };
  });
  assertEquals(summary?.processed, 0);
  assertEquals(dispatched, 0);
  assertEquals(await unclaimedSendNowState(client, CAMPAIGN), "held");
});

Deno.test("#4972 H: an unclaimed send-now that is not held is in progress (another pass has it)", async () => {
  assertEquals(await unclaimedSendNowState(campaignRow({ status: "sending", held_at: null }), CAMPAIGN), "in_progress");
  assertEquals(await unclaimedSendNowState(campaignRow({ status: "scheduled", held_at: null }), CAMPAIGN), "in_progress");
  assertEquals(await unclaimedSendNowState(campaignRow({ status: "sent", held_at: null }), CAMPAIGN), "in_progress");
});

Deno.test("#4972 H: an unreadable campaign row is an error, never a guessed state", async () => {
  await assertRejects(() => unclaimedSendNowState(campaignRow(null, "boom"), CAMPAIGN), Error, "send_now_state");
  await assertRejects(() => unclaimedSendNowState(campaignRow(null), CAMPAIGN), Error, "campaign_missing");
});

Deno.test("#4972 H: a replayed confirm of a held campaign answers held, with no counts", async () => {
  const existing = {
    executionId: "49720000-0000-4000-8000-0000000000e1",
    campaignId: CAMPAIGN,
    scheduledFor: "2026-12-20T02:06:00.000Z",
    sendMode: "now" as const,
    campaignStatus: "scheduled",
    campaignFailed: false,
    sealedReachable: 6,
    delivered: 0,
    deferred: 0,
    recipientFailed: 0,
    previewSkipped: 0,
    queued: 0,
    messageRows: 0,
  };
  const base = existingBookSendResponse(existing);
  assertEquals(base.resultState, "in_progress");
  const held = await withHeldReplayState(campaignRow({ status: "scheduled", held_at: "2026-12-20T02:06:00.000Z" }), base);
  assertEquals(held.resultState, "held");
  assertEquals(held.dispatch, undefined);
  const busy = await withHeldReplayState(campaignRow({ status: "sending", held_at: null }), base);
  assertEquals(busy.resultState, "in_progress");
  // A finished replay is answered from its own rows: no campaign read at all.
  const done = campaignRow(null, "must_not_read");
  const sent = await withHeldReplayState(done, existingBookSendResponse({ ...existing, campaignStatus: "sent", messageRows: 6, delivered: 6 }));
  assertEquals(sent.resultState, "complete");
  assertEquals(done.reads.length, 0);
});

Deno.test("#4972 H: the confirm path answers an unclaimed send-now before any skipped arithmetic", async () => {
  const source = await Deno.readTextFile(new URL("./index.ts", import.meta.url));
  const unclaimed = source.indexOf("directDispatch !== null && directDispatch.processed === 0");
  const skipped = source.indexOf("directDispatch.skipped_after_confirm = hostVisibleSkipped(");
  assert(unclaimed > 0, "the confirm path checks for an unclaimed send-now");
  assert(skipped > unclaimed, "the unclaimed answer comes before the skipped arithmetic");
  const branch = source.slice(unclaimed, skipped);
  assert(branch.includes("resultState: unclaimed"), "it answers held or in_progress");
  assert(!branch.includes("dispatch:"), "it reports no dispatch counts");
});

// #4972 (P4) — the Book quote skips the reserved domains the send skips. The SQL mirror
// (issue_4972_undeliverable_email_domain) must list exactly undeliverableEmail.ts's domains.
Deno.test("#4972 P4: the SQL reserved-domain rule lists exactly the send's domains", async () => {
  const ts = await Deno.readTextFile(new URL("../_shared/undeliverableEmail.ts", import.meta.url));
  const list = (name: string, source: string): string[] => {
    const block = new RegExp(`${name} = (?:new Set\\()?\\[([\\s\\S]*?)\\]`).exec(source)?.[1] ?? "";
    return [...block.matchAll(/"([^"]+)"/g)].map((m) => m[1]).sort();
  };
  const exact = list("RESERVED_EXACT", ts);
  const suffixes = list("RESERVED_SUFFIXES", ts);
  assert(exact.length > 0 && suffixes.length > 0, "the send's lists were read");
  const dir = new URL("../../migrations/", import.meta.url);
  let sql = "";
  for await (const entry of Deno.readDir(dir)) {
    if (/^20290315124962_.*\.sql$/.test(entry.name)) sql = await Deno.readTextFile(new URL(entry.name, dir));
  }
  const body = sql.slice(sql.indexOf("FUNCTION public.issue_4972_undeliverable_email_domain"));
  const arrays = [...body.slice(0, body.indexOf("$fn$;")).matchAll(/ARRAY\[([^\]]+)\]/g)]
    .map((m) => [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]).sort());
  assertEquals(arrays[0], exact);
  assertEquals(arrays[1], suffixes);
  assert(body.includes("position('.' IN d.domain) = 0"), "a bare TLD is undeliverable, as in the send");
});
