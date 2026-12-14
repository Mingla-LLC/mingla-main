// MINGLA-INVARIANT: I-ARI-ESSENTIALS-OWNER-CONFIRMED | issue #4599 | One server table (PROPOSAL_ESSENTIALS) names the slots the host must confirm before a write's card: an event or RSVP's name, date, start, end and time zone; a discount's tickets, size and code; a brand's name and bank country; an ad's page. A missing essential gets one plain question, never a guess. The time zone counts only when the host named it or the brand has one saved, and an ad's page is resolved by the server from brand_id, never from a model slug.
// MINGLA-INVARIANT: I-ARI-ZONE-HOST-NAMED-OR-SAVED | issue #4599 | bindProposalTimezone never keeps a model-guessed zone and never uses a country default when the brand has no saved zone: it takes the city the host named, the brand's saved zone, or asks.
// MINGLA-INVARIANT: I-ARI-VISIBILITY-FROM-HOST-OR-DEFAULT | issue #4599 | Who can find a new event comes from the host's words or defaults to "Anyone can find it" with no question; a model's unstated pick never reaches the card.
// MINGLA-INVARIANT: I-ARI-STATED-PLACE-KEPT | issue #4599 | A place the host names for a new event or RSVP ("in Lagos") is kept as its location by the stated-slot stage.
//
// Live failures (audit 12-13, P6/P9): "Free RSVP Event" with New York time for
// a brand with no saved zone; an invented 20% sale; a brand proposed with no
// bank country; "Guest list only" chosen by the model; "in Lagos" lost.
//
// FAILS-ON-REVERT: every test below fails on eb53a61fa3 (the binder kept the
// model's zone, the table and helpers did not exist).

import {
  assert,
  assertEquals,
  assertRejects,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  CREATE_ESSENTIALS_COPY as C,
  ESSENTIALS_COPY as E,
  groundCreateVisibility,
  PROPOSAL_ESSENTIALS,
  proposalEssentialsQuestion,
} from "../agentCreateEssentials.ts";
import {
  bindAdPlanDestination,
  bindProposalTimezone,
} from "../agentAri10xTools.ts";
import { preserveStatedSlots, statedPlace } from "../ariTruthGuards.ts";
import { ToolError } from "../agentToolHelpers.ts";

const BRAND = "00000000-0000-4000-8000-0000000000a1";

// deno-lint-ignore no-explicit-any
function brandClient(row: Record<string, unknown> | null): any {
  const self: Record<string, unknown> = {};
  for (const method of ["select", "eq", "is", "limit"]) {
    self[method] = () => self;
  }
  self.maybeSingle = () => Promise.resolve({ data: row, error: null });
  return { from: () => self };
}

Deno.test("#4599 P6: the essentials table covers every write the audit named", () => {
  assertEquals(PROPOSAL_ESSENTIALS.create_event, [
    "name",
    "date",
    "start",
    "end",
    "time_zone",
  ]);
  assertEquals(PROPOSAL_ESSENTIALS.create_rsvp, [
    "name",
    "date",
    "start",
    "end",
    "time_zone",
  ]);
  assertEquals(PROPOSAL_ESSENTIALS.create_discount, [
    "which_tickets",
    "how_much",
    "code",
  ]);
  assertEquals(PROPOSAL_ESSENTIALS.create_brand, ["name", "payout_country"]);
  assertEquals(PROPOSAL_ESSENTIALS.propose_ad_plan, ["destination"]);
});

Deno.test("#4599 P6: a model's New York zone for a brand with no saved zone asks", async () => {
  const error = await assertRejects(
    () =>
      bindProposalTimezone(
        "create_rsvp",
        { timezone: "America/New_York", brand_id: BRAND, title: "Book Club" },
        brandClient({ default_timezone: null, country_code: "US" }),
        ["A free RSVP called Book Club"],
      ),
    ToolError,
  );
  assertEquals(error.code, "TIMEZONE_NEEDED");
});

