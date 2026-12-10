// MINGLA-INVARIANT: I-ARI-GRADER-SEES-CONTRACT-BREAKS | issue #4599 | The Ari quality grader flags raw codes (slugs, role keys, snake_case enums, IANA zones, minor units, ISO timestamps) in the reply and on the card, form replies outside a guided setup, a "which brand" question while a brand is selected, markdown anywhere in a line, and a claim check that fell back; ordinary prose, quoted event titles, links and handles stay clean.

import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import {
  ariClaimCheckUnverified,
  type AriQualityInput,
  type AriQualitySignal,
  ariRenditionVisibleText,
  detectAriQualitySignals,
  recordAriTrainingTurn,
} from "../agentQuality.ts";
import { ariRawCodeKinds, asksWhichBrand } from "../ariOwnerCopy.ts";

function grade(
  assistantText: string,
  extra: Partial<AriQualityInput> = {},
): AriQualitySignal[] {
  return detectAriQualitySignals({
    userId: "user-1",
    conversationId: "conversation-1",
    userText: "can you createan event for me",
    assistantText,
    toolTrace: [{ tool: "list_brands" }],
    ...extra,
  });
}

const NEW_SIGNALS: readonly AriQualitySignal[] = [
  "raw_code_in_reply",
  "raw_code_in_card",
  "form_reply",
  "brand_question_in_scope",
  "presentation_defect",
  "claim_check_unverified",
];

function newSignals(signals: readonly AriQualitySignal[]): AriQualitySignal[] {
  return signals.filter((signal) => NEW_SIGNALS.includes(signal)).sort();
}

// The 9 Dec 13:30 reply (investigation 7588343384, group B), sanitised.
const FORM_REPLY = [
  "Sure! To create an event I need a few details:",
  "",
  "1. **Which brand** should this event be for?",
  "2. **Title**: What's the event called?",
  "3. **Start**: When does it start?",
  "4. **End**: When does it end?",
  "5. **Time Zone** (e.g., `Africa/Lagos`)",
  "6. **Visibility** (*public*, *unlisted*, *private*)",
].join("\n");

Deno.test("#4599 grader: the 9 Dec form reply triggers every contract signal it breaks", () => {
  assertEquals(
    newSignals(grade(FORM_REPLY, { activeBrandSet: true })),
    [
      "brand_question_in_scope",
      "form_reply",
      "presentation_defect",
      "raw_code_in_reply",
    ],
  );
});

Deno.test("#4599 grader: raw values on the card are graded from its visible words", () => {
  assertEquals(
    newSignals(grade("Here are your brands.", {
      renditionText: ["Role: brand_admin"],
    })),
    ["raw_code_in_card"],
  );
  // The stored 9 Dec list_brands card, rebuilt with names changed.
  const card = {
    schema_version: 2,
    rendition_id: "read:list_brands:2f1d7a0c-4b8e-4c55-9a1f-0e3b5d7c9a11",
    kind: "read:list_brands",
    title: "Your brands",
    body: "",
    blocks: [{
      type: "list",
      version: 1,
      id: "read-list",
      style: "bullet",
      items: [
        "Name: Lantern Room · Slug: lantern-room · Default Currency: NGN",
        "Name: Harmattan Club · Slug: harmattan-club · Role: brand_admin",
        "Name: Rooftop Nights · Slug: rooftop-nights · Role: brand_owner",
      ],
    }],
    actions: [{
      id: "open",
      route: "/brand/2f1d7a0c-4b8e-4c55-9a1f-0e3b5d7c9a11/settings",
      payload: { event_status: "draft_pending", brand_id: "brand_1" },
    }],
  };
  const visible = ariRenditionVisibleText(card);
  assertEquals(visible.length, 4);
  assert(!visible.some((text) => text.includes("/brand/")));
  assert(
    newSignals(grade("Here are your brands.", {
      renditionText: visible,
    })).includes("raw_code_in_card"),
  );
  // A clean designed card is not flagged, and its ids, kind and routes are
  // never read as card text.
  const clean = {
    ...card,
    blocks: [{
      type: "key_value",
      id: "event-1",
      items: [
        { id: "when", label: "When", value: "Sat 13 Dec, 8:00 pm Lagos time" },
        { id: "price", label: "Price", value: "₦10,000" },
        { id: "visibility", label: "Visibility", value: "Public" },
      ],
    }],
  };
  assertEquals(
    newSignals(grade("Here's your event.", {
      renditionText: ariRenditionVisibleText(clean),
    })),
    [],
  );
});

