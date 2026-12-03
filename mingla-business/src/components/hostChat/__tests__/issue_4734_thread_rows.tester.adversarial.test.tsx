/**
 * #4734 tester adversarial (no-device leg) — thread behaviour, claim rules,
 * internal notes and the kit's words.
 *
 * Different angle from issue_4734_kit_logic / failed_send tests: exact group
 * boundaries (120,000 ms vs 120,001 ms), midnight and DST, paging an inverted
 * list, the pill decision while scrolled up, concurrent Retry taps, a host
 * view that must never draw a note even on a staffer's own ticket, and every
 * chat.* key in every locale.
 */
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import React from "react";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/* eslint-disable @typescript-eslint/no-require-imports */
const TestRenderer = require("react-test-renderer") as {
  create: (node: React.ReactElement) => { update: (node: React.ReactElement) => void; unmount: () => void };
  act: (work: () => void | Promise<void>) => Promise<void>;
};
const rowsModel = require("../hostChatRows") as typeof import("../hostChatRows");
const { useHostChatOutbox } = require("../hostChatOutbox") as typeof import("../hostChatOutbox");
const { chatDayLabel, chatTimeLabel } = require("../chatTime") as typeof import("../chatTime");
const { visibleSupportMessages } = require("../../support/supportRequestModel") as typeof import("../../support/supportRequestModel");
const claim = require("../../support/staffInboxClaim") as typeof import("../../support/staffInboxClaim");
/* eslint-enable @typescript-eslint/no-require-imports */

const { buildHostChatRows, invertedThreadAction, GROUP_WINDOW_MS, THREAD_NEWEST_THRESHOLD } = rowsModel;
type Msg = { id: string; who: string; at: string; kind?: "message" | "system" | "note" };
const facts = (me: string) => (m: Msg) => ({ id: m.id, senderKey: m.who, createdAt: m.at, mine: m.who === me, kind: m.kind ?? "message" });
const local = (y: number, mo: number, d: number, h: number, mi: number, s = 0, ms = 0): string => new Date(y, mo, d, h, mi, s, ms).toISOString();
const ROOT = join(__dirname, "..", "..", "..", "..");

describe("T1 grouping at the exact 2-minute boundary", () => {
  test("120,000 ms apart is one group; 120,001 ms is two", () => {
    expect(GROUP_WINDOW_MS).toBe(120_000);
    const t0 = new Date(2026, 10, 3, 12, 0, 0, 0).getTime();
    const inside = buildHostChatRows<Msg>([{ id: "a", who: "x", at: new Date(t0).toISOString() }, { id: "b", who: "x", at: new Date(t0 + 120_000).toISOString() }], facts("me"), new Date(t0 + 200_000));
    const outside = buildHostChatRows<Msg>([{ id: "a", who: "x", at: new Date(t0).toISOString() }, { id: "b", who: "x", at: new Date(t0 + 120_001).toISOString() }], facts("me"), new Date(t0 + 200_000));
    const pos = (rows: ReturnType<typeof buildHostChatRows<Msg>>): string[] => rows.filter((r) => r.type === "message").map((r) => (r as { position: string }).position);
    // Newest first: b then a.
    expect(pos(inside)).toEqual(["last", "first"]);
    expect(pos(outside)).toEqual(["solo", "solo"]);
    // Named once per received group.
    expect(inside.filter((r) => r.type === "message" && (r as { showName: boolean }).showName)).toHaveLength(1);
    expect(outside.filter((r) => r.type === "message" && (r as { showName: boolean }).showName)).toHaveLength(2);
  });

  test("a note or a system line between two messages breaks the group; my message never joins theirs", () => {
    const at = (m: number): string => local(2026, 10, 3, 12, m);
    const rows = buildHostChatRows<Msg>([
      { id: "a", who: "x", at: at(0) },
      { id: "n", who: "x", at: at(0), kind: "note" },
      { id: "b", who: "x", at: at(1) },
      { id: "c", who: "me", at: at(1) },
    ], facts("me"), new Date(2026, 10, 3, 13, 0));
    const pos = Object.fromEntries(rows.filter((r) => r.type === "message").map((r) => [r.key, (r as { position: string }).position]));
    expect(pos).toEqual({ a: "solo", b: "solo", c: "solo" });
  });

  test("clock skew (a later message dated earlier) never groups backwards", () => {
    const rows = buildHostChatRows<Msg>([{ id: "a", who: "x", at: local(2026, 10, 3, 12, 1) }, { id: "b", who: "x", at: local(2026, 10, 3, 12, 0) }], facts("me"), new Date(2026, 10, 3, 13, 0));
    expect(rows.filter((r) => r.type === "message").map((r) => (r as { position: string }).position)).toEqual(["solo", "solo"]);
  });
});

