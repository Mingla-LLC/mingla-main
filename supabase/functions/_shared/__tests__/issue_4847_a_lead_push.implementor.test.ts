// #4847 P4 — the A-lead push reads as an A lead, not "X moved Y", and the
// connector's record_reply tool says a reply never moves a card.
//
// FAILS-ON-REVERT: deleting the a_lead branch from renderTeamMessage
// (teamNotifications.ts) reds the first test (the title is "A teammate moved
// Harmattan Club"); restoring the old record_reply words reds the last test.

import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import { renderTeamMessage } from "../teamNotifications.ts";
import { TEAM_AGENT_TOOLS } from "../teamAgentTools.ts";

Deno.test("#4847 an A-lead push names the lead and the 15-minute deadline", () => {
  const out = renderTeamMessage("business.team_mention", {
    source_kind: "crm_record",
    reason: "a_lead",
    record_name: "Harmattan Club",
  });
  assertEquals(
    out.push.title,
    "New A lead: Harmattan Club. Call within 15 minutes",
  );
  assert(!out.push.title.includes("moved"));
});

Deno.test("#4847 an A-lead push with no name still reads right", () => {
  const out = renderTeamMessage("business.team_mention", {
    source_kind: "crm_record",
    reason: "a_lead",
  });
  assertEquals(out.push.title, "New A lead. Call within 15 minutes");
});

Deno.test("#4847 a watched card's stage move still says who moved it", () => {
  const out = renderTeamMessage("business.team_mention", {
    source_kind: "crm_record",
    reason: "status",
    record_name: "Lantern Room",
    team_sender: "Ada",
  });
  assertEquals(out.push.title, "Ada moved Lantern Room");
});

Deno.test("#4847 record_reply says a reply never moves a card", () => {
  const tool = TEAM_AGENT_TOOLS.find((t) => t.name === "record_reply");
  assert(tool, "record_reply is a connector tool");
  assert(tool.description.includes("A reply never moves a card"));
  assert(!tool.description.includes("moves there"));
});
