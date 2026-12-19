/**
 * #4828 — a going guest who is not in the Book yet is "being added", not
 * "waiting on a duplicate check". Only a REAL open duplicate review keeps the
 * duplicate-check words (with a "Review in Book" link). While anyone is being
 * added the Blasts screen checks again every 30 s, then stops.
 *
 * The roster service, the row's words, the footer and caption, the picker note
 * and the hook's polling are exercised for real; only Supabase and auth are
 * mocked.
 *
 * Fails on revert: map "adding" back to a plain or pending row, drop the
 * being-added line or footer, or drop the hook's refetchInterval, and a case
 * below goes red.
 */

import React from "react";
import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";
// React Query runs no interval timers where `window` is undefined (it treats
// that as a server). The Host app always has one; give this node run one too,
// before React Query loads, so the hook's refetchInterval really runs.
(globalThis as { window?: unknown }).window ??= globalThis;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { QueryClient, QueryClientProvider } = require("@tanstack/react-query") as typeof import("@tanstack/react-query");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Rpc = (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
const rpc = jest.fn<Rpc>();
const maybeSingle = jest.fn<() => Promise<{ data: unknown; error: unknown }>>();
jest.mock("../../../services/supabase", () => ({
  supabase: {
    rpc: (...a: Parameters<Rpc>) => rpc(...a),
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: () => maybeSingle() }) }) }),
  },
}));
jest.mock("../../../context/AuthContext", () => ({
  useAuth: () => ({ isAuthReady: true, user: { id: "48280000-0000-4000-8000-000000000007" } }),
}));

import { getEventRoster } from "../../../services/marketing/eventRosterService";
import { buyerRowConsentLine } from "../../../components/marketing/BuyerRow";
import {
  addingNote,
  eventHeaderCounts,
  pendingReviewNote,
} from "../eventAudienceCopy";
import {
  BEING_ADDED_SEND_CAPTION,
  BOOK_REVIEW_ROUTE,
  REVIEW_IN_BOOK_LABEL,
  beingAddedFooter,
  eventBlastsCaption,
  realReviewFooter,
} from "../eventBlastsNotes";
import {
  BEING_ADDED_REFETCH_MS,
  eventAudienceRefetchInterval,
  loadEventAudienceCount,
  useEventAudienceCount,
  type EventAudienceCount,
} from "../../../hooks/marketing/useEventAudienceCount";

type HostNode = { type: unknown; props: Record<string, unknown>; children: (HostNode | string)[] };
type Tree = { root: { findAll: (predicate: (node: HostNode) => boolean) => HostNode[] }; unmount: () => void };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  create: (element: React.ReactElement) => Tree;
  act: (callback: () => Promise<void> | void) => Promise<void> | void;
};

const ACTOR = "48280000-0000-4000-8000-000000000007";
const BRAND = "48280000-0000-4000-8000-0000000000b1";
const EVENT = "48280000-0000-4000-8000-0000000000e1";

const discoveryRow = (adding: number, review: number): Record<string, unknown> => ({
  eventId: EVENT, title: "Members' Table", eventType: "rsvp", startsAt: null,
  buyerCount: 0, guestCount: 2, peopleCount: 2, pendingReviewCount: review, addingCount: adding,
});

const rosterRows = [
  { key: "p1", name: "Mingla Test One", role: "guest", email: "set@usemingla.com", emailOk: false, emailRefused: true, smsOk: false },
  { key: "p2", name: "Reachable Guest", role: "guest", email: "ok@example.test", emailOk: true, emailRefused: false, smsOk: true },
  { key: "rsvp:1", name: "rambleawaypod", role: "adding", email: "ram@gmail.com", emailOk: false, emailRefused: false, smsOk: false },
  { key: "rsvp:2", name: "Ada O.", role: "pending", email: "ad@gmail.com", emailOk: false, emailRefused: false, smsOk: false },
  { key: "rsvp:3", name: "No Contact", role: "outside", email: null, emailOk: false, emailRefused: false, smsOk: false },
];

function serve(adding: () => number, review = 0): void {
  maybeSingle.mockResolvedValue({ data: { id: EVENT, brand_id: BRAND, event_type: "rsvp" }, error: null });
  rpc.mockImplementation(async (name) => {
    if (name === "biz_marketing_event_audiences_v1") return { data: [discoveryRow(adding(), review)], error: null };
    if (name === "biz_marketing_event_roster_v1") return { data: { eventTitle: "Members' Table", rows: rosterRows }, error: null };
    return { data: 0, error: null };
  });
}

beforeEach(() => {
  rpc.mockReset();
  maybeSingle.mockReset();
});

