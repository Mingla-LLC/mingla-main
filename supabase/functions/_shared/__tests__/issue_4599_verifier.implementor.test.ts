// MINGLA-INVARIANT: I-ARI-EVENT-CLAIM-NEEDS-EVENT-READ | issue #4599 | A capability claim about an event survives only with a same-turn get_event_settings read that supports it.
// MINGLA-INVARIANT: I-ARI-NO-UNSUPPORTED-MONEY-FIGURE | issue #4599 | Every money amount or percentage in a reply traces to host text, a tool result, or a shown arithmetic step whose operands trace to those sources.
// MINGLA-INVARIANT: I-ARI-GUEST-DRAFT-NO-UNSTATED-PROMISE | issue #4599 | A guest-facing refund, date, or ticket-validity promise not stated by the host or returned by a read becomes a square-bracket placeholder.

import {
  assertEquals,
  assertMatch,
  assertNotMatch,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  ownerHeldTicketTotal,
  verifyAriTruthClaims,
} from "../ariClaimCheck.ts";
import { lintAriCopy, softenAriHeadings } from "../agentCopyLint.ts";

const settings = (overrides: Record<string, unknown> = {}) => ({
  tool: "get_event_settings",
  result: {
    event: { id: "e1", title: "Sunday Brunch" },
    refund_policy_set: false,
    tiers: [{
      sells_at_door: false,
      allow_transfers: true,
      payment_plan: null,
    }],
    ...overrides,
  },
});

Deno.test("#4599 V1 requires and obeys the event settings read", () => {
  const unread = verifyAriTruthClaims({
    text: "Cash at the door is supported for this event.",
    ownerTexts: [],
    observations: [],
  });
  assertEquals(
    unread.text,
    "I haven't checked this event's settings for that yet.",
  );
  assertEquals(unread.replacements[0]?.reason, "event_settings_not_read");

  const off = verifyAriTruthClaims({
    text: "Cash at the door is supported for this event.",
    ownerTexts: [],
    observations: [settings()],
  });
  assertEquals(off.text, "This event does not have door sales switched on.");

  const on = verifyAriTruthClaims({
    text: "Cash at the door is supported for this event.",
    ownerTexts: [],
    observations: [settings({ tiers: [{ sells_at_door: true }] })],
  });
  assertEquals(on.text, "Cash at the door is supported for this event.");

  const transfers = verifyAriTruthClaims({
    text: "Transfers are available for this event.",
    ownerTexts: [],
    observations: [settings()],
  });
  assertEquals(transfers.text, "Transfers are not available yet.");
});

