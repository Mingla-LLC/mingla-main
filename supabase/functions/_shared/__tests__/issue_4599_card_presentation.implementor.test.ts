// MINGLA-INVARIANT: I-ARI-CARD-VALUES-FROM-FORMATTERS | issue #4599 | Every proposal carries presentation.fields built in ariPresentation/registry.ts through formatters only (words for stored codes, money, local date and time in the event's zone, names). A stored code with no words is dropped, never shown raw or as spaced code. Ticket tier, referral, people, site, payment, discovery and pricing cards have their own presenter rows.
// MINGLA-INVARIANT: I-ARI-NO-CARD-WITHOUT-PRESENTATION | issue #4599 | A write the presentation registry cannot describe is refused before any card (fail closed); no rendition offers Confirm behind "Ari couldn't list the details of this change".
// MINGLA-INVARIANT: I-ARI-ZONE-SAVED-ONCE | issue #4599 | When a brand has no saved time zone, the card for a new event or RSVP says the zone the host named will be saved for the brand, and the confirmed create saves brands.default_timezone only while it is still empty.
//
// Live failures (audit 12-13, P5/P6): ticket tier cards read "draft",
// "create" and "5000.00 NGN"; referral cards read "cash_share"; people cards
// read "event manager" from the raw role; a write with no presentation showed
// a warning callout and still offered Confirm.
//
// FAILS-ON-REVERT: on eb53a61fa3 the tier and referral cards carried the raw
// context, the callout rendered, and no zone-save row or helper existed.

import {
  assert,
  assertEquals,
  assertFalse,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  buildProposalPresentation,
  formatInstantRange,
  PRESENTED_TOOLS,
  proposalOwnerLead,
} from "../ariPresentation/registry.ts";
import { hasRegistryPresentation } from "../ariPresentation/toolLabels.ts";
import { buildGenericProposalRendition } from "../ariRendition.ts";
import { saveBrandTimezoneAfterCreate } from "../agentAri10xTools.ts";

const BRAND = "00000000-0000-4000-8000-0000000000a1";
const CAPS = {
  protocol_version: 2,
  max_schema_version: 2,
  block_version: 1,
  action_version: 1,
  block_types: [],
  graphic_types: [],
  platform: "web",
  app_version: "1.0.0",
  runtime_version: null,
} as const;

function fieldsOf(tool: string, args: Record<string, unknown>) {
  return buildProposalPresentation(tool, args).fields;
}

function wire(tool: string, args: Record<string, unknown>): string {
  return JSON.stringify(fieldsOf(tool, args));
}

Deno.test("#4599 P5: a ticket tier card has no stored words or raw money", () => {
  const fields = fieldsOf("upsert_ticket_tier", {
    event_id: BRAND,
    name: "Regular",
    __proposal_context: {
      lifecycle: "draft",
      action: "create",
      proposed_price_cents: 500000,
      effective_currency: "NGN",
      proposed_capacity: 100,
      available_at: "both",
      payout_ready: true,
    },
  });
  const text = JSON.stringify(fields);
  assertFalse(/\bdraft\b|\bcreate\b|5000\.00|\bboth\b/.test(text), text);
  const byLabel = Object.fromEntries(fields.map((f) => [f.label, f.value]));
  assertEquals(byLabel["Ticket type"], "Regular");
  assertEquals(byLabel["Change"], "New ticket type");
  assertEquals(byLabel["Event"], "Draft");
  assert(byLabel["Price"].includes("5,000"), byLabel["Price"]);
  assertEquals(byLabel["Sold"], "Online and at the door");
});

Deno.test("#4599 P5: referral, people, site, payment and discovery cards read in words", () => {
  const referral = wire("create_referral_offer", {
    brand_id: BRAND,
    name: "Bring a friend",
    audience: "buyers",
    reward_kind: "cash_share",
    share_bps: 1000,
    scope_kind: "brand",
  });
  assertFalse(/cash_share|scope_kind|\bbuyers\b/.test(referral), referral);
  assert(referral.includes("A share of each sale"), referral);
  assert(referral.includes("10%"), referral);

  const member = wire("invite_brand_member", {
    brand_id: BRAND,
    name: "Ada",
    email: "ada@example.com",
    role: "event_manager",
  });
  assert(member.includes('"Event manager"'), member);
  assertFalse(member.includes("event_manager"), member);

  const people = wire("manage_brand_people", {
    brand_id: BRAND,
    action: "add",
    display_name: "Ada",
  });
  assert(people.includes("Add a person"), people);

  const scanner = wire("invite_scanner", {
    brand_id: BRAND,
    name: "Tobi",
    email: "tobi@example.com",
    scope: "brand",
  });
  assert(scanner.includes("Every event"), scanner);

  const site = wire("propose_site_content_update", {
    brand_id: BRAND,
    page_role: "home",
    change_summary: "New headline",
  });
  assert(site.includes("Home page") && site.includes("New headline"), site);
  assertFalse(site.includes("page_role"), site);

  const cancel = wire("cancel_order", {
    order_id: BRAND,
    reason: "Guest asked",
    __proposal_context: { payment_method: "bank_transfer" },
  });
  assert(cancel.includes("Bank transfer"), cancel);
  assertFalse(cancel.includes("bank_transfer"), cancel);

  const discovery = wire("manage_brand_discovery_currency", {
    brand_id: BRAND,
    action: "resolve_reconciliation",
    decision: "accept_no_ranges",
    currency_code: "ngn",
  });
  assertFalse(/accept_no_ranges|resolve_reconciliation/.test(discovery));
  assert(discovery.includes("NGN"), discovery);

  const pricing = wire("set_pricing_switches", {
    event_id: BRAND,
    tax: "pass_to_buyer",
    __proposal_context: { current_tax: "inherit" },
  });
  assert(pricing.includes("Your brand's setting → Buyer pays it"), pricing);
});