describe("T2 day dividers across midnight, DST and years", () => {
  test("23:59:30 and 00:00:30 the next day are 60 s apart but two days, two dividers, two groups", () => {
    const rows = buildHostChatRows<Msg>([{ id: "a", who: "x", at: local(2026, 10, 2, 23, 59, 30) }, { id: "b", who: "x", at: local(2026, 10, 3, 0, 0, 30) }], facts("me"), new Date(2026, 10, 3, 9, 0));
    expect(rows.map((r) => (r.type === "day" ? `day:${r.label}` : r.key))).toEqual(["b", "day:Today", "a", "day:Yesterday"]);
  });

  test("dividers come out in order with unique keys for a month of daily messages (inverted list keys)", () => {
    const msgs: Msg[] = Array.from({ length: 40 }, (_, i) => ({ id: `m${i}`, who: i % 2 ? "x" : "me", at: local(2026, 9, 1 + i, 10, 0) }));
    const rows = buildHostChatRows<Msg>(msgs, facts("me"), new Date(2026, 10, 9, 12, 0));
    const keys = rows.map((r) => r.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(rows[0].key).toBe("m39");
    expect(rows[rows.length - 1].type).toBe("day");
  });

  // P3 finding (tester leg 1): a failed send stays where it was typed but
  // SupportThreadCore/TeamThreadScreen append outbox items AFTER the server
  // messages. If a reply arrives on a later day while an older send sits
  // failed, the day separator for the older day is emitted twice with the
  // same key (a React duplicate-key warning; the divider shows twice).
  test.failing("rows built from out-of-order days never repeat a day key", () => {
    // The screens pass [...serverMessages, ...outboxItems]: yesterday's failed
    // send sits after today's reply.
    const mixed = buildHostChatRows<Msg>([
      { id: "y-1", who: "x", at: local(2026, 10, 2, 21, 0) },
      { id: "t-1", who: "x", at: local(2026, 10, 3, 9, 0) },
      { id: "outbox:k", who: "me", at: local(2026, 10, 2, 22, 0) },
    ], facts("me"), new Date(2026, 10, 3, 12, 0));
    const keys = mixed.map((r) => r.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  test("labels never fall back to toLocaleString shapes, for any language Intl may not have", () => {
    const now = new Date(2026, 10, 9, 12, 0);
    for (const lang of ["en", "yo", "bin", "ha", "xx-NOPE"]) {
      for (const at of [local(2026, 10, 9, 8, 5), local(2026, 10, 8, 8, 5), local(2026, 10, 5, 8, 5), local(2026, 9, 1, 8, 5), local(2024, 1, 29, 8, 5)]) {
        const label = chatTimeLabel(at, now, lang);
        const day = chatDayLabel(at, now, lang);
        for (const s of [label, day]) {
          expect(s).not.toMatch(/GMT|UTC|AM|PM|\d{1,2}\/\d{1,2}\/\d{2,4}|,\s\d{1,2}:\d{2}:\d{2}/);
          expect(s.length).toBeGreaterThan(0);
        }
      }
    }
    expect(chatTimeLabel("not a date", now)).toBe("");
    expect(chatTimeLabel(null, now)).toBe("");
  });
});

describe("T3 inverted list: paging and an incoming message while scrolled up", () => {
  test("prepending an older page keeps the newest row at index 0 and adds rows only at the far end", () => {
    const page2: Msg[] = Array.from({ length: 20 }, (_, i) => ({ id: `n${i}`, who: "x", at: local(2026, 10, 3, 10, i * 3) }));
    const page1: Msg[] = Array.from({ length: 20 }, (_, i) => ({ id: `o${i}`, who: "x", at: local(2026, 10, 2, 10, i * 3) }));
    const now = new Date(2026, 10, 3, 12, 0);
    const before = buildHostChatRows<Msg>(page2, facts("me"), now);
    const after = buildHostChatRows<Msg>([...page1, ...page2], facts("me"), now);
    expect(after.slice(0, before.length).map((r) => r.key)).toEqual(before.map((r) => r.key));
  });

  test("scrolled up: a teammate's message shows the pill, mine follows, a re-render with the same newest does nothing", () => {
    const far = THREAD_NEWEST_THRESHOLD + 1;
    expect(invertedThreadAction({ previousNewestId: "a", newestId: "b", offsetY: far, newestIsMine: false })).toBe("pill");
    expect(invertedThreadAction({ previousNewestId: "a", newestId: "b", offsetY: far, newestIsMine: true })).toBe("follow");
    expect(invertedThreadAction({ previousNewestId: "a", newestId: "b", offsetY: THREAD_NEWEST_THRESHOLD, newestIsMine: false })).toBe("follow");
    expect(invertedThreadAction({ previousNewestId: "b", newestId: "b", offsetY: far, newestIsMine: false })).toBe("none");
    // First paint never scrolls or pills.
    expect(invertedThreadAction({ previousNewestId: null, newestId: "b", offsetY: far, newestIsMine: false })).toBe("none");
  });
});

describe("T4 failed send retry never duplicates", () => {
  type O = ReturnType<typeof useHostChatOutbox<string>>;
  function Harness({ deliver, onState }: { deliver: (p: string, k: string) => Promise<string | null>; onState: (o: O) => void }): null {
    onState(useHostChatOutbox<string>(deliver, new Set()));
    return null;
  }

  // P3 finding (tester leg 1): retry() reads itemsRef, which only updates on
  // render, so Retry calls in the same tick each see "failed" and each
  // deliver (here 3 extra sends, not 1). One tap per event re-renders in
  // between on a phone, so this needs a same-tick double fire to bite.
  test.failing("three Retry calls in one tick on one failed item make exactly one more delivery", async () => {
    let first = true;
    let release!: (id: string) => void;
    const deliver = jest.fn((_p: string, _k: string) => {
      if (first) {
        first = false;
        return Promise.reject(new Error("offline"));
      }
      return new Promise<string | null>((r) => { release = r; });
    });
    let state!: O;
    let tree!: ReturnType<typeof TestRenderer.create>;
    await TestRenderer.act(async () => { tree = TestRenderer.create(<Harness deliver={deliver} onState={(o) => { state = o; }} />); });
    await TestRenderer.act(async () => state.submit("hi", "k1"));
    await TestRenderer.act(async () => {
      state.retry("k1");
      state.retry("k1");
      state.retry("k1");
    });
    expect(deliver).toHaveBeenCalledTimes(2);
    await TestRenderer.act(async () => release("m1"));
    expect(state.items.map((i) => i.status)).toEqual(["delivered"]);
    await TestRenderer.act(async () => tree.unmount());
  });

  test("Retry on an unknown key is a no-op", async () => {
    const deliver = jest.fn(() => Promise.resolve("m"));
    let state!: O;
    let tree!: ReturnType<typeof TestRenderer.create>;
    await TestRenderer.act(async () => { tree = TestRenderer.create(<Harness deliver={deliver} onState={(o) => { state = o; }} />); });
    await TestRenderer.act(async () => state.retry("nope"));
    expect(deliver).not.toHaveBeenCalled();
    await TestRenderer.act(async () => tree.unmount());
  });

  // P2 finding (tester leg 1): the support thread's deliver() drops the
  // outbox key, and sendSupportMessage has no idempotency field, so a send
  // that reached the server but lost its reply (timeout) posts twice on
  // Retry (and re-uploads its photos). Team chat passes requestKey.
  test.failing("the support thread forwards the outbox key to the server on every send", () => {
    const core = readFileSync(join(ROOT, "src/components/support/SupportThreadCore.tsx"), "utf8");
    const deliverBody = core.slice(core.indexOf("const deliver = useCallback"), core.indexOf("const arrivedIds"));
    expect(deliverBody).toMatch(/async \(payload: SupportOutboxPayload, key: string\)/);
    expect(deliverBody).toMatch(/requestKey|clientKey|idempotencyKey/);
  });

  // P2 finding (tester leg 1): D13 read-only is enforced only by hiding the
  // composer. A send that failed BEFORE a teammate took the chat keeps its
  // Retry in the thread after the take-over; Retry calls deliver() with no
  // holder check, so it posts into a teammate's chat. The server does not
  // check the holder either (any staffer may post as staff).
  test.failing("a support Retry re-checks that the chat is not a teammate's before sending", () => {
    const core = readFileSync(join(ROOT, "src/components/support/SupportThreadCore.tsx"), "utf8");
    const deliverBody = core.slice(core.indexOf("const deliver = useCallback"), core.indexOf("const arrivedIds"));
    expect(deliverBody).toMatch(/staffThreadReadOnly|readOnlyForStaff|holderId/);
  });
});

describe("T5 claim rules and internal notes", () => {
  test("host view never draws a note, even the staffer's own note on their own ticket, nor a staff-only system line", () => {
    const messages = [
      { id: "1", content: "Hi", is_internal: false, message_type: "text", sender_id: "me" },
      { id: "2", content: "note by me", is_internal: true, message_type: "text", sender_id: "me" },
      { id: "3", content: "Reopened automatically", is_internal: false, message_type: "system", sender_id: null },
      { id: "4", content: "Kunle took this over", is_internal: true, message_type: "system", sender_id: null },
    ];
    const host = visibleSupportMessages(messages, false).map((m) => m.id);
    expect(host).not.toContain("2");
    expect(host).not.toContain("4");
    expect(host).toContain("1");
    expect(visibleSupportMessages(messages, true).map((m) => m.id)).toEqual(["1", "2", "3", "4"]);
  });

  test("a chat is read only for me exactly when someone ELSE holds it; empty or whitespace-free ids do not count", () => {
    expect(claim.staffThreadReadOnly("", "me")).toBe(false);
    expect(claim.staffThreadReadOnly(undefined, "me")).toBe(false);
    expect(claim.staffThreadReadOnly("me", "me")).toBe(false);
    // Before my own id is known, any holder makes it read only (never the other way round).
    expect(claim.staffThreadReadOnly("zara", null)).toBe(true);
    expect(claim.staffClaimBar("zara", null, "open")).toBe("teammate");
  });

  test("replying to an unassigned thread never claims it (no claim call on the send path)", () => {
    const core = readFileSync(join(ROOT, "src/components/support/SupportThreadCore.tsx"), "utf8");
    const send = core.slice(core.indexOf("const deliver = useCallback"), core.indexOf("const arrivedIds"));
    const handleSend = core.slice(core.indexOf("const handleSend = useCallback"), core.indexOf("const banner ="));
    for (const body of [send, handleSend]) expect(body).not.toMatch(/claimSupportTicket/);
    // The only claim calls are the Claim and Take over buttons.
    expect(core.match(/claimSupportTicket\(/g)).toHaveLength(2);
  });

  test("counts ignore resolved and closed chats and a null user owns nothing", () => {
    const q = [
      { assigned_staff_id: null, status: "new" },
      { assigned_staff_id: null, status: "closed" },
      { assigned_staff_id: "me", status: "resolved" },
      { assigned_staff_id: "me", status: "pending" },
    ];
    expect(claim.supportQueueCounts(q, "me")).toEqual({ mine: 1, unassigned: 1, all: 2 });
    expect(claim.supportQueueCounts(q, null)).toEqual({ mine: 0, unassigned: 1, all: 2 });
  });
});

describe("T6 every chat.* key the kit uses exists in every locale", () => {
  test("hostChat.json keys are in all locale brandGroupMedia.json files, non-empty", () => {
    const en = JSON.parse(readFileSync(join(ROOT, "src/i18n/locales/en/hostChat.json"), "utf8")) as { chat: Record<string, string> };
    const keys = Object.keys(en.chat);
    const dirs = readdirSync(join(ROOT, "src/i18n/locales")).filter((d) => d !== "en");
    expect(dirs.length).toBeGreaterThanOrEqual(28);
    const missing: string[] = [];
    for (const d of dirs) {
      const file = join(ROOT, "src/i18n/locales", d, "brandGroupMedia.json");
      if (!existsSync(file)) { missing.push(`${d}: no file`); continue; }
      const chat = (JSON.parse(readFileSync(file, "utf8")) as { chat?: Record<string, string> }).chat ?? {};
      for (const k of keys) if (typeof chat[k] !== "string" || chat[k].trim() === "") missing.push(`${d}.chat.${k}`);
    }
    expect(missing).toEqual([]);
  });

  test("every t(\"chat.X\") in the kit and the chat screens is a key the kit ships", () => {
    const en = JSON.parse(readFileSync(join(ROOT, "src/i18n/locales/en/hostChat.json"), "utf8")) as { chat: Record<string, string> };
    const media = JSON.parse(readFileSync(join(ROOT, "src/i18n/locales/en/brandGroupMedia.json"), "utf8")) as { chat: Record<string, string> };
    const files = [
      "src/components/hostChat/HostChatBubble.tsx", "src/components/hostChat/HostChatComposer.tsx", "src/components/hostChat/HostChatThread.tsx",
      "src/components/hostChat/HostChatText.tsx", "src/components/support/SupportThreadCore.tsx", "src/components/minglaTeam/TeamThreadScreen.tsx",
      "src/components/messages/BrandEnquiryThreadScreen.tsx", "app/messages/[conversationId].tsx", "src/components/groupChat/GroupChatPanel.tsx", "src/components/ari/ChatBubble.tsx",
    ];
    const used = new Set<string>();
    for (const f of files) for (const m of readFileSync(join(ROOT, f), "utf8").matchAll(/\bt\(\s*"chat\.([a-z_0-9]+)"/g)) used.add(m[1]);
    const unknown = [...used].filter((k) => !(k in en.chat) && !(k in media.chat));
    expect(unknown).toEqual([]);
  });

  // P3 finding (tester leg 1, the conductor's suspect): HostChatThread's
  // "New message" pill defaults to English, and only the support thread
  // passes a label. Team, brand and enquiry threads show English in all 28
  // other languages.
  test.failing("every HostChatThread caller passes a translated newMessageLabel", () => {
    const callers = ["src/components/minglaTeam/TeamThreadScreen.tsx", "src/components/messages/BrandEnquiryThreadScreen.tsx", "app/messages/[conversationId].tsx", "src/components/support/SupportThreadCore.tsx"];
    const without = callers.filter((f) => {
      const text = readFileSync(join(ROOT, f), "utf8");
      const at = text.indexOf("HostChatThread");
      const block = text.slice(text.indexOf("<", text.indexOf("<HostChatThread") >= 0 ? text.indexOf("<HostChatThread") : at), text.indexOf("/>", text.indexOf("<HostChatThread")));
      return !/newMessageLabel=/.test(block);
    });
    expect(without).toEqual([]);
  });
});
