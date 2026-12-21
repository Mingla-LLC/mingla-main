/* eslint-disable import/first */
// issue #3281 — the guests page waits for the export file past the worker's
// one-minute tick. Renders the REAL guests route with its hooks mocked at the
// module boundary (the harness of guests.issue_3827_rsvp_redirect) and the
// server roster on; the wait itself is proven in
// src/utils/__tests__/guestRosterExportWait.issue_3281.implementor.test.ts.
//
//   W-1  a file the worker picks up after 49 s opens once, with the ready toast
//        (the old 30 s wait said "tap Export again")
//   W-2  a second tap while waiting opens nothing twice and asks for no new job
//   W-3  leaving the page stops the wait: no file opens, no more asks
//   W-4  after 90 s the page says so, and the next tap resumes the same job
//   W-5  a failed job says so and the next tap starts a new export
//   W-6  after a timeout, a tap for a different list starts a new export
//   W-7  a file that cannot be opened keeps its job
//   W-8  the ready toast names anyone left out of the file
//   W-9  failed status asks keep the job (let go after two failed taps)
//   W-11 a request that never answers frees Export; the same id is repeated
//   W-12 a failed request repeats its id; another list gets a new one
//   W-10 another screen opened on top stops the wait; the job is kept
//
// Fails on revert: restore the 15-ask loop and W-1 never opens the file;
// drop the in-flight guard and W-2 opens it twice; drop the leave check and
// W-3 opens the file after the page is gone.

import React from "react";

import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";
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

const EVENT_ID = "11111111-1111-4111-8111-111111111111";
let mockGuestId = `order-comp-1`;
const mockReplace = jest.fn();
/** What the page asked to run when it loses focus (another screen pushed on top). */
const mockBlur: { current: (() => void) | null } = { current: null };
jest.mock("expo-router", () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), replace: mockReplace, canGoBack: () => true }),
  useLocalSearchParams: () => ({ id: EVENT_ID, guestId: mockGuestId }),
  useFocusEffect: (effect: () => undefined | (() => void)) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    (require("react") as typeof import("react")).useEffect(() => {
      const cleanup = effect();
      mockBlur.current = typeof cleanup === "function" ? cleanup : null;
      return () => { mockBlur.current = null; };
    }, [effect]);
  },
}));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

