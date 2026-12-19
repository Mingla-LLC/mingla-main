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
import { droppedLines } from "../../components/unfinished/unfinishedMessageCopy";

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
    invoke.mockResolvedValue({ data: { ...base, done: false, emailWaiting: "paced" }, error: null });
    const result = await sendUnfinishedMessage(INPUT);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(result.done).toBe(true);
    expect(result.emailWaiting).toBe("paced");
    expect(droppedLines(result)).toContain(
      "The rest of the emails go out gradually to protect inbox placement. Nobody gets it twice.",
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
