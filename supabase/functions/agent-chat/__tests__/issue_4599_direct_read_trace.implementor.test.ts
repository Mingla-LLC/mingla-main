// MINGLA-INVARIANT: I-ARI-TRACE-HAS-EVERY-READ | issue #4599 | A committed Ari turn's training trace holds every read the turn ran: agent-loop observations plus the reads of direct-read and loop_off turns (direct_read, general_read, event settings), so trace-based quality signals never run blind.

import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import {
  ariQualityTrace,
  detectAriQualitySignals,
  recordAriTrainingTurn,
} from "../../_shared/agentQuality.ts";

const SOURCE = await Deno.readTextFile(
  new URL("../index.ts", import.meta.url),
);

function fakeClient(rows: Record<string, unknown>[]): SupabaseClient {
  return {
    from: (table: string) => ({
      insert: (row: Record<string, unknown>) => {
        rows.push({ table, ...row });
        return {
          select: () => ({
            maybeSingle: () =>
              Promise.resolve({ data: { id: `${table}-1` }, error: null }),
          }),
        };
      },
    }),
    rpc: () => Promise.resolve({ error: null }),
  } as unknown as SupabaseClient;
}

Deno.test("#4599 W1: a direct-read list_events turn stores its read in the trace", async () => {
  // What commitTextTurnBase builds for a direct_read turn: no agent_run,
  // one read this turn ran.
  const trace = ariQualityTrace(undefined, [
    { tool: "list_events", elapsedMs: 240 },
  ]);
  const rows: Record<string, unknown>[] = [];
  await recordAriTrainingTurn(fakeClient(rows), {
    userId: "user-1",
    conversationId: "conversation-1",
    userText: "list my events",
    assistantText: "You have 3 events, and Afrobeats Live is published.",
    toolTrace: trace,
  });
  const turn = rows.find((row) => row.table === "ari_training_turns");
  const stored = turn?.sanitized_tool_trace as Array<{ tool: string }>;
  assertEquals(stored.length, 1);
  assertEquals(stored[0].tool, "list_events");
  // The read is visible, so a status word is no longer an unverified claim.
  assertEquals(
    (turn?.signal_codes as string[]).includes("unverified_claim"),
    false,
  );
});

Deno.test("#4599 W1: loop observations and the turn's own reads are both kept", () => {
  const trace = ariQualityTrace(
    [{
      tool: "get_event_settings",
      outcome: "completed",
      error_code: null,
      elapsed_ms: 10,
    }],
    [
      { tool: "list_events" },
      { tool: "get_event_settings", error: { code: "READ_FAILED" } },
    ],
  );
  assertEquals(trace, [
    {
      tool: "get_event_settings",
      outcome: "completed",
      error_code: null,
      elapsed_ms: 10,
    },
    {
      tool: "list_events",
      outcome: "completed",
      error_code: null,
      elapsed_ms: 0,
    },
    {
      tool: "get_event_settings",
      outcome: "failed",
      error_code: "READ_FAILED",
      elapsed_ms: 0,
    },
  ]);
  assertEquals(ariQualityTrace(undefined), []);
  assertEquals(
    detectAriQualitySignals({
      userId: "u",
      conversationId: "c",
      userText: "is it published",
      assistantText: "It is published.",
      toolTrace: ariQualityTrace(undefined),
    }).includes("unverified_claim"),
    true,
  );
});

/** The commitTextTurn({ ... }) call that carries `classification`. */
function commitCallFor(classification: string): string {
  const at = SOURCE.indexOf(classification);
  assert(at > 0, `${classification} not found`);
  const start = SOURCE.lastIndexOf("commitTextTurn({", at);
  const end = SOURCE.indexOf("});", at);
  return SOURCE.slice(start, end);
}

Deno.test("#4599 W1: agent-chat passes each read lane's reads to the recorder", () => {
  // The recorder merges agent_run observations with the turn's own reads.
  assert(
    /const qualityTrace = ariQualityTrace\(\s*agentRun\?\.observations,\s*args\.traceReads,?\s*\)/
      .test(SOURCE),
    "qualityTrace is built from agent_run observations and traceReads",
  );
  for (
    const classification of [
      'classification: "direct_read"',
      ': "general_read"',
      ': "event_settings_read"',
      'classification: "event_settings_clarification"',
      'classification: "event_settings_read_failed"',
    ]
  ) {
    assert(
      commitCallFor(classification).includes("traceReads:"),
      `${classification} commits its reads`,
    );
  }
  // The grader sees the card, the brand scope and guided-setup turns.
  assert(SOURCE.includes('.select("title,brand_id")'));
  assert(
    /activeBrandSet: typeof conversation\?\.brand_id === "string"/.test(SOURCE),
  );
  assert(/renditionText: ariRenditionVisibleText\(/.test(SOURCE));
  assert(/guidedSetup: Boolean\(args\.flowArtefact\)/.test(SOURCE));
  // A claim check that fell back is recorded on every brand's turn.
  assert(
    /const unverified = ariClaimCheckUnverified\(check\);\s*if \(unverified\) \{\s*noteAriRuntimeQualitySignal\("claim_check_unverified"\);/
      .test(SOURCE),
  );
});
