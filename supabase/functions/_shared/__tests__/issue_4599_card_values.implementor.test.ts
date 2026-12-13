// MINGLA-INVARIANT: I-ARI-NO-RAW-VALUES | issue #4599 | Cards and replies show only words a host would use: no slug, role key, snake_case enum, IANA zone, minor-unit amount, ISO timestamp or id. Money shows in major units with the currency symbol, roles and enums in words, zones as "Lagos time", dates in the brand's zone; owner-typed titles are never judged; with a brand selected, other brands are listed only when the host asks; a model zone the host never named gives way to the brand's saved zone.

import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import {
  type AriUiCapabilitiesV2,
  buildToolReadRendition,
} from "../ariRendition.ts";
import { ariRenditionVisibleText } from "../agentQuality.ts";
import { isOwnerSafeValue, ownerValueViolations } from "../ariOwnerCopy.ts";
import { ariDirectReadCall } from "../ariDirectRead.ts";
import {
  buildProposalPresentation,
  proposalOwnerLead,
} from "../ariPresentation/registry.ts";
import {
  bindProposalTimezone,
  hostNamedTimezone,
} from "../agentAri10xTools.ts";

const CAPS: AriUiCapabilitiesV2 = {
  protocol_version: 2,
  max_schema_version: 2,
  block_version: 1,
  action_version: 1,
  block_types: [
    "paragraph",
    "list",
    "key_value",
    "metrics",
    "table",
    "timeline",
    "progress",
    "choices",
    "input",
    "code",
    "sources",
    "callout",
  ],
  graphic_types: ["event", "media", "site", "research", "social"],
  platform: "web",
  app_version: "1.3.0",
  runtime_version: null,
};
const ACTIVE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

// The stored 9 Dec list_brands result, rebuilt with names changed.
const BRANDS = {
  brands: [
    {
      id: "11111111-1111-4111-8111-111111111111",
      name: "Lantern Room",
      slug: "lantern-room",
      default_currency: null,
      role: "brand_admin",
      effective_rank: 50,
    },
    {
      id: ACTIVE,
      name: "Harmattan Club",
      slug: "harmattanclub",
      default_currency: "NGN",
      role: "brand_owner",
      effective_rank: 60,
    },
    {
      id: "22222222-2222-4222-8222-222222222222",
      name: "Rooftop Nights",
      slug: "rooftop-nights",
      default_currency: "GBP",
      role: "event_manager",
      effective_rank: 40,
    },
  ],
};

function cardWords(rendition: unknown): string {
  return ariRenditionVisibleText(rendition).join("\n");
}

Deno.test("#4599 W4: the brands card shows names, roles in words and symbols, never slugs", () => {
  for (const shapesEnabled of [true, false]) {
    const card = buildToolReadRendition({
      toolName: "list_brands",
      result: BRANDS,
      capabilities: CAPS,
      shapesEnabled,
      hostMessage: "show me my brands",
      activeBrandId: ACTIVE,
    });
    const words = cardWords(card);
    assert(words.includes("Lantern Room · Admin"), words);
    assert(words.includes("Harmattan Club · Owner · ₦"), words);
    assert(words.includes("Rooftop Nights · Event manager · £"), words);
    for (
      const raw of ["Slug", "lantern-room", "brand_admin", "null", "Role:"]
    ) {
      assert(!words.includes(raw), `${raw} in ${words}`);
    }
  }
});

Deno.test("#4599 W4: with a brand selected, other brands are listed only when asked", () => {
  assertEquals(
    buildToolReadRendition({
      toolName: "list_brands",
      result: BRANDS,
      capabilities: CAPS,
      hostMessage: "can you create an event",
      activeBrandId: ACTIVE,
    }),
    null,
  );
  assertEquals(
    ariDirectReadCall({
      target: "list_brands",
      brandId: ACTIVE,
      text: "can you create an event",
    }),
    null,
  );
  assertEquals(
    ariDirectReadCall({
      target: "list_brands",
      brandId: ACTIVE,
      text: "switch to my other business",
    })?.name,
    "list_brands",
  );
  // No brand selected: the read runs and the card shows.
  assertEquals(
    ariDirectReadCall({ target: "list_brands", brandId: null })?.name,
    "list_brands",
  );
});