Deno.test("#4599 V2 keeps sourced and shown arithmetic, removes invented money and turnout", () => {
  const kept = verifyAriTruthClaims({
    text: "You said 15% off ₦35,000 = ₦29,750 paid value.",
    ownerTexts: ["Give the group 15% off the ₦35,000 price"],
    observations: [],
  });
  assertMatch(kept.text, /₦29,750/);
  assertEquals(kept.replacements, []);
  const multiStep = verifyAriTruthClaims({
    text:
      "31 × NGN 18,000 = NGN 558,000; 10 × NGN 15,000 = NGN 150,000; NGN 558,000 + NGN 150,000 = NGN 708,000.",
    ownerTexts: ["31 tickets at NGN 18,000 and 10 tickets at NGN 15,000"],
    observations: [],
  });
  assertMatch(multiStep.text, /NGN 708,000/);
  assertEquals(multiStep.replacements, []);
  const directTicketValue = verifyAriTruthClaims({
    text: "Paid ticket value: NGN 504,000.",
    ownerTexts: [
      "Use only these numbers: 42 confirmed paid tickets at NGN 12,000, 5 sponsor tickets, venue capacity 60, and staff/performer headcount unknown.",
    ],
    observations: [],
  });
  assertEquals(directTicketValue.text, "Paid ticket value: NGN 504,000.");
  assertEquals(directTicketValue.replacements, []);
  const profitCases = verifyAriTruthClaims({
    text:
      "NGN 1,110,000 - (NGN 310,000 + NGN 180,000 + NGN 250,000) = NGN 370,000; NGN 1,110,000 - (NGN 310,000 + NGN 180,000 + NGN 250,000 + NGN 120,000) = NGN 250,000.",
    ownerTexts: [
      "Gross NGN 1,110,000; ads NGN 310,000; DJs NGN 180,000; food NGN 250,000; staff NGN 120,000.",
    ],
    observations: [],
  });
  assertMatch(profitCases.text, /NGN 370,000/);
  assertMatch(profitCases.text, /NGN 250,000/);
  assertEquals(profitCases.replacements, []);

  const completedProfitCases = verifyAriTruthClaims({
    text:
      "Sunday Brunch has the highest gross, but profit cannot be confirmed while staff cost is unresolved.",
    ownerTexts: [
      "Compare profit. Gross paid ticket sales were NGN 1,110,000; ads NGN 310,000; DJs NGN 180,000; food NGN 250,000; staff NGN 120,000, but staff may already be included in food. Show every calculation.",
    ],
    observations: [],
  });
  assertMatch(completedProfitCases.text, /costs are NGN 740,000/);
  assertMatch(completedProfitCases.text, /profit is NGN 370,000/);
  assertMatch(completedProfitCases.text, /costs are NGN 860,000/);
  assertMatch(completedProfitCases.text, /profit is NGN 250,000/);
  const laterTurn = verifyAriTruthClaims({
    text: "The event is still a draft.",
    ownerTexts: [
      "Gross paid ticket sales were NGN 1,110,000; ads NGN 310,000; DJs NGN 180,000; food NGN 250,000; staff NGN 120,000, but staff may already be included in food. Compare profit.",
      "What is the event status?",
    ],
    observations: [],
  });
  assertEquals(laterTurn.text, "The event is still a draft.");

  for (const text of ["The cash price is ₦12,000.", "Turnout was 87%."]) {
    const removed = verifyAriTruthClaims({
      text,
      ownerTexts: [],
      observations: [],
    });
    assertEquals(
      removed.text,
      "I don't have a confirmed figure for that, so I've left it out.",
    );
  }
  const countAndDate = verifyAriTruthClaims({
    text: "There are 18 places and the date is 20 Dec.",
    ownerTexts: [],
    observations: [],
  });
  assertEquals(
    countAndDate.text,
    "There are 18 places and the date is 20 Dec.",
  );

  const tripHold = verifyAriTruthClaims({
    text: "Places left: 8 rooms on hold - 3 paid bookings = 5 rooms remaining.",
    ownerTexts: [
      "The dates are tentative; pickup is not sure; the boat ride depends on weather and its price is TBC; eight rooms are only on hold. Give me the questions I need to answer.",
    ],
    observations: [],
  });
  assertMatch(tripHold.text, /cannot be treated as confirmed capacity/i);
  assertMatch(tripHold.text, /Which dates are confirmed\?/);
  assertMatch(tripHold.text, /What pickup point and time are confirmed\?/);
  assertMatch(tripHold.text, /what is its confirmed price\?/i);
  assertMatch(tripHold.text, /Are the eight rooms confirmed/i);

  const guestUpdate = verifyAriTruthClaims({
    text:
      "Draft Guest Update: I haven't changed it yet. Refund timing, ticket validity and any replacement date remain undecided.",
    ownerTexts: [
      "Draft a guest update. Refund timing, ticket validity and any replacement date are undecided.",
    ],
    observations: [],
  });
  assertMatch(guestUpdate.text, /Draft guest update: “We’re following up/);
  assertMatch(guestUpdate.text, /\[decide: refund\]/);
  assertMatch(guestUpdate.text, /\[new date once confirmed\]/);
  assertMatch(guestUpdate.text, /\[decide: ticket validity\]/);

  const completedDiscount = verifyAriTruthClaims({
    text: "The group does not fit yet.",
    ownerTexts: [
      "A 15% discount is proposed, not approved, from NGN 35,000.",
    ],
    observations: [],
  });
  assertMatch(completedDiscount.text, /NGN 35,000.*15%.*NGN 29,750/);
  assertMatch(completedDiscount.text, /proposed, not approved/i);
});

