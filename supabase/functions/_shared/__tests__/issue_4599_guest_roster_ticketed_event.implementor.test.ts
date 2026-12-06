// MINGLA-INVARIANT: I-ARI-GUEST-ROSTER-ANY-EVENT-TYPE | issue #4599 | list_guest_roster is authorized by the event's brand and the caller's event_manager rank, never by the event's type.

// Production (Harmattan Club, 3 Dec 2026): the owner's list_guest_roster on
// their own ticketed event failed BRAND_ACCESS_DENIED. The authorization
// registry pinned the read to event_type "rsvp", so every ticketed event was
// refused before the executor ran, although the Guests screen and
// biz_guest_roster_list serve ticketed events too.
import {
  assertEquals,
  assertRejects,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  AGENT_TOOL_AUTHORIZATION,
  authorizeAgentTool,
} from "../agentToolAuthorization.ts";
import { DOMAIN_TOOLS } from "../agentDomainTools.ts";
import { ToolError } from "../agentToolHelpers.ts";

const USER = "11111111-1111-4111-8111-111111111111";
const BRAND = "e79fdb72-c6d6-4a4e-b3b3-4c75580a2b0a";
const EVENT = "97150470-b078-49b9-b724-6d294b2c7aea";

function clientFor(eventType: string | null, callerRank: number) {
  // deno-lint-ignore no-explicit-any
  const client: any = {
    rpc: (name: string) =>
      Promise.resolve({
        data: name === "biz_role_rank" ? 40 : callerRank,
        error: null,
      }),
    from: (table: string) => {
      const self: Record<string, unknown> = {};
      for (const method of ["select", "eq", "is"]) self[method] = () => self;
      self.maybeSingle = () =>
        Promise.resolve({
          data: table === "events" && eventType
            ? { brand_id: BRAND, event_type: eventType }
            : null,
          error: null,
        });
      return self;
    },
  };
  return client;
}

function roster() {
  const definition = DOMAIN_TOOLS.find((item) =>
    item.name === "list_guest_roster"
  )!;
  const auth = AGENT_TOOL_AUTHORIZATION.list_guest_roster;
  return {
    name: definition.name,
    parameters: definition.parameters,
    requiredRole: auth.requiredRole,
    resource: auth.resource,
  };
}

Deno.test("#4599 the guest list read is allowed on a ticketed event, an experience and an RSVP", async () => {
  for (const eventType of ["event", "experience", "rsvp"]) {
    const context = await authorizeAgentTool(
      roster(),
      { event_id: EVENT },
      clientFor(eventType, 60),
      USER,
    );
    assertEquals(context.brandId, BRAND, eventType);
  }
});

Deno.test("#4599 the guest list read still needs the event's brand and an event manager", async () => {
  const cases: Array<[string | null, number, string]> = [
    // The event is not visible to the caller.
    [null, 60, "BRAND_ACCESS_DENIED"],
    // Not a member of the event's brand.
    ["event", 0, "BRAND_ACCESS_DENIED"],
    // A member below event manager.
    ["event", 30, "ROLE_DENIED"],
  ];
  for (const [eventType, rank, code] of cases) {
    const error = await assertRejects(
      () =>
        authorizeAgentTool(
          roster(),
          { event_id: EVENT },
          clientFor(eventType, rank),
          USER,
        ),
      ToolError,
    );
    assertEquals(error.code, code);
  }
  assertEquals(
    AGENT_TOOL_AUTHORIZATION.list_guest_roster.requiredRole,
    "event_manager",
  );
});