Deno.test("#4599 grader: bold inside a list line is a presentation defect, not a form", () => {
  assertEquals(
    newSignals(grade("1. **Rooftop**")),
    ["presentation_defect"],
  );
  const eventList = [
    "1. **Rooftop** — Sat 13 Dec",
    "2. **Garden Party** — Sun 14 Dec",
    "3. **Afrobeats Live** — Fri 19 Dec",
  ].join("\n");
  assertEquals(newSignals(grade(eventList)), ["presentation_defect"]);
});

Deno.test("#4599 grader: a clean reply triggers none of the new signals", () => {
  assertEquals(
    newSignals(
      grade("Afrobeats Live has sold 11 tickets and made ₦110,200.", {
        activeBrandSet: true,
        renditionText: ["Sold: 11", "Revenue: ₦110,200"],
      }),
    ),
    [],
  );
});

Deno.test("#4599 grader: each raw code kind is caught in prose", () => {
  const cases: Array<[string, string]> = [
    ["Your page is at slug afrobeats-live-2026.", "slug"],
    // #4599 W4 (tester P3-1): a bare hyphenated name may be the host's
    // own title, so only a slug the reply names as one counts.
    ["Event slug: afrobeats-live-2026", "slug"],
    ["Your role is brand_admin.", "role_key"],
    ["Set it to set_price first.", "enum"],
    ["The time zone is Africa/Lagos.", "iana_zone"],
    ["It starts 8pm America/New_York time.", "iana_zone"],
    ["It made ₦110,200 (NGN 11,020,000 in minor units).", "minor_units"],
    ["The price is 10000 kobo.", "minor_units"],
    ["Stored as price_cents.", "minor_units"],
    ["It starts at 2026-12-13T19:00:00Z.", "iso_timestamp"],
    ["It starts on 2026-12-13.", "iso_timestamp"],
    ["Choose a visibility (*public*, *unlisted*, *private*).", "enum"],
    ["Event 2f1d7a0c-4b8e-4c55-9a1f-0e3b5d7c9a11 is live.", "id"],
  ];
  for (const [text, kind] of cases) {
    assert(
      ariRawCodeKinds(text).includes(kind as never),
      `${kind} in: ${text}`,
    );
    assert(grade(text).includes("raw_code_in_reply"), text);
  }
});

Deno.test("#4599 grader: real titles and ordinary words are never raw codes", () => {
  const clean = [
    "Make it public so anyone can find it.",
    "Your event is private, so only people with the link can see it.",
    "Afrobeats Live 2026 has sold 11 tickets.",
    'I renamed it to "summer_party_2026" as you asked.',
    "Summer_Party is on Saturday.",
    "Run a 2-for-1 deal on Friday.",
    "A state-of-the-art sound system and a 24-hour bar.",
    "Share https://host.usemingla.com/e/harmattan-club/afrobeats-live-2026 with guests.",
    "Tag @harmattan_club and use #AfrobeatsLive.",
    "Doors open at 8 pm Lagos time on Sat 13 Dec.",
    "Tickets are ₦5,000 each, and the bar takes 50 cents off sodas.",
    "This is your #1 event this month.",
    "You have 3 events: Rooftop, Garden Party and Afrobeats Live.",
  ];
  for (const text of clean) {
    assertEquals(ariRawCodeKinds(text), [], text);
    assertEquals(newSignals(grade(text, { activeBrandSet: true })), [], text);
  }
});