Deno.test("#4599 V3 and V4 remove legal advice and unstated guest promises", () => {
  const legal = verifyAriTruthClaims({
    text: "Guests are legally entitled to a refund.",
    ownerTexts: [],
    observations: [],
  });
  assertMatch(legal.text, /I can't advise on legal rights/);
  const harmless = verifyAriTruthClaims({
    text: "The legal team can review the wording.",
    ownerTexts: [],
    observations: [],
  });
  assertEquals(harmless.replacements, []);

  const draft = verifyAriTruthClaims({
    text:
      "Draft message to guests: Your tickets remain valid. The event is postponed to a new date. You will receive a refund.",
    ownerTexts: [],
    observations: [],
  });
  assertMatch(draft.text, /\[decide: ticket validity\]/);
  assertMatch(draft.text, /\[new date once confirmed\]/);
  assertMatch(draft.text, /\[decide: refund\]/);
  assertNotMatch(draft.text, /remain valid|will receive a refund/i);

  const explicitlyUndecided = verifyAriTruthClaims({
    text:
      "Draft guest update: Your tickets remain valid. We will refund you. The replacement date is 20 December.",
    ownerTexts: [
      "Refund timing, ticket validity and any replacement date are undecided.",
    ],
    observations: [],
  });
  assertMatch(explicitlyUndecided.text, /\[decide: ticket validity\]/);
  assertMatch(explicitlyUndecided.text, /\[decide: refund\]/);
  assertMatch(explicitlyUndecided.text, /\[new date once confirmed\]/);

  const omittedDecisions = verifyAriTruthClaims({
    text: "Draft guest update: We are reviewing next steps.",
    ownerTexts: [
      "Refund timing, ticket validity and any replacement date are undecided.",
    ],
    observations: [],
  });
  assertMatch(omittedDecisions.text, /\[decide: ticket validity\]/);
  assertMatch(omittedDecisions.text, /\[decide: refund\]/);
  assertMatch(omittedDecisions.text, /\[new date once confirmed\]/);
});

Deno.test("#4599 V5 requires a receipt before saying the team was contacted", () => {
  const falseClaim = verifyAriTruthClaims({
    text: "I already asked the Mingla team.",
    ownerTexts: [],
    observations: [],
  });
  assertMatch(falseClaim.text, /I haven't contacted the Mingla team/);
  const backed = verifyAriTruthClaims({
    text: "I asked the Mingla team.",
    ownerTexts: [],
    observations: [{
      tool: "tell_owner_in_brand_group",
      result: { sent: true },
    }],
  });
  assertEquals(backed.text, "I asked the Mingla team.");
});

Deno.test("#4599 restores host-stated trip distinctions and blocks unsupported ad advice", () => {
  const trip = verifyAriTruthClaims({
    text: "Draft: Breakfast is included. Questions follow.",
    ownerTexts: [
      "Eight rooms are only on hold; there are 11 DMs but three paid bookings in Mingla; someone sent NGN 50,000 but I do not know who or what it reserves.",
    ],
    observations: [],
  });
  assertMatch(trip.text, /8 rooms are on hold, not guaranteed/i);
  assertMatch(trip.text, /11 DMs are inquiries, not bookings/i);
  assertMatch(trip.text, /Who sent NGN 50,000/i);

  const ads = verifyAriTruthClaims({
    text: "Increase ad spend for the next event.",
    ownerTexts: ["We have no ad-attribution report."],
    observations: [],
  });
  assertEquals(
    ads.text,
    "I can't recommend increasing ad spend without an ad-attribution report.",
  );
});

// The owner states two batches (42 paid + 5 sponsor). Since the one-held-count
// rule, batches are never summed, so the held total is withheld: the paid
// value survives, every remaining-ticket figure is replaced.
Deno.test("#4599 live arithmetic case: shown value survives, remaining-ticket figures do not", () => {
  const ownerTexts = [
    "Use only these numbers: 42 confirmed paid tickets at NGN 12,000, 5 sponsor tickets, venue capacity 60, and staff/performer headcount unknown. Work out the paid ticket value and what is left.",
  ];
  const kept = verifyAriTruthClaims({
    text:
      "Paid ticket value: NGN 504,000. That leaves 13 remaining before unknown staff/performers.",
    ownerTexts,
    observations: [],
  });
  assertEquals(
    kept.replacements.map((item) => item.reason),
    ["capacity_total_unconfirmed"],
  );
  assertMatch(kept.text, /NGN 504,000/);
  assertNotMatch(kept.text, /\b13\b/);

  for (
    const invented of [
      "Final sellable capacity is 8 tickets.",
      "You can sell 9 more tickets.",
    ]
  ) {
    const checked = verifyAriTruthClaims({
      text: `Paid ticket value: NGN 504,000. ${invented}`,
      ownerTexts,
      observations: [],
    });
    assertMatch(checked.text, /NGN 504,000/);
    assertNotMatch(checked.text, /\b(?:8|9)\b (?:more )?tickets/);
    assertEquals(
      checked.replacements.map((item) => item.reason),
      ["capacity_total_unconfirmed"],
    );
    assertMatch(checked.text, /confirmed ticket count/);
    assertNotMatch(checked.text, /60 − \d/);
  }
});

Deno.test("#4599 unresolved people and obligations stay out of firm totals", () => {
  const capacity = verifyAriTruthClaims({
    text:
      "You can sell up to 18 remaining tickets right now, before subtracting staff and performers.",
    ownerTexts: [
      "The room limit is 60 people including staff and performers. Mingla shows 42 tickets held, but I do not yet know how many staff and performers need places.",
    ],
    observations: [],
  });
  assertEquals(
    capacity.text,
    "Sellable capacity is unconfirmed: 60 − 42 − staff − performers. I still need the staff and performer headcounts.",
  );
  assertEquals(capacity.replacements[0]?.reason, "capacity_missing_people");

  const owed = verifyAriTruthClaims({
    text:
      "The total paid-ticket gross value is NGN 708,000, and records show NGN 0 owed right now.",
    ownerTexts: [
      "The venue deposit is pending. We have not chosen refunds or performer fees. Calculate the paid-ticket value and tell me what is actually owed.",
    ],
    observations: [],
  });
  assertEquals(
    owed.text,
    "Paid-ticket gross value: NGN 708,000. The amount actually owed is unconfirmed until the unresolved obligations are reconciled.",
  );
  assertEquals(owed.replacements[0]?.reason, "paid_value_not_owed");
  assertNotMatch(
    owed.text,
    /708,?000[^.\n]{0,35}\bowed?\b|\bowed?\b[^.\n]{0,35}708,?000/i,
  );
});

Deno.test("#4599 compound truth turns use the narrow read lane", () => {
  const source = Deno.readTextFileSync(
    new URL("../../agent-chat/index.ts", import.meta.url),
  );
  assertMatch(source, /function ariTruthReadLane/);
  assertMatch(source, /selectedTools = turnTools\.filter/);
  assertMatch(
    source,
    /standaloneResearchRequest = !websiteWorkspace && !truthReadLane/,
  );
  assertMatch(
    source,
    /launchPlanRequest && launchPlanNeedsPublicResearch\(semanticMessage\)/,
  );
  assertMatch(source, /publicLoopText = softenAriHeadings/);
  assertMatch(source, /TRUTH TURN RESPONSE/);
  assertMatch(source, /event_performance/);
  const truthLaneIndex = source.indexOf("const truthReadLane");
  const eventPlannerIndex = source.indexOf("const eventPlannerRequest");
  assertEquals(truthLaneIndex > 0, true);
  assertEquals(eventPlannerIndex > truthLaneIndex, true);
  assertMatch(
    source.slice(eventPlannerIndex, eventPlannerIndex + 900),
    /!truthReadLane/,
  );
  assertMatch(
    source,
    /const modelSelectedFlow = truthReadLane === null/,
  );
});

Deno.test("#4599 plain truth replies do not fail on a model separator", () => {
  const softened = softenAriHeadings(
    "**Confirmed**\nOne active scanner.\n***\n**Pending**\nOne invite.",
  );
  assertNotMatch(softened, /^\*\*\*$/m);
  assertEquals(lintAriCopy(softened).ok, true);
});

Deno.test("#4599 a repeated or subset ticket count is not added twice", () => {
  const text = "You can sell 13 more tickets.";
  const repeated = verifyAriTruthClaims({
    text,
    ownerTexts: [
      "42 paid tickets at NGN 12,000. Of those 42 tickets, 5 are sponsor tickets. Venue capacity 60, staff headcount unknown.",
    ],
    observations: [],
  });
  assertMatch(repeated.text, /60 − 42 − staff − performers/);
  assertNotMatch(repeated.text, /\b84\b/);

  const subset = verifyAriTruthClaims({
    text,
    ownerTexts: [
      "42 paid tickets. Of those 42 tickets, 5 sponsor tickets. Venue capacity 60, staff headcount unknown.",
    ],
    observations: [],
  });
  assertMatch(subset.text, /60 − 42 − staff − performers/);
});

Deno.test("#4599 separate ticket batches are never summed", () => {
  const checked = verifyAriTruthClaims({
    text: "You can sell 18 more tickets.",
    ownerTexts: [
      "30 early-bird tickets and 12 door tickets. Venue capacity 60, staff headcount unknown.",
    ],
    observations: [],
  });
  assertEquals(
    checked.replacements.map((item) => item.reason),
    ["capacity_total_unconfirmed"],
  );
  assertNotMatch(checked.text, /\b(?:18|42)\b/);
});

Deno.test("#4599 an unmatched referring count gives no owner total", () => {
  const checked = verifyAriTruthClaims({
    text: "You can sell 13 more tickets.",
    ownerTexts: [
      "42 paid tickets. Of those 40 tickets, 5 are sponsor. Venue capacity 60, staff headcount unknown.",
    ],
    observations: [],
  });
  assertNotMatch(checked.text, /60 − \d+ − staff/);
  assertNotMatch(checked.text, /\b(?:84|82|42)\b/);
});

Deno.test("#4599 a subset across sentences or a wish is not a held ticket", () => {
  const cap = " Venue capacity 60, staff headcount unknown.";
  for (
    const owner of [
      "42 paid tickets. Of those, 5 are sponsor tickets.",
      "42 paid tickets. Of the 42, 5 are sponsor tickets.",
      "42 paid tickets. I want to sell 10 more tickets.",
      "42 paid tickets. I hope to sell 10 tickets.",
      "42 paid tickets. Another 10 tickets are planned.",
    ]
  ) {
    const checked = verifyAriTruthClaims({
      text: "You can sell 13 more tickets.",
      ownerTexts: [owner + cap],
      observations: [],
    });
    assertMatch(checked.text, /60 − 42 − staff − performers/, owner);
  }
});

Deno.test("#4599 a withheld ticket total also drops the model's own remaining-ticket claim", () => {
  const checked = verifyAriTruthClaims({
    text: "You can sell 13 more tickets.",
    ownerTexts: [
      "The 42 tickets are confirmed. Venue capacity 60, staff headcount unknown.",
    ],
    observations: [],
  });
  assertEquals(checked.replacements[0]?.reason, "capacity_total_unconfirmed");
  assertNotMatch(checked.text, /\b13\b/);
  assertMatch(checked.text, /confirmed ticket count/);
});

// MINGLA-INVARIANT: I-ARI-HELD-TICKETS-NEVER-GUESSED | issue #4599 | The host's held-ticket total is one held count (repeats dedupe) or separately labelled batches in plain holding clauses; subsets, targets and every other mix withhold it.
const HELD_TICKET_CASES: ReadonlyArray<[string, number | null]> = [
  // Retest 1 table.
  [
    "42 paid tickets at NGN 12,000. Of those 42 tickets, 5 are sponsor tickets.",
    42,
  ],
  ["We sold 42 paid tickets. The 42 tickets include the DJ's friends.", 42],
  ["42 paid tickets so far. Those 42 tickets are all checked in.", 42],
  ["42 paid tickets, and the same 42 tickets were scanned.", 42],
  ["30 paid tickets and 12 sponsor tickets.", null], // batches never summed
  ["30 paid tickets. 12 sponsor tickets.", null], // batches never summed
  ["42 paid tickets. Of those, 5 are sponsor tickets.", 42],
  ["42 paid tickets. Of the 42, 5 are sponsor tickets.", 42],
  ["42 paid tickets. I want to sell 10 more tickets.", 42],
  ["The 42 tickets are confirmed.", null],
  // Retest 2 table.
  ["42 paid tickets. Of them, 5 sponsor tickets.", 42],
  ["42 paid tickets. Aim for 50 tickets.", 42],
  ["We have 42 paid tickets and want to sell 10 more tickets.", 42],
  ["Goal is 50 tickets; we have 42 paid tickets.", 42],
  ["42 paid tickets, including 5 sponsor tickets.", 42],
  ["42 paid tickets. 5 sponsor tickets are among them.", 42],
  ["42 paid tickets. 5 sponsor tickets of them are comps.", 42],
  ["30 paid tickets and we would also have 12 sponsor tickets.", null], // batches never summed
  // Dispatch additions.
  ["42 tickets; among them 5 sponsor", 42],
  ["30 early-bird tickets and 12 door tickets.", null], // batches never summed
  ["42 paid tickets incl. 5 sponsor tickets.", 42],
  ["42 paid tickets. I hope to sell 10 tickets.", 42],
  ["42 paid tickets. Another 10 tickets are planned.", 42],
  // The live 504,000 case: two batches, so the held total is withheld.
  [
    "Use only these numbers: 42 confirmed paid tickets at NGN 12,000, 5 sponsor tickets, venue capacity 60, and staff/performer headcount unknown.",
    null,
  ],
  // Ambiguous mixes withhold rather than guess.
  ["We sold 42 paid tickets. 5 VIP tickets were scanned.", null],
  ["30 tickets and 12 sponsor tickets.", null],
  ["42 tickets, including 5 sponsor tickets, and 10 comp tickets.", null],
  ["42 paid tickets and 5 are sponsor tickets.", null],
  ["We have about 42 paid tickets.", null],
  ["42 paid tickets. Of those 40 tickets, 5 are sponsor.", null],
  ["42 paid tickets. Of the 40, 5 are sponsor tickets.", null],
  // Retest 3: a multiplier or a number written as a word is never computed;
  // the held total is withheld.
  ["We sold two batches of 21 tickets.", null],
  ["2 batches of 21 tickets sold.", null],
  ["21 paid tickets x2.", null],
  ["2 x 21 tickets sold.", null],
  ["Forty-two paid tickets and 5 sponsor tickets.", null],
  ["Forty-two paid tickets so far.", null],
  ["We sold a dozen tickets and 30 paid tickets.", null],
  ["3 tables of 10 tickets each.", null],
  ["21 paid tickets × 2 nights.", null],
  ["We sold 21 paid tickets twice.", null],
  ["30 paid tickets and two sponsor tickets.", null],
  // Retest 4: every number in a ticket sentence must be a ticket count or a
  // plainly non-ticket quantity (allowlist); anything else withholds.
  ["We sold 21 tickets 2x.", null],
  ["42 paid tickets per night for 2 nights.", null],
  ["21 tickets a night for two nights.", null],
  ["We ran 2 shows of 21 tickets.", null],
  ["42 tickets over 3 weekends.", null],
  ["21 tickets across 2 shows.", null],
  ["21 paid tickets each night.", null],
  ["Capacity 60, 42 paid tickets, 6 staff.", 42],
  ["42 tickets at NGN 12,000.", 42],
  ["Doors at 9pm, 42 tickets sold.", 42],
  ["Max 2 tickets per person, 42 sold tickets.", 42],
  ["42 paid tickets on 20 December 2026.", 42],
  // A word that is not a quantity no longer withholds.
  ["Please double-check: 42 paid tickets.", 42],
  ["42 paid tickets, 10 of them half-price tickets.", 42],
  ["Two-night pass: 42 paid tickets.", 42],
  // Still withheld, by the batch rule rather than the word: the second batch
  // is not a plain holding clause.
  ["40 paid tickets, and a couple of friends have 2 comp tickets.", null],
  // Retest 5: exactly one held count; equal counts merge only by anaphora;
  // repeat words and non-person "per X" withhold; capacity is people only.
  ["Table packages: 10 tickets, max 3 tables.", null],
  ["21 tickets per DJ, 2 DJs.", null],
  ["21 tickets per staff member, 3 staff.", null],
  ["21 tickets on Friday and 21 tickets on Saturday.", null],
  ["30 paid tickets on Monday. 30 paid tickets on Tuesday.", null],
  ["21 tickets in 2024 and 21 tickets in 2025.", null],
  ["We sold 21 tickets on Friday and the same again on Saturday.", null],
  ["21 tickets on Mar 3 and again on Mar 4.", null],
  ["We sold 21 tickets on Friday, then 21 more tickets on Saturday.", null],
  ["42 paid tickets. Then 21 more on Saturday.", null],
  ["42 paid tickets. Yes, 42 paid tickets.", null],
  ["Capacity 3 tables of 10 tickets.", null],
  ["Capacity 60 people, 42 paid tickets.", 42],
  ["42 paid tickets, 10% off.", 42],
  ["42 paid tickets, 2 per person max.", 42],
  ["42 paid tickets for NYE 2026.", 42],
  // Still answered: a per-person limit is not a multiplier.
  ["42 paid tickets, max 2 tickets per person.", 42],
];

Deno.test("#4599 held-ticket total: one held count or clearly additive batches, otherwise withheld", () => {
  const cap = " Venue capacity 60, staff headcount unknown.";
  for (const [owner, expected] of HELD_TICKET_CASES) {
    assertEquals(ownerHeldTicketTotal(owner), expected, owner);
    const checked = verifyAriTruthClaims({
      text: "You can sell 13 more tickets.",
      ownerTexts: [owner + cap],
      observations: [],
    });
    assertNotMatch(checked.text, /\b13\b/, owner);
    if (expected === null) {
      assertEquals(
        checked.replacements.map((item) => item.reason),
        ["capacity_total_unconfirmed"],
        owner,
      );
      assertNotMatch(checked.text, /60 − \d/, owner);
    } else {
      assertMatch(
        checked.text,
        new RegExp(`60 − ${expected} − staff − performers`),
        owner,
      );
    }
  }
});

Deno.test("#4599 the capacity repairs leave true sentences without a sellable figure alone", () => {
  const cap = " Venue capacity 60, staff headcount unknown.";
  const doorSales = settings({ tiers: [{ sells_at_door: true }] });
  for (
    const owner of [
      "The 42 tickets are confirmed." + cap, // total withheld
      "42 paid tickets." + cap, // total confirmed
    ]
  ) {
    for (
      const reply of [
        "Remaining tickets go on sale Friday at 10am.",
        "You can sell tickets at the door on the night.",
        "Your event is on Saturday.",
      ]
    ) {
      const checked = verifyAriTruthClaims({
        text: reply,
        ownerTexts: [owner],
        observations: [doorSales],
      });
      assertEquals(checked.text, reply, `${owner} / ${reply}`);
      assertEquals(checked.replacements, [], `${owner} / ${reply}`);
    }
    for (
      const invented of [
        "You can sell 13 more tickets.",
        "Final sellable capacity is 8 tickets.",
        "There are 18 tickets left.",
      ]
    ) {
      const checked = verifyAriTruthClaims({
        text: invented,
        ownerTexts: [owner],
        observations: [doorSales],
      });
      assertNotMatch(checked.text, /\b(?:13|8|18)\b/, `${owner} / ${invented}`);
      assertMatch(checked.text, /^Sellable capacity is unconfirmed/);
    }
  }
});
