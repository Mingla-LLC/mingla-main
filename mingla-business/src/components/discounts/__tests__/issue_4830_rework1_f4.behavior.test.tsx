/**
 * Issue #4830 TEST rework 1, F4 (Host side):
 *   1. Guests footer copy from the server's numbers (design 1796819164-7a30):
 *      "3 guests. 2 of 500 places used; 1 free guest outside capacity." and
 *      "3 guests. 3 of 500 places used."; nothing on an event with no free
 *      tickets (flag off reads as today).
 *   2. fetchEventGuestCapacity reads issue_4830_event_guest_capacity.
 *   3. The editor's Ended record adds "12 of 50 free tickets given" for that
 *      exact offer, from issue_4830_event_offer_usage; another offer's count is
 *      never shown.
 *   4. Both Guests lists render the footer.
 * FAILS ON REVERT: remove guestsCapacityFooter / the Ended given line / the
 * footer in either Guests screen -> the matching test fails.
 */
import React from "react";
import * as fs from "fs";
import * as path from "path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, jest, test } from "@jest/globals";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let mockFlag = true;
let mockEnded: unknown[] = [];
const mockRpc = jest.fn<(name: string, args: unknown) => Promise<{ data: unknown; error: null }>>();
jest.mock("../../../services/supabase", () => ({
  supabase: { rpc: (name: string, args: unknown) => mockRpc(name, args) },
}));
jest.mock("../../../services/discountService", () => ({
  DiscountWriteError: class extends Error {},
  fetchBrandDiscounts: async (_brand: string, state: string) => (state === "ended" ? mockEnded : []),
  writeBrandDiscount: async () => null,
}));
jest.mock("../../../services/featureFlagService", () => ({
  getFeatureFlag: async () => mockFlag,
}));
jest.mock("../../../hooks/useFeatureFlag", () => ({
  featureFlagKeys: { detail: (key: string) => ["feature-flags", key] },
}));
jest.mock("../../ui/HostCalendarFields", () => ({
  HostDateTimeField: (props: Record<string, unknown>) => React.createElement("MockDateField", props),
}));
jest.mock("../../ui/Button", () => ({
  Button: (props: Record<string, unknown>) => React.createElement("MockButton", props),
}));
jest.mock("../../ui/Icon", () => ({ Icon: (): null => null }));

// eslint-disable-next-line import/first
import { TicketOfferSection } from "../TicketOfferControls";
// eslint-disable-next-line import/first
import {
  fetchEventGuestCapacity,
  guestsCapacityFooter,
} from "../../../services/eventFreeTicketsService";

interface TestNode {
  type: unknown;
  props: Record<string, unknown> & { children?: unknown };
}
interface Renderer {
  root: { findAll: (predicate: (node: TestNode) => boolean) => TestNode[] };
  unmount: () => void;
}
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  create: (element: React.ReactElement) => Renderer;
  act: (callback: () => Promise<void> | void) => Promise<void>;
};
const { act, create } = TestRenderer;

const flush = async (): Promise<void> => {
  for (let i = 0; i < 12; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};
const text = (r: Renderer): string =>
  r.root
    .findAll((n) => typeof n.props.children === "string" || typeof n.props.children === "number")
    .map((n) => String(n.props.children))
    .join(" | ");
const byId = (r: Renderer, id: string): TestNode | undefined =>
  r.root.findAll((n) => n.props.testID === id)[0];

const endedOffer = (id: string) => ({
  id,
  kind: "buy_x_get_y",
  name: "Buy 2, get 1 free",
  endsAt: "2026-12-10T23:45:00.000Z",
  targets: [{ targetKind: "ticket_type", targetId: "tt-1" }],
});

const mount = async (eventId: string | null): Promise<Renderer> => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let r: Renderer | null = null;
  await act(async () => {
    r = create(
      <QueryClientProvider client={client}>
        <TicketOfferSection brandId="b1" ticketTypeId="tt-1" ticketName="Standard" currency="GBP" eventId={eventId} />
      </QueryClientProvider>,
    );
  });
  await flush();
  return r as unknown as Renderer;
};