Deno.test("#4599 grader: markdown anywhere in a line is a presentation defect", () => {
  for (
    const text of [
      "Afrobeats Live sold **11** tickets.",
      "Use the code `FAVY10` at checkout.",
      "Done. ## Next steps",
      "This is __really__ important.",
      "```\nlist\n```",
      "# Your events",
    ]
  ) {
    assert(grade(text).includes("presentation_defect"), text);
  }
  for (
    const text of [
      "Use #AfrobeatsLive on Instagram.",
      "This is your #1 event.",
      "Rooms 1 * 2 are free.",
    ]
  ) {
    assertEquals(grade(text).includes("presentation_defect"), false, text);
  }
});

Deno.test("#4599 grader: a form is flagged only outside a guided setup", () => {
  const form = [
    "- What's the event called?",
    "- When does it start?",
    "- Where is it?",
  ].join("\n");
  assert(grade(form).includes("form_reply"));
  assertEquals(
    grade(form, { guidedSetup: true }).includes("form_reply"),
    false,
  );
  // Two questions are not a form.
  assertEquals(
    grade("- What's it called?\n- When does it start?").includes("form_reply"),
    false,
  );
  // A list of facts is not a form.
  assertEquals(
    grade("1. Rooftop: Sat 13 Dec\n2. Garden: Sun 14 Dec\n3. Live: Fri 19 Dec")
      .includes("form_reply"),
    false,
  );
});

Deno.test("#4599 grader: which brand counts only while a brand is selected", () => {
  for (
    const text of [
      "Which brand should I list events for?",
      "The active brand isn't set in this chat. Which brand should I list events for?",
      "For which of your brands is this event?",
      "No brand is selected yet.",
    ]
  ) {
    assert(asksWhichBrand(text), text);
    assert(
      grade(text, { activeBrandSet: true }).includes(
        "brand_question_in_scope",
      ),
      text,
    );
    assertEquals(
      grade(text, { activeBrandSet: false }).includes(
        "brand_question_in_scope",
      ),
      false,
      text,
    );
  }
  for (
    const text of [
      "Which brand colours should the flyer use?",
      "Harmattan Club is the brand I'll use.",
      "Your brand's events are below.",
      "That's what brand owners usually do.",
    ]
  ) {
    assertEquals(asksWhichBrand(text), false, text);
  }
});

Deno.test("#4599 grader: a claim check that fell back is unverified on every brand", () => {
  for (const reason of ["timeout", "deadline", "error", "invalid"]) {
    assert(ariClaimCheckUnverified({ source: "fallback", reason }), reason);
  }
  assertEquals(
    ariClaimCheckUnverified({ source: "model", reason: "ok" }),
    false,
  );
  assertEquals(
    ariClaimCheckUnverified({ source: "skipped", reason: "not_wanted" }),
    false,
  );
  assert(
    grade("It sold 11 tickets.", {
      runtimeSignals: ["claim_check_unverified"],
    }).includes("claim_check_unverified"),
  );
});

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

Deno.test("#4599 grader: card codes, brand questions and an unverified check rank high", async () => {
  for (
    const extra of [
      { renditionText: ["Role: brand_admin"] },
      {
        activeBrandSet: true,
        assistantText: "Which brand should I use?",
      },
      { runtimeSignals: ["claim_check_unverified" as const] },
    ]
  ) {
    const rows: Record<string, unknown>[] = [];
    await recordAriTrainingTurn(fakeClient(rows), {
      userId: "user-1",
      conversationId: "conversation-1",
      userText: "list my events",
      assistantText: "Here are your events.",
      toolTrace: [{ tool: "list_events" }],
      ...extra,
    });
    const qualityCase = rows.find((row) => row.table === "ari_quality_cases");
    assertEquals(qualityCase?.severity, "high", JSON.stringify(extra));
  }
});