const mockEvent: Record<string, unknown> = {
  id: EVENT_ID, serverEventId: EVENT_ID, brandId: "brand-1", name: "Rooftop", event_type: "event",
  brandSlug: "b", eventSlug: "e", currency: "GBP", whenMode: "single", tickets: [],
};
jest.mock("../../../../../src/hooks/useManagedEventRoute", () => ({
  useManagedEventRoute: () => ({
    event: mockEvent, brand: { id: "brand-1", displayName: "Kaycee" }, isLoading: false, replacementEventId: null,
  }),
}));
let mockRank = 40;
jest.mock("../../../../../src/hooks/useCurrentBrandRole", () => ({
  useCurrentBrandRole: () => ({ rank: mockRank }),
}));
jest.mock("../../../../../src/context/AuthContext", () => ({
  useAuth: () => ({ isAuthReady: true, user: { id: "user-1" } }),
}));
let mockOrders: unknown[] = [];
jest.mock("../../../../../src/hooks/useEventOrders", () => ({
  eventOrdersKeys: { all: ["event-orders"] },
  useEventGuestList: () => ({ data: mockOrders, status: "ready", isRefreshing: false, refetch: jest.fn() }),
  useEventGuestById: (_e: string | null, id: string | null) => ({
    data: (mockOrders as Array<{ id: string }>).find((o) => o.id === id) ?? null,
    status: "ready", isRefreshing: false, refetch: jest.fn(),
  }),
}));
jest.mock("../../../../../src/hooks/useGuestRoster", () => ({
  guestRosterKeys: { all: ["guest-roster"] },
  useGuestRosterAccess: () => ({ isError: false, isPending: false, data: { enabled: true }, refetch: jest.fn() }),
}));
jest.mock("../../../../../src/hooks/usePublicEvents", () => ({
  usePublicEventById: () => ({ data: { occurrences: [] } }),
}));
let mockLegacy: unknown[] = [];
const mockRemoveCompEntry = jest.fn();
jest.mock("../../../../../src/store/guestStore", () => ({
  useGuestStore: Object.assign(
    (sel: (s: { entries: unknown[] }) => unknown) => sel({ entries: mockLegacy }),
    { getState: () => ({ removeCompEntry: mockRemoveCompEntry }) },
  ),
}));
jest.mock("../../../../../src/hooks/useEventDoorSales", () => ({
  useEventDoorSales: () => ({
    data: [], isLoading: false, isError: false, refetch: jest.fn(),
  }),
}));
const mockScanEntries: unknown[] = [];
jest.mock("../../../../../src/store/scanStore", () => ({
  useScanStore: (sel: (s: { entries: unknown[] }) => unknown) => sel({ entries: mockScanEntries }),
}));
jest.mock("../../../../../src/utils/guestCsvExport", () => ({ exportGuestsCsv: jest.fn() }));
let mockRequestIds = 0;
const mockGetExport = jest.fn<(jobId: string) => Promise<Record<string, unknown>>>();
const mockRequestExport = jest.fn<(input: unknown) => Promise<Record<string, unknown>>>();
jest.mock("../../../../../src/services/guestRosterService", () => ({
  createGuestRosterRequestId: () => { mockRequestIds += 1; return `request-${mockRequestIds}`; },
  getGuestRosterExport: (jobId: string) => mockGetExport(jobId),
  requestGuestRosterExport: (input: unknown) => mockRequestExport(input),
}));
const mockAdmit = jest.fn<(input: { eventId: string; ticketId: string }) => Promise<unknown>>();
const mockResend = jest.fn<(input: unknown) => Promise<unknown>>();
const mockCancel = jest.fn<(input: unknown) => Promise<unknown>>();
jest.mock("../../../../../src/services/guestListService", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const actual = jest.requireActual("../../../../../src/services/guestListService") as Record<string, unknown>;
  return {
    ...actual,
    admitTicket: (i: { eventId: string; ticketId: string }) => mockAdmit(i),
    resendGuestListTicket: (i: unknown) => mockResend(i),
    cancelGuestListTicket: (i: unknown) => mockCancel(i),
  };
});
jest.mock("../../../../../src/services/supabase", () => ({ supabase: { functions: { invoke: jest.fn() } } }));
jest.mock("../../../../../src/utils/deferAfterDismiss", () => ({ deferAfterDismiss: (fn: () => void) => fn() }));

const probe = (name: string) => (props: Record<string, unknown>) =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require("react").createElement(name, props, props.children as React.ReactNode);
jest.mock("../../../../../src/components/guests/AddCompGuestSheet", () => ({ AddCompGuestSheet: probe("AddSheetProbe") }));
jest.mock("../../../../../src/components/guests/GuestRosterExperience", () => ({ GuestRosterExperience: probe("RosterProbe") }));
jest.mock("../../../../../src/components/door/DoorRefundSheet", () => ({ DoorRefundSheet: (): null => null }));
jest.mock("../../../../../src/components/ui/EmptyState", () => ({ EmptyState: probe("EmptyStateProbe") }));
jest.mock("../../../../../src/components/ui/IconChrome", () => ({ IconChrome: probe("IconChromeProbe") }));
jest.mock("../../../../../src/components/ui/Input", () => ({ Input: probe("InputProbe") }));
jest.mock("../../../../../src/components/ui/Pill", () => ({ Pill: probe("PillProbe") }));
jest.mock("../../../../../src/components/ui/Toast", () => ({ Toast: probe("ToastProbe") }));
jest.mock("../../../../../src/components/ui/Button", () => ({ Button: probe("ButtonProbe") }));
jest.mock("../../../../../src/components/ui/GlassCard", () => ({ GlassCard: probe("GlassCardProbe") }));
jest.mock("../../../../../src/components/ui/Sheet", () => ({
  Sheet: (props: { visible: boolean; children: React.ReactNode }) =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    props.visible ? require("react").createElement("SheetProbe", null, props.children) : null,
}));
jest.mock("../../../../../src/wrappers/SmartScrollView", () => ({ ScrollView: probe("ScrollView") }));

import GuestsRoute from "../index";

const mount = async (el: React.ReactElement): Promise<Renderer> => {
  const client = new QueryClient();
  let r!: Renderer;
  await act(async () => {
    r = TestRenderer.create(<QueryClientProvider client={client}>{el}</QueryClientProvider>);
  });
  return r;
};

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { Linking } = require("react-native") as { Linking: { openURL: (url: string) => Promise<unknown> } };

