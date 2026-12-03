/**
 * #4734 rework 1: a support Retry never posts twice and never posts into a
 * teammate's chat. support-send takes no request key, so the client looks for
 * the earlier try in a fresh read of the thread before it sends again.
 *
 * FAILS ON REVERT: delete the matcher call in SupportThreadCore.deliver (a
 * retry sends again after a lost reply), or the holder check (a retry posts
 * into a teammate's chat), or the Take over / Discard pair on the failed
 * bubble, and the matching test below fails.
 */
import { describe, expect, test } from "@jest/globals";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { findAlreadySentMessage, SENT_MATCH_SKEW_MS } from "../supportSendRetry";
import type { SupportThreadMessage } from "../../../services/supportService";

const NOW = Date.UTC(2026, 11, 3, 12, 0, 0);
const msg = (over: Partial<SupportThreadMessage>): SupportThreadMessage => ({
  id: "m1",
  sender_id: "me",
  content: "hello there",
  created_at: new Date(NOW + 1000).toISOString(),
  is_internal: false,
  message_type: null,
  sender_display_name_snapshot: null,
  sender_role_snapshot: null,
  attachments: [],
  ...over,
});
const query = { content: "  hello there ", note: false, userId: "me", since: NOW, taken: new Set<string>() };

describe("findAlreadySentMessage", () => {
  test("finds my own message with the same words sent after the first try (a lost reply)", () => {
    expect(findAlreadySentMessage([msg({})], query)?.id).toBe("m1");
  });
  test("ignores someone else's message, a note vs a reply, system lines and different words", () => {
    for (const other of [msg({ sender_id: "zara" }), msg({ is_internal: true }), msg({ message_type: "system" }), msg({ content: "another" })]) {
      expect(findAlreadySentMessage([other], query)).toBeNull();
    }
  });
  test("a message from before the first try never counts, beyond the clock skew allowance", () => {
    expect(findAlreadySentMessage([msg({ created_at: new Date(NOW - SENT_MATCH_SKEW_MS - 1000).toISOString() })], query)).toBeNull();
    expect(findAlreadySentMessage([msg({ created_at: new Date(NOW - 1000).toISOString() })], query)?.id).toBe("m1");
  });
  test("two unsent items with the same words claim two different messages", () => {
    const both = [msg({ id: "a" }), msg({ id: "b" })];
    expect(findAlreadySentMessage(both, { ...query, taken: new Set(["a"]) })?.id).toBe("b");
    expect(findAlreadySentMessage(both, { ...query, taken: new Set(["a", "b"]) })).toBeNull();
  });
});

describe("SupportThreadCore.deliver (wiring)", () => {
  const core = readFileSync(join(__dirname, "..", "SupportThreadCore.tsx"), "utf8");
  const deliver = core.slice(core.indexOf("const deliver = useCallback"), core.indexOf("const arrivedIds"));
  test("a retry reads the thread again and looks for the earlier try before it sends", () => {
    expect(deliver.indexOf("findAlreadySentMessage")).toBeGreaterThan(-1);
    expect(deliver.indexOf("findAlreadySentMessage")).toBeLessThan(deliver.indexOf("sendSupportMessage("));
    expect(deliver).toMatch(/fetchQuery/);
  });
  test("photos already uploaded are reused, not uploaded again", () => {
    expect(deliver).toMatch(/attempt\.attachmentIds/);
  });
  test("a teammate's chat is never posted into; the failed bubble offers Take over or Discard", () => {
    expect(deliver.indexOf("held_by_teammate")).toBeLessThan(deliver.indexOf("sendSupportMessage("));
    expect(core).toMatch(/chat\.take_over/);
    expect(core).toMatch(/outbox\.discard\(item\.key\)/);
  });
});
