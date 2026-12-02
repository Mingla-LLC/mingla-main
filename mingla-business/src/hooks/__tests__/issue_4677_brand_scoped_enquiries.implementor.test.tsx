/**
 * #4677 D — Home's To-do, the chat badge and the bell follow the selected brand.
 *
 * WHAT HAPPENED. A team member of two brands (Harmattan Club and Lantern Room)
 * saw Lantern Room's enquiry on Harmattan Club's Home: `listBrandEnquiries`
 * always sent `p_brand_id: null` (all brands) and the badges added up every
 * brand. The server was right; Home was not.
 *
 * WHAT THIS PINS:
 *   - the RPC gets the selected brand, and the brand is in the query key (a
 *     brand switch refetches; the previous brand's rows are never shown);
 *   - another brand's enquiry row is absent from the selected brand's list;
 *   - the chat badge counts only the selected brand's groups;
 *   - the bell counts only the selected brand's alerts (plus account-level).
 */

import React from "react";
import { describe, expect, test, beforeEach, jest } from "@jest/globals";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const HARMATTAN = "b-harmattan-club";
const LANTERN = "b-lantern-room";

const mockRpc = jest.fn<(fn: string, args: Record<string, unknown>) => Promise<unknown>>();

jest.mock("../../context/AuthContext", () => ({
  useAuth: () => ({ user: { id: "user-4677" }, isAuthReady: true }),
}));
jest.mock("../../services/supabase", () => ({
  supabase: {
    rpc: (fn: string, args: Record<string, unknown>) => mockRpc(fn, args),
    channel: () => {
      const builder = { on: () => builder, subscribe: () => builder };
      return builder;
    },
    removeChannel: () => Promise.resolve("ok"),
  },
}));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { useBrandEnquiries, brandEnquiryKeys } = require("../useBrandEnquiries") as typeof import("../useBrandEnquiries");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { brandGroupUnreadForBrand, brandEnquiryTodos, brandScopedUnreadCount } = require("../../utils/brandEnquiryWaiting") as typeof import("../../utils/brandEnquiryWaiting");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  act: (callback: () => Promise<void> | void) => Promise<void>;
  create: (element: React.ReactElement) => { update: (e: React.ReactElement) => void; unmount: () => void };
};

const enquiry = (id: string, brandId: string, name: string): Record<string, unknown> => ({
  id,
  brand_id: brandId,
  brand_name: brandId === LANTERN ? "Lantern Room" : "Harmattan Club",
  conversation_id: `c-${id}`,
  guest_name: name,
  status: "new",
  spam_flag: false,
  last_guest_at: "2026-11-30T08:00:00.000Z",
  last_message_at: "2026-11-30T08:00:00.000Z",
  last_message_preview: "Hi",
  brand_slug: brandId,
  brand_photo_url: null,
  source: "brand_page",
  channel_label: "Brand page",
  topic_label: "Booking",
  reason: "Booking",
  context_kind: "none",
  context_id: null,
  email_confirmed: true,
  created_at: "2026-11-30T08:00:00.000Z",
  last_brand_at: null,
});

// Server behaviour: p_brand_id filters; null returns every brand.
const ALL = [enquiry("e-lantern", LANTERN, "Chidinma Okafor"), enquiry("e-harmattan", HARMATTAN, "Tunde Bello")];
const serverList = (brandId: unknown): Record<string, unknown> => {
  const items = brandId === null ? ALL : ALL.filter((e) => e.brand_id === brandId);
  return { items, counts: { new: items.length, needs_reply: items.length } };
};

let seen: Array<{ brandId: string | null; names: string[] }> = [];
function Probe({ brandId }: { brandId: string | null }): null {
  const q = useBrandEnquiries("open", { brandId });
  if (q.data) {
    seen.push({
      brandId,
      names: brandEnquiryTodos(q.data.items).map((todo) => todo.label),
    });
  }
  return null;
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 6; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

describe("#4677 D — enquiries follow the selected brand", () => {
  beforeEach(() => {
    seen = [];
    mockRpc.mockReset();
    mockRpc.mockImplementation(async (_fn, args) => ({ data: serverList(args.p_brand_id), error: null }));
  });

  test("the RPC gets the selected brand and the other brand's enquiry is absent", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    let tree!: { update: (e: React.ReactElement) => void; unmount: () => void };
    await TestRenderer.act(async () => {
      tree = TestRenderer.create(
        <QueryClientProvider client={client}><Probe brandId={HARMATTAN} /></QueryClientProvider>,
      );
    });
    await TestRenderer.act(flush);

    expect(mockRpc).toHaveBeenCalledWith("list_brand_enquiries", {
      p_brand_id: HARMATTAN,
      p_status_filter: "open",
    });
    const harmattan = seen.filter((s) => s.brandId === HARMATTAN).pop();
    expect(harmattan?.names.join(" ")).toContain("Tunde Bello");
    expect(harmattan?.names.join(" ")).not.toContain("Chidinma Okafor");

    // Brand switch: a new key, a new read, never the previous brand's rows.
    await TestRenderer.act(async () => {
      tree.update(<QueryClientProvider client={client}><Probe brandId={LANTERN} /></QueryClientProvider>);
    });
    await TestRenderer.act(flush);
    expect(mockRpc).toHaveBeenLastCalledWith("list_brand_enquiries", {
      p_brand_id: LANTERN,
      p_status_filter: "open",
    });
    const lantern = seen.filter((s) => s.brandId === LANTERN);
    expect(lantern.length).toBeGreaterThan(0);
    for (const snapshot of lantern) {
      expect(snapshot.names.join(" ")).not.toContain("Tunde Bello");
    }
    expect(lantern.pop()?.names.join(" ")).toContain("Chidinma Okafor");
    await TestRenderer.act(async () => tree.unmount());
  });

  test("the query key carries the brand", () => {
    expect(brandEnquiryKeys.list("u", "open", HARMATTAN)).not.toEqual(
      brandEnquiryKeys.list("u", "open", LANTERN),
    );
    expect(brandEnquiryKeys.list("u", "open", null)).toContain("all-brands");
  });

  test("the chat badge counts only the selected brand's groups", () => {
    const groups = [
      { brand_id: HARMATTAN, unread_count: 2 },
      { brand_id: LANTERN, unread_count: 5 },
    ];
    expect(brandGroupUnreadForBrand(groups, HARMATTAN)).toBe(2);
    expect(brandGroupUnreadForBrand(groups, LANTERN)).toBe(5);
    expect(brandGroupUnreadForBrand(groups, null)).toBe(0);
  });

  test("the bell counts only the selected brand's alerts plus account-level ones", () => {
    const rows = [
      { brand_id: HARMATTAN, read_at: null },
      { brand_id: LANTERN, read_at: null },
      { brand_id: LANTERN, read_at: null },
      { brand_id: null, read_at: null },
      { brand_id: HARMATTAN, read_at: "2026-11-30T09:00:00.000Z" },
    ];
    expect(brandScopedUnreadCount(rows, HARMATTAN)).toBe(2);
    expect(brandScopedUnreadCount(rows, LANTERN)).toBe(3);
  });
});
