// MINGLA-INVARIANT: I-ARI-CUTOFF-NOT-OUTAGE | issue #4599 | An Ari model attempt that Ari itself cut off (timeout, deadline or Stop, marked "ari_cutoff" in error_text, on Gemini, amazon, openai or anthropic) never counts toward api-health-probe's generic fail rate, so a Stop or a planned failover cannot raise a "down" alert; HTTP errors, 5xx, depletion, unmarked timeouts (the growth tools' Gemini timeouts) still count, and matchClassBDepletion is unchanged.

import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import { ARI_CUTOFF_HEALTH_MARKER as SHARED_MARKER } from "../_shared/ariModelDeadline.ts";
import {
  ARI_CUTOFF_HEALTH_MARKER,
  passiveFailRateStatus,
  type PassiveObservation,
  tallyPassiveObservations,
} from "./logic.ts";

function rows(
  service: string,
  count: number,
  row: Omit<PassiveObservation, "service_key">,
): PassiveObservation[] {
  return Array.from(
    { length: count },
    () => ({ service_key: service, ...row }),
  );
}

const OK = { ok: true, http_status: 200, error_code: null };

function statusOf(service: string, all: PassiveObservation[]): string {
  const t = tallyPassiveObservations(all).get(service) ??
    { total: 0, failure: 0 };
  return passiveFailRateStatus(t);
}

Deno.test("#4599 rework: 5 Ari cut-offs and 3 successes are not an outage", () => {
  for (const code of ["aborted", "timeout", "deadline"]) {
    for (const service of ["openai", "anthropic", "amazon", "gemini"]) {
      const all = [
        ...rows(service, 5, {
          ok: false,
          http_status: null,
          error_code: code,
          error_text: "ari_cutoff",
        }),
        ...rows(service, 3, OK),
      ];
      assert(statusOf(service, all) !== "down", `${service} ${code}`);
    }
  }
});

Deno.test("#4599 rework: real failures still make a provider down", () => {
  const http500 = [
    ...rows("openai", 5, { ok: false, http_status: 500, error_code: null }),
    ...rows("openai", 3, OK),
  ];
  assertEquals(statusOf("openai", http500), "down");
  const depleted = [
    ...rows("openai", 5, {
      ok: false,
      http_status: 429,
      error_code: "insufficient_quota",
    }),
    ...rows("openai", 3, OK),
  ];
  assertEquals(statusOf("openai", depleted), "down");
  // A network failure with no status and no code still counts.
  const network = [
    ...rows("anthropic", 5, { ok: false, http_status: null, error_code: null }),
    ...rows("anthropic", 3, OK),
  ];
  assertEquals(statusOf("anthropic", network), "down");
  // A bug recorded as "unknown" still counts.
  const unknown = [
    ...rows("anthropic", 5, {
      ok: false,
      http_status: null,
      error_code: "unknown",
    }),
    ...rows("anthropic", 3, OK),
  ];
  assertEquals(statusOf("anthropic", unknown), "down");
  // The marker is the shared one Ari writes.
  assertEquals(ARI_CUTOFF_HEALTH_MARKER, SHARED_MARKER);
  // A shadow cut-off carries its tag and the marker: not an outage either.
  assert(
    statusOf("amazon", [
      ...rows("amazon", 5, {
        ok: false,
        http_status: null,
        error_code: "timeout",
        error_text: "ari_shadow_claim_check ari_cutoff",
      }),
      ...rows("amazon", 3, OK),
    ]) !== "down",
  );
  // An unmarked "timeout" on an Ari provider still counts.
  assertEquals(
    statusOf("openai", [
      ...rows("openai", 5, {
        ok: false,
        http_status: null,
        error_code: "timeout",
      }),
      ...rows("openai", 3, OK),
    ]),
    "down",
  );
  // Gemini's own timeouts (growth tools, no marker) keep counting as before.
  const gemini = [
    ...rows("gemini", 5, {
      ok: false,
      http_status: null,
      error_code: "timeout",
    }),
    ...rows("gemini", 3, OK),
  ];
  assertEquals(statusOf("gemini", gemini), "down");
});

Deno.test("#4599 rework: the probe's passive pass uses the cut-off-aware tally", async () => {
  const source = await Deno.readTextFile(
    new URL("./index.ts", import.meta.url),
  );
  assert(source.includes("const tally = tallyPassiveObservations(allObs);"));
  assert(source.includes("passiveFailRateStatus(t)"));
  // Every row, cut-offs included, still reaches the depletion matcher.
  assert(
    /for \(const row of allObs\) \{\s*const arr = obsByService\.get/.test(
      source,
    ),
  );
});