const EXPORT_INPUT = { filter: "needs_attention", search: "", sort: "name_asc", dayId: null };
const tapExport = async (r: Renderer): Promise<void> => {
  const roster = r.root.findAll((n) => n.type === "RosterProbe")[0];
  await act(async () => {
    (roster.props.onExport as (input: unknown) => void)(EXPORT_INPUT);
  });
};
const toastText = (r: Renderer): string =>
  r.root.findAll((n) => n.type === "ToastProbe" && n.props.visible === true)
    .map((n) => String(n.props.message)).join(" | ");
const advance = async (ms: number): Promise<void> => {
  await act(async () => {
    await (jest as unknown as { advanceTimersByTimeAsync: (ms: number) => Promise<void> }).advanceTimersByTimeAsync(ms);
  });
};

let openURL: ReturnType<typeof jest.spyOn>;
let startedAt = 0;
/** The job is ready once this much time has passed since the test began. */
const readyAfter = (ms: number): void => {
  mockGetExport.mockImplementation(() => Promise.resolve(
    Date.now() - startedAt >= ms
      ? { status: "ready", signedUrl: "https://files.test/guests.csv", omittedPersonCount: 0 }
      : { status: "queued" },
  ));
};

beforeEach(() => {
  jest.useFakeTimers();
  startedAt = Date.now();
  mockReplace.mockReset();
  mockOrders = [];
  mockLegacy = [];
  mockRank = 40;
  mockEvent.event_type = "event";
  mockRequestIds = 0;
  mockGetExport.mockReset();
  mockRequestExport.mockReset();
  mockRequestExport.mockResolvedValue({ jobId: "job-1" });
  openURL = jest.spyOn(Linking, "openURL").mockResolvedValue(true as never);
});
afterEach(() => {
  openURL.mockRestore();
  jest.useRealTimers();
});