describe("#4828 the roster tells being added from a real review", () => {
  test("each row says what is really happening", async () => {
    serve(() => 1, 1);
    const rows = await getEventRoster({ actor_id: ACTOR, brand_id: BRAND, event_id: EVENT });
    const line = (name: string): string =>
      buyerRowConsentLine(rows.find((r) => r.display_name === name) as (typeof rows)[number]).text;
    expect(line("rambleawaypod")).toBe("Adding to your Book · ready in a few minutes");
    expect(line("Ada O.")).toBe("waiting on a duplicate check");
    expect(line("Reachable Guest")).toBe("marketing OK · SMS OK");
    expect(line("Mingla Test One")).toBe("unsubscribed");
    // Not in the Book and nothing pending: never a review, never marketing OK.
    expect(line("No Contact")).toBe("transactional only");
    const adding = rows.find((r) => r.display_name === "rambleawaypod");
    expect(adding?.consent).toMatchObject({ being_added: true, pending_review: false, email_marketing_ok: false });
    expect(adding?.audience_role).toBe("adding");
  });

  test("the discovery count carries addingCount apart from the real review count", async () => {
    serve(() => 2, 1);
    const count = await loadEventAudienceCount(ACTOR, EVENT);
    expect(count).toMatchObject({ addingCount: 2, pendingReviewCount: 1, peopleCount: 2 });
  });
});

describe("#4828 the words", () => {
  test("footer, plurals, review link and caption", () => {
    expect(beingAddedFooter({ addingCount: 1 })).toBe(
      "1 new guest is still being added. This list updates by itself when they're ready.",
    );
    expect(beingAddedFooter({ addingCount: 3 })).toBe(
      "3 new guests are still being added. This list updates by itself when they're ready.",
    );
    expect(beingAddedFooter({ addingCount: 0 })).toBeNull();
    expect(realReviewFooter({ pendingReviewCount: 1 })).toBe(
      "1 guest waiting on a duplicate check in your Book won't get this until you review them.",
    );
    expect(realReviewFooter({ pendingReviewCount: 0 })).toBeNull();
    expect(REVIEW_IN_BOOK_LABEL).toBe("Review in Book");
    expect(BOOK_REVIEW_ROUTE).toBe("/(tabs)/marketing/people?review=conflicts");
    const base = { shape: "guests" as const, peopleCount: 2, reachableEmail: 0, pendingReviewCount: 0 };
    expect(eventBlastsCaption({ ...base, addingCount: 1 })).toBe(BEING_ADDED_SEND_CAPTION);
    expect(BEING_ADDED_SEND_CAPTION).toBe("Wait a few minutes, or send now to the rest.");
    // Nobody being added: the #4596 caption is unchanged.
    expect(eventBlastsCaption({ ...base, addingCount: 0 })).toBe(
      "No one here can get email yet. Guests who opted out or have no email are left out.",
    );
    expect(eventBlastsCaption({ ...base, reachableEmail: 2, addingCount: 0 })).toBeNull();
    expect(eventHeaderCounts("guests", 3, 0, 1)).toBe("3 guests · 0 by email so far");
    expect(eventHeaderCounts("guests", 3, 1, 0)).toBe("3 guests · 1 by email");
  });

  test("the audience picker and composer read the same notes", () => {
    expect(addingNote(1)).toBe("1 new guest is still being added.");
    expect(addingNote(2)).toBe("2 new guests are still being added.");
    expect(addingNote(0)).toBeNull();
    expect(pendingReviewNote(0)).toBeNull();
  });
});

describe("#4828 the screen checks again while anyone is being added, then stops", () => {
  test("the interval rule", () => {
    const at = (addingCount: number): EventAudienceCount =>
      ({ addingCount } as unknown as EventAudienceCount);
    expect(eventAudienceRefetchInterval(at(1))).toBe(BEING_ADDED_REFETCH_MS);
    expect(BEING_ADDED_REFETCH_MS).toBe(30_000);
    expect(eventAudienceRefetchInterval(at(0))).toBe(false);
    expect(eventAudienceRefetchInterval(undefined)).toBe(false);
  });

  describe("the real hook", () => {
    beforeEach(() => { jest.useFakeTimers(); });
    afterEach(() => { jest.useRealTimers(); });

    test("refetches every 30 s while a guest is being added and stops once they are ready", async () => {
      let adding = 1;
      serve(() => adding);
      const discoveryCalls = (): number =>
        rpc.mock.calls.filter((c) => c[0] === "biz_marketing_event_audiences_v1").length;
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const seen: Array<number | undefined> = [];
      function Probe(): null {
        seen.push(useEventAudienceCount(EVENT).data?.addingCount);
        return null;
      }
      let tree!: Tree;
      await TestRenderer.act(async () => {
        tree = TestRenderer.create(
          <QueryClientProvider client={client}><Probe /></QueryClientProvider>,
        );
      });
      const tick = async (ms: number): Promise<void> => {
        await TestRenderer.act(async () => { await jest.advanceTimersByTimeAsync(ms); });
      };
      await tick(0);
      expect(discoveryCalls()).toBe(1);
      expect(seen[seen.length - 1]).toBe(1);

      await tick(30_000);
      expect(discoveryCalls()).toBe(2);

      adding = 0; // the Book job has added the guest
      await tick(30_000);
      expect(discoveryCalls()).toBe(3);
      expect(
        (client.getQueryData(["marketing", "event-audience", EVENT]) as EventAudienceCount | undefined)?.addingCount,
      ).toBe(0);

      await tick(120_000);
      expect(discoveryCalls()).toBe(3); // stopped
      await TestRenderer.act(async () => { tree.unmount(); });
      client.clear();
    });
  });
});
