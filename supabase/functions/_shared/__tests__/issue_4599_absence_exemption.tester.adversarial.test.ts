// #4599 tester: the absence exemption keeps only a single "none found" claim
// that an empty read of the same noun backs; every other sentence still goes
// through the claim check.
import { assertEquals } from "jsr:@std/assert@1";
import { splitBackedAbsence } from "../ariAnswerShape.ts";

const emptyEvents = [{ tool: "list_events", result: { events: [] } }];

Deno.test("#4599 tester: a second claim joined to an absence sentence is still checked", () => {
  for (
    const text of [
      "You have no events and your payouts are paused.",
      "You have no events and 504 tickets sold.",
      "No events yet — your brand is verified.",
      "I found nothing wrong with your events.",
    ]
  ) {
    assertEquals(splitBackedAbsence(text, emptyEvents).backed, [], text);
  }
});

Deno.test("#4599 tester: an empty read of a different or unknown tool backs nothing", () => {
  assertEquals(
    splitBackedAbsence("There are no refunds owed to anyone.", [{
      tool: "list_payouts",
      result: { rows: [] },
    }]).backed,
    [],
  );
  assertEquals(
    splitBackedAbsence("You have no events yet.", [{
      tool: "list_discounts",
      result: { rows: [] },
    }]).backed,
    [],
  );
});

Deno.test("#4599 tester: the plain backed absence sentences stay exempt", () => {
  assertEquals(
    splitBackedAbsence(
      "I checked your events and found none. Want me to help?",
      emptyEvents,
    ).backed,
    ["I checked your events and found none."],
  );
  assertEquals(
    splitBackedAbsence(
      "I couldn't find any events for Lagos Live.",
      emptyEvents,
    ).backed,
    ["I couldn't find any events for Lagos Live."],
  );
});
