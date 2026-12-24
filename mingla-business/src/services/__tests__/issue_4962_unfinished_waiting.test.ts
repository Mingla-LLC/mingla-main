/**
 * #4962 (D3) — host "Message all" email that waits for pacing or a hold is resumed by Mingla's
 * server (the marketing-send minute cron). The client therefore stops on the first answer that
 * says the email waits, never re-posts 25 times and never ends in UNFINISHED_MESSAGE_INCOMPLETE,
 * and the result says the rest goes out on its own. The send-time list check and the event
 * deadline (D4) are counted by name.
 *
 * FAILS ON REVERT: drop the emailWaiting stop in sendUnfinishedMessage and W1/W2 see 25 calls and
 * an INCOMPLETE error; drop the new reasons from DROP_REASONS and W3 reads no lines.
 */
import { afterEach, describe, expect, jest, test } from "@jest/globals";

const invoke = jest.fn<(name: string, opts: { body: Record<string, unknown> }) => Promise<{ data: unknown; error: unknown }>>();
jest.mock("../supabase", () => ({
  supabase: {
    functions: { invoke: (name: string, opts: { body: Record<string, unknown> }) => invoke(name, opts) },
  },
}));

import { parseUnfinishedMessageResult, sendUnfinishedMessage } from "../unfinishedMessageService";
import { droppedLines, sentHeadline } from "../../components/unfinished/unfinishedMessageCopy";

const INPUT = {
  clientRequestId: "49620000-0000-4000-8000-0000000000a1",
  eventId: "49620000-0000-4000-8000-0000000000e1",
  personId: null,
  methods: { email: { subject: "Doors at 9", body: "Finish your booking" } },
};

const base = {
  groupId: INPUT.clientRequestId,
  replay: false,
  sent: 40,
  failed: 0,
  byMethod: { push: 0, email: 40, sms: 0 },
  dropped: 0,
  droppedReasons: {},
  previewSkipped: 0,
};

afterEach(() => {
  invoke.mockReset();
});

describe("#4962 Message all email that waits", () => {
  test("W1 paced: one call, no error, the result says the rest goes out gradually", async () => {
    invoke.mockResolvedValue({ data: { ...base, done: false, emailWaiting: "paced", emailWaitingCount: 12 }, error: null });
    const result = await sendUnfinishedMessage(INPUT);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(result.done).toBe(true);
    expect(result.emailWaiting).toBe("paced");
    expect(result.emailWaitingCount).toBe(12);
    expect(droppedLines(result)).toContain(
      "12 more emails go out gradually to protect inbox placement. Nobody gets it twice.",
    );
  });

  test("W2 held: one call, the result says the emails are saved until the pause is lifted", async () => {
    invoke.mockResolvedValue({ data: { ...base, sent: 0, done: false, emailWaiting: "held" }, error: null });
    const result = await sendUnfinishedMessage(INPUT);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(result.emailWaiting).toBe("held");
    expect(droppedLines(result)).toContain("The emails are saved and will send once the pause is lifted.");
  });

  test("W2b out of time with nothing waiting still continues (same request id)", async () => {
    invoke
      .mockResolvedValueOnce({ data: { ...base, done: false }, error: null })
      .mockResolvedValueOnce({ data: { ...base, done: true }, error: null });
    const result = await sendUnfinishedMessage(INPUT);
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(invoke.mock.calls[0][1].body.client_request_id).toBe(invoke.mock.calls[1][1].body.client_request_id);
    expect(result.emailWaiting).toBeUndefined();
  });

  test("W3 the list check and the event deadline are counted by name", () => {
    const parsed = parseUnfinishedMessageResult({
      ...base,
      done: true,
      dropped: 5,
      droppedReasons: { undeliverable: 2, opted_out: 1, event_started: 2 },
    });
    expect(parsed.droppedReasons).toEqual({ undeliverable: 2, opted_out: 1, event_started: 2 });
    const lines = droppedLines(parsed);
    expect(lines).toContain("3 skipped: can't receive email.");
    expect(lines).toContain("2 not sent: the event had started.");
  });

  test("W4 an unknown emailWaiting value is ignored", () => {
    expect(parseUnfinishedMessageResult({ ...base, done: false, emailWaiting: "soon" }).emailWaiting).toBeUndefined();
  });
});