Deno.test("#4599 P6: no country default; the host's city or the saved zone is used", async () => {
  await assertRejects(
    () =>
      bindProposalTimezone(
        "create_event",
        { brand_id: BRAND, title: "Supper" },
        brandClient({ default_timezone: null, country_code: "NG" }),
        ["Supper on Friday"],
      ),
    ToolError,
  );
  const named = await bindProposalTimezone(
    "create_event",
    { brand_id: BRAND, title: "Supper" },
    brandClient({ default_timezone: null, country_code: "NG" }),
    ["Supper on Friday in Lagos"],
  );
  assertEquals(named.timezone, "Africa/Lagos");
  const saved = await bindProposalTimezone(
    "create_event",
    { brand_id: BRAND, title: "Supper", timezone: "America/New_York" },
    brandClient({ default_timezone: "Europe/London" }),
    ["Supper on Friday"],
  );
  assertEquals(saved.timezone, "Europe/London");
});

Deno.test("#4599 P6: the tool declarations never suggest a zone", async () => {
  const source = await Deno.readTextFile(
    new URL("../ariRolloutTurn.ts", import.meta.url),
  );
  assert(!source.includes("America/New_York"));
});

Deno.test("#4599 P6: create_brand without a bank country asks, never a card", () => {
  const owner = ["Set up my brand, it's called Harmattan Club"];
  assertEquals(
    proposalEssentialsQuestion("create_brand", { name: "Harmattan Club" }, owner),
    E.E_BANK_COUNTRY,
  );
  // A country the host never said is a guess.
  assertEquals(
    proposalEssentialsQuestion(
      "create_brand",
      { name: "Harmattan Club", payout_country: "US" },
      owner,
    ),
    E.E_BANK_COUNTRY,
  );
  assertEquals(
    proposalEssentialsQuestion(
      "create_brand",
      { name: "Harmattan Club", payout_country: "NG" },
      [...owner, "My bank is in Nigeria"],
    ),
    null,
  );
  assertEquals(
    proposalEssentialsQuestion(
      "create_brand",
      { name: "Lantern Room", payout_country: "GB" },
      ["New brand Lantern Room", "UK"],
    ),
    null,
  );
  assertEquals(
    proposalEssentialsQuestion("create_brand", { name: "My Brand" }, [
      "help me set up my brand",
    ]),
    E.E_BRAND_NAME,
  );
});

Deno.test("#4599 P6: an invented discount size or code asks; the host's own values pass", () => {
  const targets = [{ target_kind: "event", target_id: BRAND }];
  assertEquals(
    proposalEssentialsQuestion("create_discount", {
      kind: "code",
      code: "TUNKEE",
      value_type: "percent",
      value_bps: 2000,
      targets,
    }, ["Make a code TUNKEE for the party"]),
    E.E_AMOUNT,
  );
  assertEquals(
    proposalEssentialsQuestion("create_discount", {
      kind: "code",
      code: "SAVE20",
      value_type: "percent",
      value_bps: 2000,
      targets,
    }, ["20% off for the party"]),
    E.E_CODE,
  );
  assertEquals(
    proposalEssentialsQuestion("create_discount", {
      kind: "code",
      code: "TUNKEE",
      value_type: "percent",
      value_bps: 10000,
      targets: [],
      scope_kind: "listings",
    }, ["Make TUNKEE 100% off"]),
    E.E_TICKETS,
  );
  assertEquals(
    proposalEssentialsQuestion("create_discount", {
      kind: "code",
      code: "TUNKEE",
      value_type: "percent",
      value_bps: 10000,
      targets,
    }, ["Make TUNKEE 100% off, regular tickets only"]),
    null,
  );
  assertEquals(
    proposalEssentialsQuestion("create_discount", {
      kind: "code",
      code: "LAGOS5K",
      value_type: "amount",
      value_minor: 500000,
      targets,
    }, ["LAGOS5K for ₦5k off"]),
    null,
  );
});

Deno.test("#4599 P6: an RSVP needs its start and end time before the card", () => {
  const owner = ["RSVP for Book Club on 19 December"];
  const base = { title: "Book Club", date: "2026-12-19" };
  assertEquals(
    proposalEssentialsQuestion("create_rsvp", base, owner),
    E.E_START,
  );
  assertEquals(
    proposalEssentialsQuestion("create_rsvp", {
      ...base,
      doors_open: "19:00",
    }, owner),
    C.C3,
  );
  assertEquals(
    proposalEssentialsQuestion("create_rsvp", {
      ...base,
      doors_open: "19:00",
      ends_at: "23:00",
    }, owner),
    null,
  );
  // The #4764 order still comes first.
  assertEquals(
    proposalEssentialsQuestion("create_rsvp", { title: "Free RSVP" }, [
      "A free RSVP",
    ]),
    C.C1,
  );
});

