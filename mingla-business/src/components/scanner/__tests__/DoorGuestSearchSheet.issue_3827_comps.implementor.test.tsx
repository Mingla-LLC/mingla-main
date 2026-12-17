/* eslint-disable import/first */
// issue #3827 — door "Find by name", implementor render proof.
//
//   S-1  under 2 letters: helper copy, no search request
//   S-2  results: name, masked email, GUEST LIST, "with {lead}", Admit per
//        open ticket, "Admit all {n}"; checked-in tickets show the time
//   S-3  no match: the empty copy
//   S-4  offline: banner, input disabled, no request
//   S-5  Admit → server admit with the real ticket id; a duplicate shows the
//        same "Already checked in" the QR camera shows; onAdmitted fires
//   S-6  the web door renders the panel inline and keeps its "scan in the
//        app" message (ORCH-1099), with no camera or haptics import
//   S-7  roster rows of guest-list guests read "Guest list"

import * as fs from "node:fs";
import * as path from "node:path";
import React from "react";

import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface TestInstance {
  type: unknown;
  props: Record<string, unknown>;
  children: Array<TestInstance | string>;
  findAll: (predicate: (node: TestInstance) => boolean) => TestInstance[];
}
interface Renderer {
  root: TestInstance;
  unmount: () => void;
}
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  create: (node: React.ReactElement) => Renderer;
  act: (fn: () => Promise<void> | void) => Promise<void>;
};
const { act } = TestRenderer;

let mockOnline = true;
jest.mock("../../../lib/netinfoSafe", () => ({
  useNetInfoSafe: () => ({ isConnected: mockOnline, isInternetReachable: mockOnline }),
}));
const mockSearch = jest.fn<(input: { eventId: string; query: string }) => Promise<unknown>>();
const mockAdmit = jest.fn<(input: { eventId: string; ticketId: string }) => Promise<unknown>>();
jest.mock("../../../services/guestListService", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const actual = jest.requireActual("../../../services/guestListService") as Record<string, unknown>;
  return {
    ...actual,
    searchDoorGuests: (i: { eventId: string; query: string }) => mockSearch(i),
    admitTicket: (i: { eventId: string; ticketId: string }) => mockAdmit(i),
  };
});
jest.mock("../../../services/supabase", () => ({ supabase: { functions: { invoke: jest.fn() } } }));
jest.mock("../../../hooks/useEventOrders", () => ({ eventOrdersKeys: { all: ["event-orders"] } }));
jest.mock("../../../hooks/useGuestRoster", () => ({ useGuestRoster: jest.fn(), guestRosterKeys: { all: ["guest-roster"] } }));
// #3281 harness registration only: the roster list hook moved to useGuestRosterList.ts.
jest.mock("../../../hooks/useGuestRosterList", () => ({ useGuestRoster: jest.fn() }));
jest.mock("../../../hooks/useResponsiveLayout", () => ({ useResponsiveLayout: () => ({ isWideDesktop: false }) }));
jest.mock("../../../services/guestRosterService", () => ({}));
const probe = (name: string) => (props: Record<string, unknown>) =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require("react").createElement(name, props, props.children as React.ReactNode);
jest.mock("../../ui/Button", () => ({ Button: probe("ButtonProbe") }));
jest.mock("../../ui/Pill", () => ({ Pill: probe("PillProbe") }));
jest.mock("../../ui/ScreenHeader", () => ({ ScreenHeader: probe("ScreenHeaderProbe") }));
jest.mock("../../ui/Sheet", () => ({ Sheet: probe("SheetProbe") }));
jest.mock("../../ui/EmptyState", () => ({ EmptyState: probe("EmptyStateProbe") }));
jest.mock("../../ui/GlassCard", () => ({ GlassCard: probe("GlassCardProbe") }));
jest.mock("../../ui/IconChrome", () => ({ IconChrome: probe("IconChromeProbe") }));
jest.mock("../../ui/Input", () => ({ Input: probe("InputProbe") }));
jest.mock("../../../wrappers/SmartScrollView", () => ({ ScrollView: probe("ScrollView") }));

import { DoorGuestSearchPanel } from "../DoorGuestSearchSheet";
import {
  describeScanResult,
  shouldApplyScanEnrichment,
} from "../scanResultCopy";
import { rosterPrimaryLabel } from "../../guests/GuestRosterExperience";
import type { GuestRosterRow } from "../../../types/guestRoster";

const EVENT_ID = "11111111-1111-4111-8111-111111111111";