describe("issue #3281 — the guests page waits for the export file", () => {
  test("W-1 a file picked up after 49 s opens once, with the ready toast", async () => {
    readyAfter(49_000);
    const r = await mount(<GuestsRoute />);
    await tapExport(r);
    expect(toastText(r)).toBe("Preparing the audited guest export…");
    await advance(30_000);
    expect(openURL).not.toHaveBeenCalled();
    expect(toastText(r)).toBe("Still preparing the export. Keep this page open.");
    await advance(20_000);
    expect(openURL).toHaveBeenCalledTimes(1);
    expect(openURL).toHaveBeenCalledWith("https://files.test/guests.csv");
    expect(toastText(r)).toBe("Guest export ready.");
    await advance(60_000);
    expect(openURL).toHaveBeenCalledTimes(1);
    expect(mockRequestExport).toHaveBeenCalledTimes(1);
    await act(async () => r.unmount());
  });

  test("W-2 a second tap while waiting opens nothing twice and asks for no new job", async () => {
    readyAfter(20_000);
    const r = await mount(<GuestsRoute />);
    await tapExport(r);
    await advance(6_000);
    const asksBefore = mockGetExport.mock.calls.length;
    await tapExport(r);
    expect(toastText(r)).toBe("Still preparing the export. Keep this page open.");
    expect(mockGetExport.mock.calls.length).toBe(asksBefore);
    await advance(20_000);
    expect(openURL).toHaveBeenCalledTimes(1);
    expect(mockRequestExport).toHaveBeenCalledTimes(1);
    // Once the file has opened, Export works again and starts a new job.
    mockRequestExport.mockResolvedValue({ jobId: "job-2" });
    startedAt = Date.now() - 60_000;
    await tapExport(r);
    await advance(1_000);
    expect(mockRequestExport).toHaveBeenCalledTimes(2);
    expect(mockGetExport).toHaveBeenLastCalledWith("job-2");
    expect(openURL).toHaveBeenCalledTimes(2);
    await act(async () => r.unmount());
  });

  test("W-3 leaving the page stops the wait: no file opens and nobody asks again", async () => {
    readyAfter(40_000);
    const r = await mount(<GuestsRoute />);
    await tapExport(r);
    await advance(10_000);
    await act(async () => r.unmount());
    const asks = mockGetExport.mock.calls.length;
    await advance(120_000);
    expect(openURL).not.toHaveBeenCalled();
    expect(mockGetExport.mock.calls.length).toBeLessThanOrEqual(asks + 1);
  });

  test("W-4 after 90 s the page says so, and the next tap resumes the same job", async () => {
    readyAfter(100_000);
    const r = await mount(<GuestsRoute />);
    await tapExport(r);
    await advance(89_000);
    expect(toastText(r)).toBe("Still preparing the export. Keep this page open.");
    await advance(3_000);
    expect(toastText(r)).toBe("The export is still being prepared. Tap Export again shortly to check it.");
    expect(openURL).not.toHaveBeenCalled();
    await advance(10_000);
    await tapExport(r);
    await advance(1_000);
    expect(mockRequestExport).toHaveBeenCalledTimes(1);
    expect(mockGetExport).toHaveBeenLastCalledWith("job-1");
    expect(openURL).toHaveBeenCalledTimes(1);
    await act(async () => r.unmount());
  });

  test("W-5 a failed job says so, and the next tap starts a new export", async () => {
    mockGetExport.mockResolvedValue({ status: "failed" });
    const r = await mount(<GuestsRoute />);
    await tapExport(r);
    await advance(1_000);
    expect(toastText(r)).toBe("Couldn't prepare the export. Tap Export to try again.");
    expect(openURL).not.toHaveBeenCalled();
    mockRequestExport.mockResolvedValue({ jobId: "job-2" });
    readyAfter(0);
    await tapExport(r);
    await advance(1_000);
    expect(mockRequestExport).toHaveBeenCalledTimes(2);
    expect(openURL).toHaveBeenCalledTimes(1);
    await act(async () => r.unmount());
  });
  test("W-6 after a timeout, a tap for a different list starts a new export", async () => {
    readyAfter(200_000);
    const r = await mount(<GuestsRoute />);
    await tapExport(r);
    await advance(95_000);
    expect(toastText(r)).toBe("The export is still being prepared. Tap Export again shortly to check it.");
    mockRequestExport.mockResolvedValue({ jobId: "job-2" });
    const roster = r.root.findAll((n) => n.type === "RosterProbe")[0];
    await act(async () => {
      (roster.props.onExport as (input: unknown) => void)({ ...EXPORT_INPUT, sort: "recent_first" });
    });
    await advance(1_000);
    expect(mockRequestExport).toHaveBeenCalledTimes(2);
    expect(mockGetExport).toHaveBeenLastCalledWith("job-2");
    await act(async () => r.unmount());
  });

  test("W-7 a file that cannot be opened keeps its job: the next tap opens it, with no second export", async () => {
    readyAfter(0);
    openURL.mockRejectedValueOnce(new Error("blocked") as never);
    const r = await mount(<GuestsRoute />);
    await tapExport(r);
    await advance(1_000);
    expect(toastText(r)).toBe("The export is ready but couldn't be opened. Tap Export to try again.");
    await tapExport(r);
    await advance(1_000);
    expect(mockRequestExport).toHaveBeenCalledTimes(1);
    expect(openURL).toHaveBeenCalledTimes(2);
    expect(toastText(r)).toBe("Guest export ready.");
    await act(async () => r.unmount());
  });

  test("W-8 the ready toast names anyone left out of the file", async () => {
    mockGetExport.mockResolvedValue({ status: "ready", signedUrl: "https://files.test/guests.csv", omittedPersonCount: 2 });
    const r = await mount(<GuestsRoute />);
    await tapExport(r);
    await advance(1_000);
    expect(toastText(r)).toBe("Guest export ready. 2 guests are not in the file.");
    await act(async () => r.unmount());
  });

  test("W-9 status asks that fail keep the job: the next tap checks the same job, with no second export", async () => {
    mockGetExport.mockRejectedValue(new Error("network"));
    const r = await mount(<GuestsRoute />);
    await tapExport(r);
    await advance(10_000);
    expect(mockGetExport).toHaveBeenCalledTimes(3);
    expect(toastText(r)).toBe("Couldn't check the export. Tap Export to try again.");
    readyAfter(0);
    await tapExport(r);
    await advance(1_000);
    expect(mockRequestExport).toHaveBeenCalledTimes(1);
    expect(mockGetExport).toHaveBeenLastCalledWith("job-1");
    expect(openURL).toHaveBeenCalledTimes(1);
    expect(toastText(r)).toBe("Guest export ready.");
    await act(async () => r.unmount());
  });

  test("W-9b a job the server can no longer be asked about is let go after two failed taps", async () => {
    mockGetExport.mockRejectedValue(new Error("gone"));
    const r = await mount(<GuestsRoute />);
    await tapExport(r);
    await advance(10_000);
    await tapExport(r);
    await advance(10_000);
    expect(mockRequestExport).toHaveBeenCalledTimes(1);
    expect(toastText(r)).toBe("Couldn't check the export. Tap Export to try again.");
    // Third tap: a new export, with a new request id.
    mockRequestExport.mockResolvedValue({ jobId: "job-2" });
    readyAfter(0);
    await tapExport(r);
    await advance(1_000);
    expect(mockRequestExport).toHaveBeenCalledTimes(2);
    expect((mockRequestExport.mock.calls[1][0] as { clientRequestId: string }).clientRequestId).toBe("request-2");
    expect(mockGetExport).toHaveBeenLastCalledWith("job-2");
    expect(openURL).toHaveBeenCalledTimes(1);
    await act(async () => r.unmount());
  });

  test("W-11 a request for a new export that never answers frees Export after 15 s, and the next tap repeats the same request", async () => {
    mockRequestExport.mockImplementationOnce(() => new Promise<Record<string, unknown>>(() => undefined));
    const r = await mount(<GuestsRoute />);
    await tapExport(r);
    await advance(14_000);
    // Still asking: a second tap is told to wait and sends nothing.
    await tapExport(r);
    expect(mockRequestExport).toHaveBeenCalledTimes(1);
    await advance(1_500);
    expect(toastText(r)).toBe("Couldn't prepare the export. Tap Export to try again.");
    expect(mockGetExport).not.toHaveBeenCalled();
    readyAfter(0);
    await tapExport(r);
    await advance(1_000);
    expect(mockRequestExport).toHaveBeenCalledTimes(2);
    const ids = mockRequestExport.mock.calls.map((c) => (c[0] as { clientRequestId: string }).clientRequestId);
    expect(ids).toEqual(["request-1", "request-1"]);
    expect(openURL).toHaveBeenCalledTimes(1);
    await act(async () => r.unmount());
  });

  test("W-12 a request that fails outright is repeated with the same id; a tap for another list gets a new id", async () => {
    mockRequestExport.mockRejectedValueOnce(new Error("offline"));
    const r = await mount(<GuestsRoute />);
    await tapExport(r);
    await advance(500);
    expect(toastText(r)).toBe("Couldn't prepare the export. Tap Export to try again.");
    mockRequestExport.mockRejectedValueOnce(new Error("offline"));
    await tapExport(r);
    await advance(500);
    const roster = r.root.findAll((n) => n.type === "RosterProbe")[0];
    readyAfter(0);
    await act(async () => {
      (roster.props.onExport as (input: unknown) => void)({ ...EXPORT_INPUT, sort: "recent_first" });
    });
    await advance(1_000);
    const ids = mockRequestExport.mock.calls.map((c) => (c[0] as { clientRequestId: string }).clientRequestId);
    expect(ids).toEqual(["request-1", "request-1", "request-2"]);
    expect(openURL).toHaveBeenCalledTimes(1);
    await act(async () => r.unmount());
  });

  test("W-10 opening another screen on top stops the wait; coming back cannot revive it, and the next tap opens the same job", async () => {
    readyAfter(40_000);
    const r = await mount(<GuestsRoute />);
    await tapExport(r);
    await advance(10_000);
    // The host opens an order: the guests page stays mounted and loses focus.
    expect(mockBlur.current).not.toBeNull();
    await act(async () => { mockBlur.current?.(); });
    const asks = mockGetExport.mock.calls.length;
    await advance(60_000);
    expect(openURL).not.toHaveBeenCalled();
    expect(mockGetExport.mock.calls.length).toBeLessThanOrEqual(asks + 1);
    // Back on the page (still the same mount): nothing opens by itself.
    await advance(30_000);
    expect(openURL).not.toHaveBeenCalled();
    // The job was kept: one tap opens the file, with no second export.
    await tapExport(r);
    await advance(1_000);
    expect(mockRequestExport).toHaveBeenCalledTimes(1);
    expect(mockGetExport).toHaveBeenLastCalledWith("job-1");
    expect(openURL).toHaveBeenCalledTimes(1);
    expect(toastText(r)).toBe("Guest export ready.");
    await act(async () => r.unmount());
  });
});