// #4962 retest P2 — the email waits but the texts ran out of the run's time: the client keeps
// repeating the same request id until nothing but the waiting email is left, then stops.
// FAILS ON REVERT: with the old "stop on any emailWaiting" the first answer ends it (1 call).
describe("#4962 Message all: texts keep going while the email waits", () => {
  test("W5 held email + texts out of time: repeats while moreToSend, then stops on the waiting email", async () => {
    invoke
      .mockResolvedValueOnce({ data: { ...base, sent: 18, done: false, emailWaiting: "held", moreToSend: true }, error: null })
      .mockResolvedValueOnce({ data: { ...base, sent: 40, done: false, emailWaiting: "held", moreToSend: true }, error: null })
      .mockResolvedValueOnce({ data: { ...base, sent: 60, done: false, emailWaiting: "held" }, error: null });
    const result = await sendUnfinishedMessage(INPUT);
    expect(invoke).toHaveBeenCalledTimes(3);
    const ids = invoke.mock.calls.map((c) => c[1].body.client_request_id);
    expect(new Set(ids).size).toBe(1);
    expect(result.sent).toBe(60);
    expect(result.done).toBe(true);
    expect(result.emailWaiting).toBe("held");
    expect(result.moreToSend).toBeUndefined();
  });

  test("W6 the parser keeps moreToSend only when the server says true", () => {
    expect(parseUnfinishedMessageResult({ ...base, done: false, moreToSend: true }).moreToSend).toBe(true);
    expect(parseUnfinishedMessageResult({ ...base, done: false, moreToSend: "yes" }).moreToSend).toBeUndefined();
  });
});

// #4972 — the headline never says "Nobody was messaged" when emails were queued or saved; an event
// that had started says so at once instead of "go out gradually".
describe("#4972 Message all result headline", () => {
  const result = (over: Record<string, unknown>) =>
    parseUnfinishedMessageResult({ ...base, sent: 0, byMethod: { push: 0, email: 0, sms: 0 }, done: true, ...over });

  test("H1 queued by pacing: Emails queued for {n}", () => {
    const r = result({ done: false, emailWaiting: "paced", emailWaitingCount: 228 });
    expect(sentHeadline(r)).toBe("Emails queued for 228 people");
    expect(droppedLines(r)).toContain("The emails go out gradually to protect inbox placement. Nobody gets it twice.");
    expect(sentHeadline(result({ done: false, emailWaiting: "paced", emailWaitingCount: 1 }))).toBe("Emails queued for 1 person");
  });

  test("H2 saved while paused: Saved for {n}, sends when the pause lifts", () => {
    expect(sentHeadline(result({ done: false, emailWaiting: "held", emailWaitingCount: 5 })))
      .toBe("Saved for 5 people, sends when the pause lifts");
  });

  test("H3 only truly nothing sent, queued or saved reads Nobody was messaged", () => {
    expect(sentHeadline(result({}))).toBe("Nobody was messaged");
    expect(sentHeadline(result({ dropped: 3, droppedReasons: { event_started: 3 } }))).toBe("Nobody was messaged");
    expect(sentHeadline(result({ sent: 2 }))).toBe("Sent to 2 people");
  });

  test("H4 the event had started: said at once, never 'go out gradually'", () => {
    const r = result({ dropped: 228, droppedReasons: { event_started: 228 } });
    const lines = droppedLines(r);
    expect(lines).toContain("228 not sent: the event had started.");
    expect(lines.join(" ")).not.toMatch(/gradually/);
  });
});

describe("#4931 Nigerian texts that wait for 8 AM", () => {
  test("the host is told they go out on their own; nobody else's text is ever held", async () => {
    invoke.mockResolvedValueOnce({ data: { ...base, byMethod: { push: 0, email: 40, sms: 0 }, textWaitingCount: 2, done: true }, error: null });
    const result = await sendUnfinishedMessage(INPUT);
    expect(result.textWaitingCount).toBe(2);
    expect(sentHeadline(result)).toBe("Sent to 40 people");
    expect(droppedLines(result)).toEqual([
      "2 texts go out at 8 AM Nigerian time: networks there don't deliver our texts at night. Nothing more to do.",
    ]);
    expect(sentHeadline({ ...result, sent: 0 })).toBe("Texts queued for 2 people");
    expect(parseUnfinishedMessageResult(base).textWaitingCount).toBeUndefined();
  });
});
