/**
 * issue #4557 item 3 — the card payment page read "Tickets — Tickets".
 *
 * index.ts named the hosted line from `session.eventName` and the buyer push
 * from `session.eventTitle`; no session RPC returns either, so the line always
 * fell back to "Tickets" and the push said "your event". The function now
 * reads `events.title` once per request and names the line from the session's
 * ticket lines.
 *
 * FAILS-ON-REVERT: put `Tickets — ${eventName}` back, drop `title` from the
 * events select, or pass `session.eventTitle` to the push and a case fails.
 */
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  eventTitleFromRow,
  HOSTED_LINE_ITEM_NAME_MAX,
  hostedLineItemName,
} from "../hostedLineItemName.ts";

const TITLE = "Members' Table: November";
const line = (
  ticketTypeId: string,
  ticketName: string,
  quantity: number,
) => ({ ticketTypeId, ticketName, quantity, unitPriceCents: 600 });

Deno.test("one ticket type: '<ticket type> — <event title>'", () => {
  assertEquals(
    hostedLineItemName(TITLE, [line("tt-1", "General admission", 2)]),
    "General admission — Members' Table: November",
  );
});

Deno.test("several ticket types: '<total quantity> tickets — <event title>'", () => {
  assertEquals(
    hostedLineItemName(TITLE, [
      line("tt-1", "General admission", 2),
      line("tt-2", "VIP", 1),
    ]),
    "3 tickets — Members' Table: November",
  );
});

Deno.test("two lines of the same type still read as that type", () => {
  assertEquals(
    hostedLineItemName(TITLE, [
      line("tt-1", "General admission", 1),
      line("tt-1", "General admission", 1),
    ]),
    "General admission — Members' Table: November",
  );
});

Deno.test("missing title: the ticket part alone, never 'Tickets — Tickets'", () => {
  assertEquals(
    hostedLineItemName("", [line("tt-1", "General admission", 2)]),
    "General admission",
  );
  assertEquals(
    hostedLineItemName(null, [line("tt-1", "GA", 1), line("tt-2", "VIP", 1)]),
    "2 tickets",
  );
  assertEquals(hostedLineItemName(undefined, undefined), "Tickets");
  assertEquals(hostedLineItemName("   ", []), "Tickets");
});

Deno.test("unusable lines fall back to 'Tickets — <event title>'", () => {
  assertEquals(hostedLineItemName(TITLE, undefined), `Tickets — ${TITLE}`);
  assertEquals(
    hostedLineItemName(TITLE, [{ ticketName: "GA", quantity: 0 }, null, "x"]),
    `Tickets — ${TITLE}`,
  );
  // A single type with no name reads as a count.
  assertEquals(
    hostedLineItemName(TITLE, [line("tt-1", "", 2)]),
    `2 tickets — ${TITLE}`,
  );
});

Deno.test("several dates: never a unit count posing as tickets", () => {
  // 2 GA + 1 VIP over 3 days: the session holds 6 + 3 units, no per-day split.
  const units = [line("tt-1", "General admission", 6), line("tt-2", "VIP", 3)];
  assertEquals(hostedLineItemName(TITLE, units, 3), `Tickets — ${TITLE}`);
  assertEquals(hostedLineItemName("", units, 3), "Tickets");
  // One type over several dates still names the type, with no number.
  assertEquals(
    hostedLineItemName(TITLE, [line("tt-1", "General admission", 6)], 3),
    "General admission — Members' Table: November",
  );
  // A single date (or none) keeps the count.
  assertEquals(hostedLineItemName(TITLE, units, 1), `9 tickets — ${TITLE}`);
  assertEquals(hostedLineItemName(TITLE, units, 0), `9 tickets — ${TITLE}`);
});

Deno.test("index.ts passes the cart's date count", () => {
  assert(
    code.includes("orderedEventDateIds.length,\n      );") ||
      /hostedLineItemName\([\s\S]*?orderedEventDateIds\.length,\s*\)/.test(
        code,
      ),
  );
});

Deno.test("a very long name stays inside the provider limit", () => {
  const name = hostedLineItemName("x".repeat(400), [line("tt-1", "GA", 1)]);
  assertEquals(name.length, HOSTED_LINE_ITEM_NAME_MAX);
  assert(name.endsWith("…"));
});

Deno.test("eventTitleFromRow reads a trimmed title, else ''", () => {
  assertEquals(
    eventTitleFromRow({ brand_id: "b", title: `  ${TITLE} ` }),
    TITLE,
  );
  assertEquals(eventTitleFromRow({ brand_id: "b", title: null }), "");
  assertEquals(eventTitleFromRow(null), "");
});

// The handler needs Stripe and Supabase deps, so the wiring is asserted in
// code (comments stripped), as the #4656 suite does.
const source = await Deno.readTextFile(new URL("../index.ts", import.meta.url));
const code = source.replace(/\/\*[\s\S]*?\*\//g, "").split("\n")
  .filter((l) => !l.trim().startsWith("//")).join("\n");

Deno.test("index.ts loads the title once, before both uses", () => {
  const select = code.indexOf('.select("brand_id, title")');
  assert(select > 0, "the referral events select carries title");
  const load = code.indexOf(
    "const eventTitle = eventTitleFromRow(referralEventRow);",
  );
  assert(load > select, "the title is read from that row");
  const push = code.indexOf(
    "fireBuyerPurchaseConfirmationPush(supabase as never, {",
  );
  const hosted = code.indexOf("hostedLineItemName(");
  assert(push > load && hosted > load, "both uses come after the load");
});

Deno.test("the push carries the loaded title and the line uses the helper", () => {
  const push = code.indexOf(
    "fireBuyerPurchaseConfirmationPush(supabase as never, {",
  );
  const pushArgs = code.slice(push, code.indexOf("})", push));
  assert(
    /\n\s*eventTitle,\n/.test(pushArgs),
    "push passes the loaded eventTitle",
  );
  assert(
    !code.includes("session.eventTitle"),
    "no read of the never-returned session.eventTitle",
  );
  assert(
    !code.includes("session.eventName"),
    "no read of the never-returned session.eventName",
  );
  assert(
    code.includes("name: hostedLineName,"),
    "the hosted line uses the helper's name",
  );
  assert(
    !code.includes("`Tickets — ${"),
    "the old 'Tickets — …' template is gone",
  );
});