beforeEach(() => {
  mockFlag = true;
  mockEnded = [];
  mockRpc.mockReset();
});

describe("#4830 F4 Guests footer", () => {
  test("uncounted, counted, unlimited and no-free copy", () => {
    const base = { guests: 3, placesUsed: 2, placesTotal: 500, freeOutsideCapacity: 1, freeTotal: 1 };
    expect(guestsCapacityFooter(base)).toBe("3 guests. 2 of 500 places used; 1 free guest outside capacity.");
    expect(guestsCapacityFooter({ ...base, placesUsed: 3, freeOutsideCapacity: 0 })).toBe(
      "3 guests. 3 of 500 places used.",
    );
    expect(guestsCapacityFooter({ ...base, placesTotal: null, guests: 5, placesUsed: 3, freeOutsideCapacity: 2, freeTotal: 2 })).toBe(
      "5 guests. 3 places used; 2 free guests outside capacity.",
    );
    expect(guestsCapacityFooter({ ...base, freeTotal: 0, freeOutsideCapacity: 0 })).toBeNull();
    expect(guestsCapacityFooter(undefined)).toBeNull();
  });

  test("reads the server's numbers", async () => {
    mockRpc.mockResolvedValue({
      data: { guests: 4, places_used: 3, places_total: null, free_outside_capacity: 1, free_total: 1 },
      error: null,
    });
    await expect(fetchEventGuestCapacity("e1")).resolves.toEqual({
      guests: 4, placesUsed: 3, placesTotal: null, freeOutsideCapacity: 1, freeTotal: 1,
    });
    expect(mockRpc).toHaveBeenCalledWith("issue_4830_event_guest_capacity", { p_event_id: "e1" });
  });

  test("both Guests lists render the footer", () => {
    const root = path.resolve(__dirname, "../../../..");
    for (const [file, id] of [
      ["app/event/[id]/guests/index.tsx", "guests-capacity-footer"],
      ["src/components/guests/GuestRosterExperience.tsx", "guest-roster-capacity-footer"],
    ] as const) {
      const src = fs.readFileSync(path.join(root, file), "utf8");
      expect(src).toMatch(/guestsCapacityFooter\(/);
      expect(src).toMatch(/useEventGuestCapacity\(/);
      expect(src).toContain(`testID="${id}"`);
    }
  });
});

describe("#4830 F4 editor Ended record", () => {
  test("adds the free tickets given for that offer", async () => {
    mockEnded = [endedOffer("d-ended")];
    mockRpc.mockResolvedValue({
      data: [{ ticket_type_id: "tt-1", discount_id: "d-ended", offer_name: "Buy 2, get 1 free", free_given: 12, free_total_cap: 50 }],
      error: null,
    });
    const r = await mount("e1");
    expect(byId(r, "ticket-offer-controls-ended")).toBeDefined();
    expect(byId(r, "ticket-offer-controls-ended-given")?.props.children).toBe("12 of 50 free tickets given");
    expect(mockRpc).toHaveBeenCalledWith("issue_4830_event_offer_usage", { p_event_id: "e1" });
    r.unmount();
  });

  test("never shows another offer's count", async () => {
    mockEnded = [endedOffer("d-ended")];
    mockRpc.mockResolvedValue({
      data: [{ ticket_type_id: "tt-1", discount_id: "d-other", offer_name: "x", free_given: 7, free_total_cap: 9 }],
      error: null,
    });
    const r = await mount("e1");
    expect(byId(r, "ticket-offer-controls-ended")).toBeDefined();
    expect(byId(r, "ticket-offer-controls-ended-given")).toBeUndefined();
    expect(text(r)).not.toContain("free tickets given");
    r.unmount();
  });
});
