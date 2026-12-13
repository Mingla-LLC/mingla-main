// MINGLA-INVARIANT: I-ARI-HINT-READ-NEVER-FORCES-WRITE | issue #4764 | When the model intent read falls back to hints, a plain read such as "List my events" never counts as an action ask, never forces a write continuation, and a failed continuation never answers a read with a create or edit question (C4-C8).

import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  answerShapeHostAskedAction,
  checkAnswerShape,
} from "../ariAnswerShape.ts";
import {
  continuationFailureText,
  CREATE_ESSENTIALS_COPY as C,
} from "../agentCreateEssentials.ts";
import { hostAsksForWrite } from "../ariClaimCheck.ts";

Deno.test("#4764 hint-sourced wantsAction on 'List my events' is not an action ask", () => {
  assertEquals(
    answerShapeHostAskedAction({
      source: "hints",
      wantsAction: true,
      message: "List my events",
    }),
    false,
  );
});

Deno.test("#4764 the host's own write words still count when the intent read fell back", () => {
  assertEquals(
    answerShapeHostAskedAction({
      source: "hints",
      wantsAction: true,
      message: "Create a party on Friday",
    }),
    true,
  );
  assertEquals(
    answerShapeHostAskedAction({
      source: "hints",
      wantsAction: false,
      message: "Create a party on Friday",
    }),
    true,
  );
});

Deno.test("#4764 a model-read wantsAction still counts as an action ask", () => {
  assertEquals(
    answerShapeHostAskedAction({
      source: "model",
      wantsAction: true,
      message: "List my events",
    }),
    true,
  );
  assertEquals(
    answerShapeHostAskedAction({
      source: "model",
      wantsAction: false,
      message: "List my events",
    }),
    false,
  );
});

Deno.test("#4764 a hint-routed read reply never trips ACTION_ENDED_ON_READ", () => {
  const issue = checkAnswerShape({
    text: "You have 3 upcoming events.",
    lastStepWasRead: true,
    hostAskedAction: answerShapeHostAskedAction({
      source: "hints",
      wantsAction: true,
      message: "List my events",
    }),
  });
  assertEquals(issue, null);
});

Deno.test("#4764 failed continuation on a read-only message falls back to the read answer, not C4-C8", () => {
  for (const brandHasEvents of [true, false, null]) {
    for (
      const tools of [
        ["create_event"],
        ["create_rsvp"],
        ["update_event"],
        ["create_event", "update_event"],
      ]
    ) {
      assertEquals(
        continuationFailureText(
          tools,
          brandHasEvents,
          hostAsksForWrite("List my events"),
        ),
        null,
      );
    }
  }
});

Deno.test("#4764 failed continuation on a real create ask still gets C4", () => {
  assertEquals(
    continuationFailureText(
      ["create_event", "create_rsvp"],
      null,
      hostAsksForWrite("make an RSVP for Saturday"),
    ),
    C.C4,
  );
});