Deno.test("#4599 W4: a generic card formats money, zones, roles, enums and dates", () => {
  const card = buildToolReadRendition({
    toolName: "get_market_rules",
    result: {
      default_timezone: "Africa/Lagos",
      country_code: "NG",
      published_at: "2026-12-13T19:00:00Z",
      visibility: "unlisted",
      status: "door_only_pending",
      role: "brand_admin",
      rules: [
        { name: "Rooftop Pass", price_cents: 10000, currency: "NGN" },
        { name: "Garden Pass", price_cents: 5000, currency: "NGN" },
        { name: "Mystery Pass", price_cents: 700, slug: "mystery-pass-2026" },
      ],
    },
    capabilities: CAPS,
    shapesEnabled: false,
  });
  const words = cardWords(card);
  assert(words.includes("₦100"), words);
  assert(words.includes("Lagos time"), words);
  assert(words.includes("Only people with the link"), words);
  assert(words.includes("Admin"), words);
  assert(words.includes("Sun 13 Dec 2026, 8:00 pm Lagos time"), words);
  for (
    const raw of [
      "10000",
      "Cents",
      "Africa/Lagos",
      "brand_admin",
      "unlisted",
      "door_only_pending",
      "2026-12-13T",
      "mystery-pass-2026",
      "Slug",
      "Country Code",
    ]
  ) {
    assert(!words.includes(raw), `${raw} in ${words}`);
  }
  // A minor amount with no currency anywhere is dropped, not shown raw.
  assert(!words.includes("700"), words);
});

Deno.test("#4599 W4: the value gate refuses raw codes and spares the host's own words", () => {
  assertEquals(isOwnerSafeValue("brand_admin"), false);
  assertEquals(isOwnerSafeValue("Africa/Lagos"), false);
  assertEquals(isOwnerSafeValue("2026-12-13T19:00:00Z"), false);
  assertEquals(isOwnerSafeValue("my-brand-slug", "slug"), false);
  assertEquals(isOwnerSafeValue("10000", "price_cents"), false);
  assertEquals(isOwnerSafeValue("unlisted", "visibility"), false);
  assertEquals(isOwnerSafeValue("Summer_Party", "title"), true);
  assertEquals(isOwnerSafeValue("summer_party", "title"), true);
  // No key: a lowercase name the host may have typed still shows.
  assertEquals(isOwnerSafeValue("vibes_only"), true);
  assertEquals(isOwnerSafeValue("Asia/Pacific Founders Mixer"), true);
  assertEquals(ownerValueViolations("Lagos time", "timezone"), []);
});

function brandClient(zone: string | null): SupabaseClient {
  return {
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: () =>
            Promise.resolve({
              data: { default_timezone: zone, country_code: "NG" },
              error: null,
            }),
        }),
      }),
    }),
  } as unknown as SupabaseClient;
}

Deno.test("#4599 W4: a zone the host never named gives way to the brand's, and the card says Lagos time", async () => {
  const args = {
    brand_id: ACTIVE,
    title: "Free Friday RSVP",
    timezone: "America/New_York",
    format: "in_person",
  };
  const bound = await bindProposalTimezone(
    "create_rsvp",
    args,
    brandClient("Africa/Lagos"),
    ["create a free RSVP for Friday at 8pm"],
  );
  assertEquals(bound.timezone, "Africa/Lagos");
  const lead = proposalOwnerLead("create_rsvp", bound);
  assert(lead.includes("Lagos time"), lead);
  assert(!lead.includes("New_York") && !lead.includes("Africa/Lagos"), lead);
  const fields = buildProposalPresentation("create_rsvp", bound).fields;
  assert(fields.some((field) => field.value === "Lagos time"));
  // The host named the zone: theirs stands.
  const named = await bindProposalTimezone(
    "create_rsvp",
    args,
    brandClient("Africa/Lagos"),
    ["create it in New York time"],
  );
  assertEquals(named.timezone, "America/New_York");
  // Missing zone: the brand's saved zone fills it.
  const filled = await bindProposalTimezone(
    "create_event",
    { brand_id: ACTIVE, title: "Rooftop" },
    brandClient("Africa/Lagos"),
    ["create an event called Rooftop"],
  );
  assertEquals(filled.timezone, "Africa/Lagos");
});

Deno.test("#4599 rework P2-3: a zone the host names in any wording is kept; show time is not a zone", async () => {
  for (
    const text of [
      "create an event at 8pm new york time",
      "make it 8pm in London",
      "London time please",
      "starts 8pm WAT",
      "doors at 7pm wat",
      "8pm GMT+1",
      "8pm gmt+1",
      "use Europe/London",
      "set the time zone to Accra",
    ]
  ) {
    assert(hostNamedTimezone([text]), text);
  }
  for (
    const text of [
      "Show time is 8pm",
      "start time 7pm, end time 11pm",
      "doors at 8pm, what time should we end?",
      "bring your cat to the party at 8pm",
      "it's party time at 9pm in the garden",
    ]
  ) {
    assertEquals(hostNamedTimezone([text]), false, text);
  }
  const named = await bindProposalTimezone(
    "create_event",
    { brand_id: ACTIVE, title: "Rooftop", timezone: "America/New_York" },
    brandClient("Africa/Lagos"),
    ["create an event at 8pm new york time"],
  );
  assertEquals(named.timezone, "America/New_York");
  const invented = await bindProposalTimezone(
    "create_event",
    { brand_id: ACTIVE, title: "Rooftop", timezone: "America/New_York" },
    brandClient("Africa/Lagos"),
    ["Show time is 8pm"],
  );
  assertEquals(invented.timezone, "Africa/Lagos");
});
