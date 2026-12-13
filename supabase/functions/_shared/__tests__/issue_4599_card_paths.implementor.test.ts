// MINGLA-INVARIANT: I-ARI-LINK-OPENS-THE-APP-SCREEN | issue #4599 | Every Host screen path Ari's server sends for an offering (reply links and receipt Open buttons) is exactly the path the Host app's own routeForEventRow gives for that offering's type and status, so a link never lands on "Event not found"; a receipt with its own Open button never also offers an "Open event workspace" chip.
//
// Live failure (12-13, demo brand Harmattan Club): Open on a new draft's
// receipt went to /event/{id} and showed "Event not found"; drafts open at
// /event/{id}/edit in the app.
//
// FAILS-ON-REVERT: S1 fails if ariOfferingPath drifts from routeForEventRow
// (it imports the app's own rule); S2 fails if the chip comes back.

import {
  assertEquals,
  assertMatch,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import { ariLinkTargets, ariOfferingPath } from "../ariCardRule.ts";
import { routeForEventRow } from "../../../../mingla-business/src/utils/routeForEventRow.ts";

const ID = "00000000-0000-4000-8000-000000000042";

Deno.test("#4599 S1: offering paths match the app's routeForEventRow for every type and status", () => {
  for (const eventType of ["event", "trip", "rsvp", "experience"]) {
    for (
      const status of ["draft", "scheduled", "live", "ended", "cancelled"]
    ) {
      assertEquals(
        ariOfferingPath(ID, eventType, status),
        routeForEventRow({ id: ID, event_type: eventType, status } as never),
        `${eventType}/${status}`,
      );
    }
  }
  const byName = Object.fromEntries(
    ariLinkTargets([{
      tool: "list_events",
      result: {
        events: [
          {
            id: ID,
            title: "Comma check (draft)",
            event_type: "event",
            status: "draft",
          },
        ],
      },
    }]).map((t) => [t.name, t.path]),
  );
  assertEquals(byName["Comma check (draft)"], `/event/${ID}/edit`);
});

Deno.test("#4599 S2: a receipt with its own Open never also offers the Open event workspace chip", () => {
  const source = Deno.readTextFileSync(
    new URL("../../agent-confirm-action/index.ts", import.meta.url),
  );
  assertMatch(source, /proactiveChoices\(resource, rendition !== null\)/);
  assertMatch(
    source,
    /\.\.\.\(receiptOpens \? \[\] : \[\{\s*id: "open_event_workspace"/,
  );
});