const text = (node: TestInstance): string =>
  node.children.map((c) => (typeof c === "string" ? c : text(c))).join(" ");

const mount = async (onAdmitted?: jest.Mock): Promise<Renderer> => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let r!: Renderer;
  await act(async () => {
    r = TestRenderer.create(
      <QueryClientProvider client={client}>
        <DoorGuestSearchPanel eventId={EVENT_ID} noun="event" onAdmitted={onAdmitted} />
      </QueryClientProvider>,
    );
  });
  return r;
};

const typeAndWait = async (r: Renderer, value: string): Promise<void> => {
  const [field] = r.root.findAll((n) => n.type === "TextInput" && n.props.accessibilityLabel === "Search name or email");
  await act(async () => {
    (field.props.onChangeText as (v: string) => void)(value);
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 400));
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
};

const LOLU = {
  orderId: "o-lolu",
  displayName: "Lolu Ade",
  maskedEmail: null,
  isGuestList: true,
  cameWithName: "DJ Kaycee",
  tickets: [{ ticketId: "tk-l1", ticketName: "Guest list", status: "valid", usedAt: null, eventDateIds: [] }],
};
const LOLADE = {
  orderId: "o-lolade",
  displayName: "Lolade Smith",
  maskedEmail: "lo***@gmail.com",
  isGuestList: false,
  cameWithName: null,
  tickets: [
    { ticketId: "tk-a", ticketName: "General admission", status: "used", usedAt: "2026-11-01T20:31:00Z", eventDateIds: [] },
    { ticketId: "tk-b", ticketName: "General admission", status: "valid", usedAt: null, eventDateIds: [] },
    { ticketId: "tk-c", ticketName: "General admission", status: "valid", usedAt: null, eventDateIds: [] },
  ],
};

beforeEach(() => {
  mockOnline = true;
  mockSearch.mockReset();
  mockAdmit.mockReset();
});