Deno.test("#4599 P5: a stored code with no words is dropped, never shown as itself", () => {
  const text = wire("update_brand_context", {
    brand_id: BRAND,
    tone: "warm_and_direct",
    city: "Lagos",
  });
  assertFalse(/warm_and_direct|Warm and direct/.test(text), text);
  assert(text.includes("Lagos"), text);
});

Deno.test("#4599 P5: a new event card reads when, where and who can find it in the event's zone", () => {
  const args = {
    brand_id: BRAND,
    title: "Wording check",
    when_mode: "single",
    start_at: "2026-12-29T18:00:00Z",
    end_at: "2026-12-29T22:00:00Z",
    timezone: "Africa/Lagos",
    location_text: "Lagos",
    visibility: "private",
    __proposal_context: { timezone_saved_for: "Harmattan Club" },
  };
  const byLabel = Object.fromEntries(
    fieldsOf("create_event", args).map((f) => [f.label, f.value]),
  );
  assertEquals(byLabel["When"], "Tue 29 Dec 2026, 7:00 pm – 11:00 pm Lagos time");
  assertEquals(byLabel["Where"], "Lagos");
  assertEquals(byLabel["Who can find it"], "Guest list only");
  assertEquals(byLabel["Time zone"], "Lagos time, saved for Harmattan Club");
  const lead = proposalOwnerLead("create_event", args);
  assertFalse(/Z\b|UTC|Africa\/|private/.test(lead), lead);
  assert(lead.includes("guest list only"), lead);
  // An RSVP reads its local date and times.
  const rsvp = Object.fromEntries(
    fieldsOf("create_rsvp", {
      brand_id: BRAND,
      title: "Book Club",
      date: "2026-12-19",
      doors_open: "19:00",
      ends_at: "23:00",
      timezone: "Africa/Lagos",
    }).map((f) => [f.label, f.value]),
  );
  assertEquals(rsvp["When"], "Sat 19 Dec 2026, 7:00 pm – 11:00 pm Lagos time");
  assertEquals(rsvp["Who can find it"], "Only people with the link");
  assertEquals(
    formatInstantRange("2026-12-31T22:00:00Z", "2027-01-01T03:00:00Z", "Africa/Lagos"),
    "Thu 31 Dec 2026, 11:00 pm Lagos time – Fri 1 Jan 2027, 4:00 am Lagos time",
  );
});

Deno.test("#4599 P6: a write the registry cannot describe gets no card", () => {
  assertFalse(hasRegistryPresentation("made_up_write"));
  assertEquals(fieldsOf("made_up_write", { brand_id: BRAND }), []);
  const rendition = buildGenericProposalRendition({
    toolName: "made_up_write",
    toolArgs: { brand_id: BRAND },
    pendingActionId: "pending-1",
    capabilities: CAPS as never,
    envValue: "true",
  });
  assertEquals(rendition, null);
  assertFalse(JSON.stringify(rendition).includes("couldn't list the details"));
  // A registered write with nothing readable still says what it does.
  const publish = fieldsOf("publish_event", { event_id: BRAND });
  assert(publish.length > 0, JSON.stringify(publish));
  for (const tool of PRESENTED_TOOLS) {
    assert(hasRegistryPresentation(tool), tool);
  }
});

Deno.test("#4599 P6: agent-chat refuses a proposal with no presentation before the insert", async () => {
  const source = await Deno.readTextFile(
    new URL("../../agent-chat/index.ts", import.meta.url),
  );
  const refuse = source.indexOf("if (!hasRegistryPresentation(args.toolName))");
  const insert = source.indexOf('"agent_pending_actions",\n  ).insert({');
  assert(refuse > 0 && insert > refuse, `${refuse} ${insert}`);
});

Deno.test("#4599 choice 5: the confirmed create saves the zone on the brand only while it is empty", async () => {
  const calls: Array<[string, unknown]> = [];
  // deno-lint-ignore no-explicit-any
  const client: any = {
    from(table: string) {
      calls.push(["from", table]);
      const self: Record<string, unknown> = {
        update(values: unknown) {
          calls.push(["update", values]);
          return self;
        },
        eq(column: string, value: unknown) {
          calls.push(["eq", [column, value]]);
          return self;
        },
        is(column: string, value: unknown) {
          calls.push(["is", [column, value]]);
          return self;
        },
        select: () => Promise.resolve({ data: [{ id: BRAND }], error: null }),
      };
      return self;
    },
  };
  assertEquals(
    await saveBrandTimezoneAfterCreate(client, "create_event", {
      brand_id: BRAND,
      timezone: "Africa/Lagos",
    }),
    "saved",
  );
  assertEquals(calls, [
    ["from", "brands"],
    ["update", { default_timezone: "Africa/Lagos" }],
    ["eq", ["id", BRAND]],
    ["is", ["default_timezone", null]],
  ]);
  assertEquals(
    await saveBrandTimezoneAfterCreate(client, "update_event", {
      brand_id: BRAND,
      timezone: "Africa/Lagos",
    }),
    "skipped",
  );
  const source = await Deno.readTextFile(
    new URL("../../agent-confirm-action/index.ts", import.meta.url),
  );
  assert(
    source.includes(
      "const zoneSave = await saveBrandTimezoneAfterCreate(\n    userClient,",
    ),
  );
});
