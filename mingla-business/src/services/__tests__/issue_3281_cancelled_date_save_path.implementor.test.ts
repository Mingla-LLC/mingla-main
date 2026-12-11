/**
 * issue #3281 — a cancelled date's display flag never reaches the server, and
 * the date itself is always saved.
 *
 * Host now marks a multi-date event's cancelled rows (`cancelled: true`) so
 * the cards and the When step can skip and label them. The flag is display
 * only: the When save deletes every event_dates row it does not receive, so a
 * cancelled date must still be sent, unchanged, and without the flag.
 *
 *   SAVE-1  the When leaf RPC payload keeps the cancelled date, minus the flag
 *   SAVE-2  the atomic live-edit payload does the same; other slices untouched
 *   DIFF-1  opening the editor and closing it is no change
 *   DIFF-2  the flag alone is never a change; a real change still is
 *   DUP-1   duplicate / unpublish send only the event id (no client copy)
 *
 * Fails on revert: drop multiDatesWithoutCancelledFlag from businessEvents.ts
 * (SAVE-*) or liveEventAdapter.ts (DIFF-2) → red.
 */
jest.mock("../supabase", () => ({
  supabase: { rpc: jest.fn() },
}));
jest.mock("../appsFlyerService", () => ({
  logAppsFlyerEvent: jest.fn(),
}));

import {
  duplicateBusinessEventAsDraft,
  patchPublishedEventAtomically,
  patchPublishedEventWhen,
  unpublishBusinessEventToDraft,
} from "../businessEvents";
import { supabase } from "../supabase";
import type { MultiDateEntry } from "../../store/draftEventStore";
import type { LiveEvent } from "../../store/liveEventStore";
import {
  editableDraftToPatch,
  liveEventToEditableDraft,
} from "../../utils/liveEventAdapter";

const rpcMock = supabase.rpc as unknown as jest.Mock;

const blank = { title: null, description: null, venueName: null, address: null, onlineUrl: null };
const CANCELLED: MultiDateEntry = {
  id: "d_sat",
  date: "2026-12-19",
  startTime: "12:00",
  endTime: "20:00",
  overrides: blank,
  cancelled: true,
};
const LIVE: MultiDateEntry = {
  id: "d_sun",
  date: "2026-12-20",
  startTime: "12:00",
  endTime: "20:00",
  overrides: blank,
};
const ON_WIRE = [
  { id: "d_sat", date: "2026-12-19", startTime: "12:00", endTime: "20:00", overrides: blank },
  { id: "d_sun", date: "2026-12-20", startTime: "12:00", endTime: "20:00", overrides: blank },
];

const whenPayload = {
  whenMode: "multi_date" as const,
  timezone: "Africa/Lagos",
  when: { date: "2026-12-19", doorsOpen: "12:00", endsAt: "20:00" },
  multiDates: [CANCELLED, LIVE],
  recurrenceRule: null,
};

const hasFlag = (value: unknown): boolean => JSON.stringify(value).includes('"cancelled"');

describe("#3281 the cancelled flag stays on the device", () => {
  beforeEach(() => {
    rpcMock.mockReset();
  });

  test("SAVE-1 the When RPC gets every date, the cancelled one unchanged, no flag", async () => {
    rpcMock.mockResolvedValueOnce({
      data: { event: {}, when_mode: "multi_date", sold_count: 0, updated_at: "x" },
      error: null,
    });
    await patchPublishedEventWhen({
      eventId: "evt_1",
      whenPayload,
      reason: "Moving the Sunday start",
      clientRevision: 3,
    });
    const args = rpcMock.mock.calls[0][1] as { p_when_payload: { multiDates: unknown } };
    expect(args.p_when_payload.multiDates).toEqual(ON_WIRE);
    expect(hasFlag(args)).toBe(false);
    // The caller's list keeps its flag (the store still shows it cancelled).
    expect(whenPayload.multiDates[0]!.cancelled).toBe(true);
  });

  test("SAVE-2 the atomic live-edit payload does the same; no when slice is untouched", async () => {
    rpcMock.mockResolvedValue({ data: { ok: true }, error: null });
    await patchPublishedEventAtomically(
      "evt_1",
      { core: { name: "Lagos Edition" }, when: { ...whenPayload, acknowledgeSoldImpact: true } },
      "Moving the Sunday start",
      4,
    );
    const args = rpcMock.mock.calls[0][1] as {
      p_patch: { core: unknown; when: { multiDates: unknown; acknowledgeSoldImpact: boolean } };
    };
    expect(rpcMock.mock.calls[0][0]).toBe("business_update_live_event_atomic");
    expect(args.p_patch.when.multiDates).toEqual(ON_WIRE);
    expect(args.p_patch.when.acknowledgeSoldImpact).toBe(true);
    expect(args.p_patch.core).toEqual({ name: "Lagos Edition" });
    expect(hasFlag(args)).toBe(false);

    const coreOnly = { core: { name: "Lagos Edition" } };
    await patchPublishedEventAtomically("evt_1", coreOnly, "Renaming the event", 5);
    expect((rpcMock.mock.calls[1][1] as { p_patch: unknown }).p_patch).toBe(coreOnly);
  });

  test("DUP-1 duplicate and unpublish send only the event id", async () => {
    const draftEnvelope = { event: { id: "evt_copy", status: "draft" } };
    rpcMock.mockResolvedValue({ data: draftEnvelope, error: null });
    await duplicateBusinessEventAsDraft("evt_1");
    await unpublishBusinessEventToDraft("evt_1");
    expect(rpcMock.mock.calls.map((c) => c[1])).toEqual([
      { p_event_id: "evt_1" },
      { p_event_id: "evt_1" },
    ]);
  });
});

describe("#3281 the live-edit diff ignores the display flag", () => {
  const live = (multiDates: MultiDateEntry[]): LiveEvent =>
    ({
      id: "evt_1",
      serverEventId: "evt_1",
      status: "scheduled",
      name: "Lagos Edition",
      description: "",
      format: "in_person",
      whenMode: "multi_date",
      date: "2026-12-19",
      doorsOpen: "12:00",
      endsAt: "20:00",
      timezone: "Africa/Lagos",
      recurrenceRule: null,
      multiDates,
      tickets: [],
    }) as unknown as LiveEvent;

  test("DIFF-1 opening Edit → When and closing it changes nothing", () => {
    const event = live([CANCELLED, LIVE]);
    expect(editableDraftToPatch(event, liveEventToEditableDraft(event)).multiDates).toBeUndefined();
  });

  test("DIFF-2 the flag alone is no change; a moved live date is", () => {
    const flagged = live([CANCELLED, LIVE]);
    const unflagged = live([{ ...LIVE, id: "d_sat", date: "2026-12-19" }, LIVE]);
    expect(
      editableDraftToPatch(flagged, liveEventToEditableDraft(unflagged)).multiDates,
    ).toBeUndefined();
    expect(
      editableDraftToPatch(unflagged, liveEventToEditableDraft(flagged)).multiDates,
    ).toBeUndefined();

    const moved = { ...liveEventToEditableDraft(flagged) };
    moved.multiDates = [CANCELLED, { ...LIVE, startTime: "13:00" }];
    const patch = editableDraftToPatch(flagged, moved);
    // The cancelled date rides along unchanged (with its flag for the local
    // store); the save builders above strip the flag.
    expect(patch.multiDates).toEqual([CANCELLED, { ...LIVE, startTime: "13:00" }]);
  });
});