Deno.test("#4599 choice 3: visibility the host never said is the default, never the model's pick", () => {
  assertEquals(
    groundCreateVisibility("create_event", { visibility: "private" }, [
      "Rooftop party on Saturday 7-11pm",
    ]).visibility,
    "public",
  );
  assertEquals(
    groundCreateVisibility("create_event", {}, ["Rooftop party"]).visibility,
    "public",
  );
  assertEquals(
    groundCreateVisibility("create_event", { visibility: "public" }, [
      "Wording check on 29 December, 7-11pm in Lagos, guest list only.",
    ]).visibility,
    "private",
  );
  assertEquals(
    groundCreateVisibility("create_event", {}, [
      "Who should be able to find it?",
      "only people with the link",
    ]).visibility,
    "unlisted",
  );
  // Ordinary English is not a choice.
  assertEquals(
    groundCreateVisibility("create_event", { visibility: "private" }, [
      "A private dinner for the public holiday",
    ]).visibility,
    "public",
  );
  // An RSVP keeps the app's own default (withRsvpCreateDefaults) unless the
  // host chose: the model's unstated pick is dropped.
  assert(
    !("requested_visibility" in
      groundCreateVisibility("create_rsvp", { requested_visibility: "private" }, [
        "RSVP for Book Club",
      ])),
  );
  assertEquals(
    groundCreateVisibility("create_rsvp", {}, ["Book Club, guest list only"])
      .requested_visibility,
    "private",
  );
});

Deno.test("#4599 P9: the place the host named is kept as the location", async () => {
  assertEquals(
    statedPlace([
      'Create a draft event called "Wording check" on 29 December, 7–11pm in Lagos, guest list only.',
    ]),
    "Lagos",
  );
  assertEquals(statedPlace(["party at Harmattan Hall at 8pm"]), "Harmattan Hall");
  assertEquals(statedPlace(["Supper in December at 7pm WAT"]), null);
  const check = await preserveStatedSlots({
    toolName: "create_event",
    toolArgs: { title: "Wording check", brand_id: BRAND },
    parameters: { properties: { title: {}, location_text: {} } },
    ownerMessages: ["Wording check on 29 December, 7–11pm in Lagos"],
    // deno-lint-ignore no-explicit-any
    userClient: {} as any,
  });
  assertEquals(check.kind, "ok");
  if (check.kind === "ok") assertEquals(check.args.location_text, "Lagos");
  // A place the model already set is kept as given.
  const kept = await preserveStatedSlots({
    toolName: "create_event",
    toolArgs: { title: "x", location_text: "Harmattan Hall" },
    parameters: { properties: { title: {}, location_text: {} } },
    ownerMessages: ["x in Lagos"],
    // deno-lint-ignore no-explicit-any
    userClient: {} as any,
  });
  if (kept.kind === "ok") {
    assertEquals(kept.args.location_text, "Harmattan Hall");
  }
});

Deno.test("#4599 P6: an ad's page comes from the brand, never the model's slug", async () => {
  const bound = await bindAdPlanDestination(
    "propose_ad_plan",
    { brand_id: BRAND, dest_brand_slug: "someone-else", dest_page_type: "brand" },
    brandClient({ slug: "harmattan-club" }),
  );
  assertEquals(bound.dest_brand_slug, "harmattan-club");
  const error = await assertRejects(
    () =>
      bindAdPlanDestination(
        "propose_ad_plan",
        { brand_id: BRAND, dest_brand_slug: "guess" },
        brandClient(null),
      ),
    ToolError,
  );
  assertEquals(error.code, "CREATE_ESSENTIALS_NEEDED");
  assertEquals(error.message, E.E_DESTINATION);
});

Deno.test("#4599 P6: agent-chat runs the table on both proposal paths", async () => {
  const source = await Deno.readTextFile(
    new URL("../../agent-chat/index.ts", import.meta.url),
  );
  assert(source.includes("const question = proposalEssentialsQuestion("));
  assertEquals(source.match(/= groundProposalVisibility\(\n/g)?.length, 2);
  assertEquals(source.match(/ {2,}assertDiscountEssentials\(\n/g)?.length, 2);
  assertEquals(
    source.match(/await bindAdPlanDestination\(\n/g)?.length,
    2,
  );
});