describe("issue #3827 — door Find by name", () => {
  test("S-1 under 2 letters: helper, no request", async () => {
    const r = await mount();
    await typeAndWait(r, "l");
    expect(text(r.root)).toContain("Type at least 2 letters.");
    expect(mockSearch).not.toHaveBeenCalled();
  });

  test("S-2 results: masked email, GUEST LIST, with {lead}, Admit and Admit all", async () => {
    mockSearch.mockResolvedValue({ orders: [LOLU, LOLADE], truncated: false });
    const r = await mount();
    await typeAndWait(r, "lol");
    expect(mockSearch).toHaveBeenCalledWith({ eventId: EVENT_ID, query: "lol" });
    const all = text(r.root);
    expect(all).toContain("Lolu Ade");
    expect(all).toContain("Guest list");
    expect(all).toContain("No email");
    expect(all).toContain("with DJ Kaycee");
    expect(all).toContain("lo***@gmail.com");
    expect(all).toMatch(/Checked in \d{2}:\d{2}/);
    expect(r.root.findAll((n) => n.type === "ButtonProbe" && n.props.accessibilityLabel === "Admit Lolu Ade, Guest list")).toHaveLength(1);
    expect(r.root.findAll((n) => n.type === "ButtonProbe" && n.props.label === "Admit all 2")).toHaveLength(1);
  });

  test("issue #3281 — the door sees what each guest is still owed", async () => {
    mockSearch.mockResolvedValue({
      orders: [
        {
          ...LOLADE,
          extras: [
            { name: "Friday dinner", quantity: 2, eventDateIds: ["day-fri"] },
            { name: "Tote bag", quantity: 1, eventDateIds: null },
          ],
        },
        LOLU,
      ],
      truncated: false,
    });
    const r = await mount();
    await typeAndWait(r, "lol");
    expect(text(r.root)).toContain("Add-ons: Friday dinner × 2 (some days only) · Tote bag × 1");
    // A guest without extras gets no line.
    expect(r.root.findAll((n) => n.props.testID === "door-extras-o-lolu")).toHaveLength(0);
  });

  test("issue #3281 — after admission, an extra for another day says so", async () => {
    mockSearch.mockResolvedValue({
      orders: [{
        ...LOLU,
        extras: [
          { name: "Friday dinner", quantity: 2, eventDateIds: ["day-fri"] },
          { name: "Tote bag", quantity: 1, eventDateIds: null },
        ],
      }],
      truncated: false,
    });
    mockAdmit.mockResolvedValue({
      result: "success", ticketId: "tk-l1", orderId: "o-lolu", buyerName: "Lolu Ade",
      ticketName: "Guest list", nextStartAt: null, lastEndAt: null, eventDateId: "day-sat",
    });
    const r = await mount();
    await typeAndWait(r, "lol");
    const [admit] = r.root.findAll((n) => n.type === "ButtonProbe" && n.props.accessibilityLabel === "Admit Lolu Ade, Guest list");
    await act(async () => { (admit.props.onPress as () => void)(); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    const [line] = r.root.findAll((n) => n.props.testID === "door-admit-extras" && typeof n.type === "string");
    expect(line).toBeDefined();
    expect(text(line)).toBe("Add-ons: Friday dinner × 2 (another day) · Tote bag × 1");
  });

  test("issue #3281 — a refund between search and admission leaves the banner without that extra", async () => {
    const withDinner = {
      ...LOLU,
      extras: [
        { name: "Friday dinner", quantity: 2, eventDateIds: null },
        { name: "Tote bag", quantity: 1, eventDateIds: null },
      ],
    };
    // The search shows the dinner; the dinner is refunded before admission,
    // so the refreshed answer after admission no longer owes it.
    mockSearch
      .mockResolvedValueOnce({ orders: [withDinner], truncated: false })
      .mockResolvedValue({
        orders: [{ ...withDinner, extras: [{ name: "Tote bag", quantity: 1, eventDateIds: null }] }],
        truncated: false,
      });
    mockAdmit.mockResolvedValue({
      result: "success", ticketId: "tk-l1", orderId: "o-lolu", buyerName: "Lolu Ade",
      ticketName: "Guest list", nextStartAt: null, lastEndAt: null, eventDateId: null,
    });
    const r = await mount();
    await typeAndWait(r, "lol");
    expect(text(r.root)).toContain("Friday dinner × 2");
    const [admit] = r.root.findAll((n) => n.type === "ButtonProbe" && n.props.accessibilityLabel === "Admit Lolu Ade, Guest list");
    await act(async () => { (admit.props.onPress as () => void)(); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    const [line] = r.root.findAll((n) => n.props.testID === "door-admit-extras" && typeof n.type === "string");
    expect(line).toBeDefined();
    expect(text(line)).toBe("Add-ons: Tote bag × 1");
    expect(text(r.root)).not.toContain("Friday dinner");
  });

  test("issue #3281 — a failed refresh after admission shows no extras line", async () => {
    mockSearch
      .mockResolvedValueOnce({
        orders: [{ ...LOLU, extras: [{ name: "Friday dinner", quantity: 2, eventDateIds: null }] }],
        truncated: false,
      })
      .mockRejectedValue(new Error("network down"));
    mockAdmit.mockResolvedValue({
      result: "success", ticketId: "tk-l1", orderId: "o-lolu", buyerName: "Lolu Ade",
      ticketName: "Guest list", nextStartAt: null, lastEndAt: null, eventDateId: null,
    });
    const r = await mount();
    await typeAndWait(r, "lol");
    const [admit] = r.root.findAll((n) => n.type === "ButtonProbe" && n.props.accessibilityLabel === "Admit Lolu Ade, Guest list");
    await act(async () => { (admit.props.onPress as () => void)(); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(r.root.findAll((n) => n.props.testID === "door-admit-extras")).toHaveLength(0);
    // Nor does the guest row keep listing extras from the stale answer.
    expect(r.root.findAll((n) => n.props.testID === "door-extras-o-lolu")).toHaveLength(0);
  });

  test("issue #3281 — a refused ticket in a mixed admit never names the admitted day", async () => {
    mockSearch.mockResolvedValue({
      orders: [{
        ...LOLADE,
        extras: [{ name: "Friday dinner", quantity: 1, eventDateIds: ["day-fri"] }],
      }],
      truncated: false,
    });
    // The first ticket is admitted on Friday; the second is refused, naming Saturday.
    mockAdmit
      .mockResolvedValueOnce({
        result: "success", ticketId: "tk-1", orderId: "o-lolade", buyerName: "Lolade Smith",
        ticketName: "GA", nextStartAt: null, lastEndAt: null, eventDateId: "day-fri",
      })
      .mockResolvedValue({
        result: "duplicate", ticketId: "tk-2", orderId: "o-lolade", buyerName: "Lolade Smith",
        ticketName: "GA", nextStartAt: null, lastEndAt: null, eventDateId: "day-sat",
      });
    const r = await mount();
    await typeAndWait(r, "lol");
    const [all] = r.root.findAll((n) => n.type === "ButtonProbe" && typeof n.props.label === "string" && n.props.label.startsWith("Admit all"));
    await act(async () => { (all.props.onPress as () => void)(); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    const [line] = r.root.findAll((n) => n.props.testID === "door-admit-extras" && typeof n.type === "string");
    expect(line).toBeDefined();
    expect(text(line)).toBe("Add-ons: Friday dinner × 1");
  });

  test("issue #3281 — an Admit all across two dates matches extras to either day", async () => {
    mockSearch.mockResolvedValue({
      orders: [{
        ...LOLADE,
        extras: [
          { name: "Friday dinner", quantity: 1, eventDateIds: ["day-fri"] },
          { name: "Saturday brunch", quantity: 1, eventDateIds: ["day-sat"] },
          { name: "Sunday lunch", quantity: 1, eventDateIds: ["day-sun"] },
        ],
      }],
      truncated: false,
    });
    // Overlapping scan windows: one ticket admits Friday, the other Saturday.
    mockAdmit
      .mockResolvedValueOnce({
        result: "success", ticketId: "tk-b", orderId: "o-lolade", buyerName: "Lolade Smith",
        ticketName: "GA", nextStartAt: null, lastEndAt: null, eventDateId: "day-fri",
      })
      .mockResolvedValue({
        result: "success", ticketId: "tk-c", orderId: "o-lolade", buyerName: "Lolade Smith",
        ticketName: "GA", nextStartAt: null, lastEndAt: null, eventDateId: "day-sat",
      });
    const r = await mount();
    await typeAndWait(r, "lol");
    const [all] = r.root.findAll((n) => n.type === "ButtonProbe" && typeof n.props.label === "string" && n.props.label.startsWith("Admit all"));
    await act(async () => { (all.props.onPress as () => void)(); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    const [line] = r.root.findAll((n) => n.props.testID === "door-admit-extras" && typeof n.type === "string");
    expect(text(line)).toBe(
      "Add-ons: Friday dinner × 1 · Saturday brunch × 1 · Sunday lunch × 1 (another day)",
    );
  });

  test("issue #3281 — the scan card shows extras on their own unclipped line, through the day label", () => {
    const src = fs.readFileSync(
      path.join(__dirname, "../../../../app/event/[id]/scanner/index.tsx"),
      "utf8",
    );
    // Its own Text, with no line limit, so a long ticket or day label can't hide it.
    expect(src).toMatch(/<Text style=\{styles\.overlayDetail\} testID="scan-result-extras">/);
    // The day-label enrichment replaces the detail but keeps the extras.
    // [TEST-MOD-APPROVED #3281] the booked start now rides beside the extras
    // on every showResult call and in the screen-reader label.
    // [TEST-MOD #4514 wave 6] the door line and its "See all answers" target
    // ride on every showResult call and in the screen-reader label too.
    expect(src).toMatch(/detail: copy\.detail,\s*extras,\s*booked,\s*door,\s*answersFor,/);
    expect(src).toMatch(/showResult\(\{ kind, message, detail, extras, booked, door, answersFor \}\)/);
    // A screen reader hears the booked start, the extras and the door line, not only "Dismiss".
    // [TEST-MOD #4514 wave 7] the door line is now its lines (the same door line a search admit shows).
    expect(src).toMatch(/accessibilityLabel=\{\[\s*overlay\.message,\s*overlay\.detail,\s*overlay\.booked,\s*overlay\.extras,\s*overlay\.door\?\.header \?\? undefined,\s*overlay\.door\?\.lines\.join\(" · "\),\s*\]/);
    expect(src).toMatch(/<Text style=\{styles\.overlayDetail\} testID="scan-result-booked">/);
  });

  test("S-3 no match: empty copy", async () => {
    mockSearch.mockResolvedValue({ orders: [], truncated: false });
    const r = await mount();
    await typeAndWait(r, "zz");
    expect(text(r.root)).toContain(`No one called "zz" on this event's list.`);
  });

  test("S-4 offline: banner, disabled input, no request", async () => {
    mockOnline = false;
    const r = await mount();
    expect(text(r.root)).toContain("You're offline. Connect to search the guest list.");
    const [field] = r.root.findAll((n) => n.type === "TextInput");
    expect(field.props.editable).toBe(false);
    await typeAndWait(r, "lol");
    expect(mockSearch).not.toHaveBeenCalled();
  });

  test("S-5 Admit uses the real ticket id; a duplicate reads like the QR camera", async () => {
    mockSearch.mockResolvedValue({ orders: [LOLU], truncated: false });
    mockAdmit.mockResolvedValue({
      result: "duplicate", ticketId: "tk-l1", orderId: "o-lolu", buyerName: "Lolu Ade",
      ticketName: "Guest list", nextStartAt: null, lastEndAt: null, eventDateId: null,
    });
    const onAdmitted = jest.fn();
    const r = await mount(onAdmitted);
    await typeAndWait(r, "lol");
    const [admit] = r.root.findAll((n) => n.type === "ButtonProbe" && n.props.accessibilityLabel === "Admit Lolu Ade, Guest list");
    await act(async () => { (admit.props.onPress as () => void)(); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(mockAdmit).toHaveBeenCalledWith({ eventId: EVENT_ID, ticketId: "tk-l1" });
    expect(text(r.root)).toContain("Already checked in");
    expect(onAdmitted).toHaveBeenCalledTimes(1);
    expect((onAdmitted.mock.calls[0][0] as { kind: string }).kind).toBe("duplicate");
  });

  test("the name-admit copy is the QR camera's copy, word for word", () => {
    const scanner = fs.readFileSync(path.join(__dirname, "../../../../app/event/[id]/scanner/index.tsx"), "utf8");
    const base = { buyerName: "Lolu Ade", ticketName: "Guest list", nextStartAt: null, lastEndAt: null };
    // Both surfaces call the same describeScanResult helper (QR via dynamic
    // import; name-admit via DoorGuestSearchSheet). Pin shared messages here.
    expect(scanner).toContain("describeScanResult");
    expect(describeScanResult("duplicate", base, "event").message).toBe("Already checked in");
    expect(describeScanResult("void", base, "event").message).toBe("Ticket not valid");
    expect(describeScanResult("not_yet_open", base, "event").message).toBe("Doors aren't open yet");
    expect(describeScanResult("not_found", base, "event").message).toBe("Ticket not found");
    expect(describeScanResult("success", base, "event").message).toBe("Lolu Ade checked in");
  });

  test("issue #3281 — late enrichment must not overwrite a newer scan", () => {
    const scanner = fs.readFileSync(
      path.join(__dirname, "../../../../app/event/[id]/scanner/index.tsx"),
      "utf8",
    );
    expect(scanner).toContain("enrichmentGenerationRef");
    expect(scanner).toContain("shouldApplyScanEnrichment");
    expect(scanner).toContain('.from("event_dates")');
    // Scan A resolves after B: generation mismatch → drop enrichment.
    expect(
      shouldApplyScanEnrichment({
        enrichmentGeneration: 1,
        activeGeneration: 2,
        overlayVisible: true,
      }),
    ).toBe(false);
    // Dismissed overlay: drop enrichment even if generation still matches.
    expect(
      shouldApplyScanEnrichment({
        enrichmentGeneration: 3,
        activeGeneration: 3,
        overlayVisible: false,
      }),
    ).toBe(false);
    expect(
      shouldApplyScanEnrichment({
        enrichmentGeneration: 4,
        activeGeneration: 4,
        overlayVisible: true,
      }),
    ).toBe(true);
  });

  test("S-6 the web door shows Find a guest by name and keeps its scan-in-the-app message", () => {
    const web = fs.readFileSync(path.join(__dirname, "../../../../app/event/[id]/scanner/index.web.tsx"), "utf8");
    expect(web).toContain("Scan tickets in the app");
    expect(web).toContain("Find a guest by name");
    expect(web).toContain("<DoorGuestSearchPanel");
    const sheet = fs.readFileSync(path.join(__dirname, "..", "DoorGuestSearchSheet.tsx"), "utf8");
    expect(sheet).not.toMatch(/from\s+["']expo-camera["']/);
    expect(sheet).not.toMatch(/from\s+["']expo-haptics["']/);
  });

  test("S-7 roster: a guest-list row reads 'Guest list'; a buyer keeps 'Bought ticket'", () => {
    const row = { primaryStatus: "bought_ticket", guestList: true } as unknown as GuestRosterRow;
    expect(rosterPrimaryLabel(row)).toBe("Guest list");
    expect(rosterPrimaryLabel({ ...row, guestList: false })).not.toBe("Guest list");
    expect(rosterPrimaryLabel({ primaryStatus: "bought_ticket" } as unknown as GuestRosterRow)).not.toBe("Guest list");
  });
});
