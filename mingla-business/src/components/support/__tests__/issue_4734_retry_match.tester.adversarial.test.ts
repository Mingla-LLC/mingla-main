/**
 * #4734 retest 1, P2-1 attack: the earlier-try matcher drops a REAL message.
 * Both pinned as test.failing: they pass the day the matcher stops matching
 * messages that were already in the thread before the first try started.
 */
import { describe, expect, test } from "@jest/globals";

import { findAlreadySentMessage } from "../supportSendRetry";
import type { SupportThreadMessage } from "../../../services/supportService";

const T0 = Date.UTC(2026, 11, 3, 12, 0, 0);
const msg = (over: Partial<SupportThreadMessage>): SupportThreadMessage => ({
  id: "m1", sender_id: "me", content: "ok", created_at: new Date(T0).toISOString(), is_internal: false,
  message_type: null, sender_display_name_snapshot: null, sender_role_snapshot: null, attachments: [], ...over,
});

describe("R1 identical words sent a minute apart, the second never arrived", () => {
  // First "ok" delivered normally (id m1, never put in the claimed set: only
  // matched retries are). Second "ok" starts at T0+60s, fails before reaching
  // the server. Its Retry re-reads the thread, sees m1 (inside the 5 min skew
  // window) and marks the second as delivered: the message is silently lost.
  test.failing("a message that existed before the first try started is not taken for the earlier try", () => {
    const second = { content: "ok", note: false, userId: "me", since: T0 + 60_000, taken: new Set<string>() };
    expect(findAlreadySentMessage([msg({ id: "m1" })], second)).toBeNull();
  });
});

describe("R2 photo-only messages (empty words)", () => {
  // Two photo-only sends in a row: any earlier empty-text message from me in
  // the window matches, so the second photo message is dropped (its photos
  // never post). Attachments are not compared.
  test.failing("an earlier photo-only message does not stand in for a new photo-only send", () => {
    const photoOnly = { content: "", note: false, userId: "me", since: T0 + 60_000, taken: new Set<string>() };
    expect(findAlreadySentMessage([msg({ id: "p1", content: "", attachments: [{} as never] })], photoOnly)).toBeNull();
  });
});
