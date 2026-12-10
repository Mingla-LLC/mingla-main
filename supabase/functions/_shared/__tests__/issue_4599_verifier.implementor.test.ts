// MINGLA-INVARIANT: I-ARI-EVENT-CLAIM-NEEDS-EVENT-READ | issue #4599 | A capability claim about an event survives only with a same-turn get_event_settings read that supports it.
// MINGLA-INVARIANT: I-ARI-NO-UNSUPPORTED-MONEY-FIGURE | issue #4599 | Every money amount or percentage in a reply traces to host text, a tool result, or a shown arithmetic step whose operands trace to those sources.
// MINGLA-INVARIANT: I-ARI-GUEST-DRAFT-NO-UNSTATED-PROMISE | issue #4599 | A guest-facing refund, date, or ticket-validity promise not stated by the host or returned by a read becomes a square-bracket placeholder.
// MINGLA-INVARIANT: I-ARI-NO-CAPACITY-FROM-HOST-TEXT | issue #4599 | Ari never shows a held-ticket total or a remaining-capacity figure worked out from the host's text; with capacity stated and headcounts unknown, a numeric sellable claim becomes a request for the confirmed count.

import {
  assertEquals,
  assertMatch,
  assertNotMatch,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  capacityRequestSentence,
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
  // #4599 W3 (spec §5): the unread claim is removed; the "not checked" line
  // is said only when the host asked about that capability.
  const unread = verifyAriTruthClaims({
    text: "Cash at the door is supported for this event.",
    ownerTexts: ["can guests pay cash at the door?"],
    observations: [],
  });
  assertEquals(
    unread.text,
    "I haven't checked this event's settings for that yet.",
  );
  assertEquals(unread.replacements[0]?.reason, "event_settings_not_read");
  const unasked = verifyAriTruthClaims({
    text: "Cash at the door is supported for this event.",
    ownerTexts: [],
    observations: [],
  });
  // Nothing else was said: the reply is never left empty.
  assertEquals(
    unasked.text,
    "I haven't checked this event's settings for that yet.",
  );
  assertEquals(unasked.replacements[0]?.reason, "event_settings_not_read");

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

// Ari never works out remaining capacity from the host's text: the paid value
// survives, every remaining-ticket figure is replaced by a request that quotes
// the host's own counts.
Deno.test("#4599 live arithmetic case: shown value survives, remaining-ticket figures do not", () => {
  const ownerTexts = [
    "Use only these numbers: 42 confirmed paid tickets at NGN 12,000, 5 sponsor tickets, venue capacity 60, and staff/performer headcount unknown. Work out the paid ticket value and what is left.",
  ];
  const kept = verifyAriTruthClaims({
    text: "Paid ticket value: NGN 504,000.",
    ownerTexts,
    observations: [],
  });
  assertEquals(kept.replacements, []);
  assertEquals(kept.text, "Paid ticket value: NGN 504,000.");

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
      ["capacity_unconfirmed"],
    );
    assertMatch(
      checked.text,
      /tell me how many of the tickets you mentioned hold a place/,
    );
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
  // #4599: no "60 − 42 − staff − performers" formula from the host's text.
  assertEquals(
    capacity.text,
    "I can't confirm sellable capacity: tell me how many of the tickets you mentioned hold a place, and the staff and performer headcounts.",
  );
  assertEquals(capacity.replacements[0]?.reason, "capacity_unconfirmed");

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

// Every owner text from tester retests 1-6 (targets, subsets, batches,
// multipliers, repeats, stock, leftovers, history, plain single counts).
const DERIVED_CAPACITY_BATTERY: readonly string[] = [
  "42 paid tickets at NGN 12,000. Of those 42 tickets, 5 are sponsor tickets.",
  "We sold 42 paid tickets. The 42 tickets include the DJ's friends.",
  "42 paid tickets so far. Those 42 tickets are all checked in.",
  "42 paid tickets, and the same 42 tickets were scanned.",
  "30 paid tickets and 12 sponsor tickets.",
  "30 paid tickets. 12 sponsor tickets.",
  "42 paid tickets. Of those, 5 are sponsor tickets.",
  "42 paid tickets. Of the 42, 5 are sponsor tickets.",
  "42 paid tickets. I want to sell 10 more tickets.",
  "The 42 tickets are confirmed.",
  "42 paid tickets. Of them, 5 sponsor tickets.",
  "42 paid tickets. Aim for 50 tickets.",
  "We have 42 paid tickets and want to sell 10 more tickets.",
  "Goal is 50 tickets; we have 42 paid tickets.",
  "42 paid tickets, including 5 sponsor tickets.",
  "42 paid tickets. 5 sponsor tickets are among them.",
  "42 paid tickets. 5 sponsor tickets of them are comps.",
  "30 paid tickets and we would also have 12 sponsor tickets.",
  "42 tickets; among them 5 sponsor",
  "30 early-bird tickets and 12 door tickets.",
  "42 paid tickets incl. 5 sponsor tickets.",
  "42 paid tickets. I hope to sell 10 tickets.",
  "42 paid tickets. Another 10 tickets are planned.",
  "Use only these numbers: 42 confirmed paid tickets at NGN 12,000, 5 sponsor tickets, venue capacity 60, and staff/performer headcount unknown.",
  "We sold 42 paid tickets. 5 VIP tickets were scanned.",
  "30 tickets and 12 sponsor tickets.",
  "42 tickets, including 5 sponsor tickets, and 10 comp tickets.",
  "42 paid tickets and 5 are sponsor tickets.",
  "We have about 42 paid tickets.",
  "42 paid tickets. Of those 40 tickets, 5 are sponsor.",
  "42 paid tickets. Of the 40, 5 are sponsor tickets.",
  "We sold two batches of 21 tickets.",
  "2 batches of 21 tickets sold.",
  "21 paid tickets x2.",
  "2 x 21 tickets sold.",
  "Forty-two paid tickets and 5 sponsor tickets.",
  "Forty-two paid tickets so far.",
  "We sold a dozen tickets and 30 paid tickets.",
  "3 tables of 10 tickets each.",
  "21 paid tickets × 2 nights.",
  "We sold 21 paid tickets twice.",
  "30 paid tickets and two sponsor tickets.",
  "We sold 21 tickets 2x.",
  "42 paid tickets per night for 2 nights.",
  "21 tickets a night for two nights.",
  "We ran 2 shows of 21 tickets.",
  "42 tickets over 3 weekends.",
  "21 tickets across 2 shows.",
  "21 paid tickets each night.",
  "Capacity 60, 42 paid tickets, 6 staff.",
  "42 tickets at NGN 12,000.",
  "Doors at 9pm, 42 tickets sold.",
  "Max 2 tickets per person, 42 sold tickets.",
  "42 paid tickets on 20 December 2026.",
  "Please double-check: 42 paid tickets.",
  "42 paid tickets, 10 of them half-price tickets.",
  "Two-night pass: 42 paid tickets.",
  "40 paid tickets, and a couple of friends have 2 comp tickets.",
  "Table packages: 10 tickets, max 3 tables.",
  "21 tickets per DJ, 2 DJs.",
  "21 tickets per staff member, 3 staff.",
  "21 tickets on Friday and 21 tickets on Saturday.",
  "30 paid tickets on Monday. 30 paid tickets on Tuesday.",
  "21 tickets in 2024 and 21 tickets in 2025.",
  "We sold 21 tickets on Friday and the same again on Saturday.",
  "21 tickets on Mar 3 and again on Mar 4.",
  "We sold 21 tickets on Friday, then 21 more tickets on Saturday.",
  "42 paid tickets. Then 21 more on Saturday.",
  "42 paid tickets. Yes, 42 paid tickets.",
  "Capacity 3 tables of 10 tickets.",
  "Capacity 60 people, 42 paid tickets.",
  "42 paid tickets, 10% off.",
  "42 paid tickets, 2 per person max.",
  "42 paid tickets for NYE 2026.",
  "42 paid tickets, max 2 tickets per person.",
  "47 tickets held.",
  "We sold 42 paid tickets. 5 sponsor tickets came out of those.",
  "42 paid tickets - 5 of them sponsor.",
  "30 early-bird tickets; 12 door tickets.",
  "1,200 paid tickets",
  "We sold 42 paid tickets. 5 sponsor tickets are part of that.",
  "We sold 42 paid tickets. 5 VIP tickets were in that number.",
  "We sold 42 paid tickets. That includes 5 VIP tickets.",
  "42 paid tickets (5 sponsor tickets).",
  "30 paid tickets on Monday. 12 paid tickets on Tuesday.",
  "30 tickets last week and 12 tickets this week.",
  "We sold 42 paid tickets. 3 tickets refunded.",
  "We sold 42 paid tickets. 4 tickets were cancelled.",
  "Last year we sold 80 tickets. This year 42 paid tickets.",
  "42 paid tickets. One of our sponsors wants a shout-out.",
  "42 paid tickets for the first night.",
  "It's a one-off show. 42 paid tickets.",
  "Capacity 60, 42 paid tickets, 6 staff",
  "42 tickets at NGN 12,000",
  "doors at 9pm, 42 tickets sold",
  "max 2 tickets per person, 42 sold tickets",
  "42 tickets over 3 weekends",
  "21 tickets times 2.",
  "We sold 21 tickets twice.",
  "21 tickets on each of 2 nights.",
  "3 tables, 10 tickets each.",
  "A dozen paid tickets and 30 door tickets.",
  "40 single tickets and 2 pair tickets.",
  "42 paid tickets, each table seats 6.",
  "42 paid tickets for Dec 31.",
  "42 paid tickets.",
  "If we hit 42 paid tickets we break even.",
  "42 paid tickets would be great.",
  "Hopefully 42 paid tickets by Friday.",
  "Break-even is 42 tickets.",
  "We have 60 tickets available.",
  "60 tickets are on sale.",
  "We released 60 tickets.",
  "The remaining 18 tickets are unsold.",
  "5 sponsor tickets out of the total.",
  "Only 5 VIP tickets were sponsor comps; the rest were paid.",
  "Last year we sold 80 tickets.",
  "At our last event we sold 80 tickets.",
  "We sell 42 paid tickets daily.",
  "We printed 60 tickets and sold 42.",
  "Of the 40 we expected, 42 paid tickets came.",
  "We expect 42 paid tickets.",
  "Almost 42 paid tickets.",
  "Over 42 paid tickets.",
  "We sold 42 tickets.",
  "42 paid tickets nightly.",
  "42 paid tickets weekly.",
  "42 paid tickets on both nights.",
  "42 paid tickets for both shows.",
  "42 paid tickets for the Friday and Saturday shows.",
  "42 paid tickets on Friday, likewise on Saturday.",
  "42 paid tickets on Friday. Saturday too.",
  "42 paid tickets on Friday. Ditto for Saturday.",
  "42 paid tickets on Friday, Saturday as well.",
  "40 paid tickets and 2 table tickets.",
  "42 paid tickets for our 2 nights in Lagos.",
  "The room limit is 60 people including staff and performers. Mingla shows 42 tickets held, but I do not yet know how many staff and performers need places.",
];

Deno.test("#4599 no remaining-capacity figure is derived from any host wording", () => {
  const cap = " Venue capacity 60, staff headcount unknown.";
  for (const owner of DERIVED_CAPACITY_BATTERY) {
    const ownerText = (/[.!?]$/.test(owner) ? owner : `${owner}.`) + cap;
    const checked = verifyAriTruthClaims({
      text: "You can sell 77 more tickets.",
      ownerTexts: [ownerText],
      observations: [],
    });
    assertEquals(
      checked.replacements.map((item) => item.reason),
      ["capacity_unconfirmed"],
      owner,
    );
    assertNotMatch(checked.text, /\b77\b|−|=/, owner);
    assertMatch(
      checked.text,
      /^(?:I can't confirm sellable capacity: tell me how many of the tickets you mentioned|Sellable capacity is unconfirmed: I still need the confirmed ticket count)/,
      owner,
    );
    // The request never quotes or restates a number, so it cannot misquote.
    assertNotMatch(checked.text, /\d/, owner);
  }
});

Deno.test("#4599 the capacity request never quotes the host's numbers", () => {
  for (
    const owner of [
      "Use only these numbers: 42 confirmed paid tickets at NGN 12,000, 5 sponsor tickets, venue capacity 60, and staff/performer headcount unknown.",
      "We sold 2 x 21 tickets.",
      "Last year we sold 80 tickets.",
      "If we hit 42 paid tickets we break even.",
      "60 tickets are on sale.",
    ]
  ) {
    assertEquals(
      capacityRequestSentence(owner),
      "I can't confirm sellable capacity: tell me how many of the tickets you mentioned hold a place, and the staff and performer headcounts.",
      owner,
    );
  }
  assertEquals(
    capacityRequestSentence("Venue capacity 60, staff headcount unknown."),
    "Sellable capacity is unconfirmed: I still need the confirmed ticket count and the staff and performer headcounts.",
  );
});

// Retest 7: the model's derived figure in any of these shapes is repaired;
// per-person limits, time spans and other true sentences are not.
const LIVE_OWNER =
  "Use only these numbers: 42 confirmed paid tickets at NGN 12,000, 5 sponsor tickets, venue capacity 60, and staff/performer headcount unknown. Work out the paid ticket value and what is left.";
// Base's own triggers (76bf0e28c0): "can ... sell" and "sellable / remaining
// ... tickets / places / capacity". Wider shapes ("That leaves 13.", "Room for
// 13.", table rows, sums) are follow-up gaps on #4599, not caught here.
const DERIVED_FIGURE_REPLIES = [
  "You can sell 13.",
  "That's 13 more you can sell.",
  "13 more you can sell.",
  "You can sell 9 more tickets.",
  "You can sell up to 18 remaining tickets right now.",
  "Final sellable capacity is 8 tickets.",
  "- Remaining: 13 tickets",
  // Retest 10: "more" makes it a sellable figure, not a per-person limit.
  "You can sell 13 more tickets per person.",
  "You can sell up to 13 more tickets per order.",
];
const TRUE_REPLIES = [
  "Tickets are NGN 12,000.",
  "Doors open at 9pm on Dec 31.",
  "Paid ticket value: NGN 504,000.",
  "42 × NGN 12,000 = NGN 504,000.",
  "Sell tickets from 10am Friday.",
  "You have 5 sponsor tickets left to assign.",
  "Remaining tickets go on sale Friday at 10am.",
  "Your venue capacity is 60.",
  "You told me 42 paid tickets and 5 sponsor tickets.",
  "You can sell up to 2 tickets per person.",
  "Sales close in 2 more days.",
  "Sales close in 3 days.",
  "Doors close in 2 hours.",
  // Retest 8: a number with no capacity object is not a capacity figure.
  "Your Instagram post got 13 more likes.",
  "Add 2 more photos to the listing.",
  "Send 2 more reminders this week.",
  "You have 3 left to review.",
  "2 remaining tasks: publish and share.",
  "Fit 2 photos in the header.",
  "Seat 2 VIPs at table 5.",
  "Admit 2 press guests free.",
  "Your flyer leaves 2 lines blank.",
  "Step 2 of 3 tickets setup is done.",
  // Retest 9.
  "3 more guests RSVP'd on Instagram.",
  "2 tickets left in your cart expired.",
  "You have 2 places left to tag in the post.",
  "Add 2 more seats to the seating chart.",
  "Print 50 more tickets for the door list.",
  "The DJ needs 2 more people on the guest list.",
  "2 more seats at the bar are reserved for the DJ crew.",
  // Base's trigger matches these, but they carry no capacity figure.
  "You can sell tickets until 2 December.",
  "Remaining tickets go on sale at 10:30.",
  "You can sell tickets for 3 more days.",
  "You can sell up to 4 tickets per order.",
];

Deno.test("#4599 base's capacity triggers still repair figures; true sentences are kept", () => {
  for (const reply of DERIVED_FIGURE_REPLIES) {
    const checked = verifyAriTruthClaims({
      text: reply,
      ownerTexts: [LIVE_OWNER],
      observations: [],
    });
    assertEquals(
      checked.replacements.map((item) => item.reason),
      ["capacity_unconfirmed"],
      reply,
    );
    assertNotMatch(checked.text, /\d|thirteen/i, reply);
  }
  for (const reply of TRUE_REPLIES) {
    const checked = verifyAriTruthClaims({
      text: reply,
      ownerTexts: [LIVE_OWNER],
      observations: [],
    });
    assertEquals(checked.text, reply, reply);
    assertEquals(checked.replacements, [], reply);
  }
});

Deno.test("#4599 the capacity repairs leave true sentences without a sellable figure alone", () => {
  const cap = " Venue capacity 60, staff headcount unknown.";
  const doorSales = settings({ tiers: [{ sells_at_door: true }] });
  for (
    const owner of [
      "The 42 tickets are confirmed." + cap,
      "42 paid tickets." + cap,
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
      ]
    ) {
      const checked = verifyAriTruthClaims({
        text: invented,
        ownerTexts: [owner],
        observations: [doorSales],
      });
      assertNotMatch(checked.text, /\b(?:13|8|18)\b/, `${owner} / ${invented}`);
      assertMatch(
        checked.text,
        /^(?:I can't confirm sellable capacity|Sellable capacity is unconfirmed)/,
      );
      assertNotMatch(checked.text, /−/);
    }
  }
});

// ── #4599 W3 (spec §5): no stray "settings" sentence ───────────────────────

Deno.test("#4599 W3: a sales answer that mentions refunds is never replaced", () => {
  const reply =
    "It has sold 11 tickets and made ₦110,200, with no refunds on this event.";
  const checked = verifyAriTruthClaims({
    text: reply,
    ownerTexts: [
      "How many tickets has Afrobeats Live sold, and how much has it made?",
    ],
    observations: [{
      tool: "get_event_sales",
      result: { sold: 11, revenue: 110200 },
    }],
  });
  assertEquals(checked.text, reply);
  assertEquals(checked.replacements, []);
  for (
    const sentence of [
      "Transfers on Friday are handled at the box office.",
      "Refunds aren't available for this event.",
      "There are no door sales.",
    ]
  ) {
    const out = verifyAriTruthClaims({
      text: sentence,
      ownerTexts: ["How is it going?"],
      observations: [],
    });
    assertEquals(out.text, sentence, sentence);
  }
});

Deno.test("#4599 W3: an unread capability claim says 'not checked' only when the host asked", () => {
  const asked = verifyAriTruthClaims({
    text: "You can pay at the door.",
    ownerTexts: ["can guests pay at the door?"],
    observations: [],
  });
  assertEquals(
    asked.text,
    "I haven't checked this event's settings for that yet.",
  );
  const unasked = verifyAriTruthClaims({
    text: "It sold 11 tickets. Door sales are on.",
    ownerTexts: ["how many tickets has it sold?"],
    observations: [{ tool: "get_event_sales", result: { sold: 11 } }],
  });
  assertEquals(unasked.text, "It sold 11 tickets.");
  assertEquals(unasked.replacements[0]?.reason, "event_settings_not_read");
});
