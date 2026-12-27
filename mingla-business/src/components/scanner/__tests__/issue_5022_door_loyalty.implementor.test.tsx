/* eslint-disable import/first */
// MINGLA-INVARIANT: I-5022-DOOR-NEVER-WAITS | issue #5022 | a loyalty card is asked for only after a check-in's result is on screen; hanging, failing or answering nonsense never delays, blocks or changes a check-in, and shows nothing.
/**
 * #5022 — the guest card at the door, on the real camera screen and the real
 * "Find by name" panel.
 * FAILS ON REVERT: wait for the card before the result, drop the 2 second
 * limit, trust the answer's shape, or ask when a scan failed -> red.
 */
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import examples from "../../../../../packages/loyalty-contract/src/examples.json";

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

interface Found {
  type: unknown;
  props: Record<string, any>;
  children: (Found | string)[];
}
interface Renderer {
  root: { findAll: (match: (node: Found) => boolean) => Found[] };
  unmount: () => void;
}
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  create: (element: React.ReactElement) => Renderer;
  act: (run: () => void | Promise<void>) => Promise<void>;
};
const { act } = TestRenderer;

const mockRpc = jest.fn();
const mockScan = jest.fn();
const mockSearch = jest.fn();
const mockAdmit = jest.fn();
const mockProbe = (name: string) => (props: Record<string, unknown>) =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require("react").createElement(name, props, props.children as React.ReactNode);

jest.mock("../../../services/supabase", () => ({
  supabase: { rpc: (...args: unknown[]) => mockRpc(...args), functions: { invoke: jest.fn() } },
}));
jest.mock("../../../services/scanTicketService", () => ({
  ScanTicketError: class extends Error {},
  scanTicket: (...args: unknown[]) => mockScan(...args),
}));
jest.mock("../../../services/guestListService", () => ({
  searchDoorGuests: (...args: unknown[]) => mockSearch(...args),
  admitTicket: (...args: unknown[]) => mockAdmit(...args),
}));
jest.mock("expo-camera", () => ({
  CameraView: mockProbe("Camera"),
  useCameraPermissions: () => [{ granted: true, canAskAgain: true }, jest.fn()],
}));
jest.mock("expo-haptics", () => ({
  notificationAsync: async () => undefined,
  NotificationFeedbackType: { Success: "s", Warning: "w", Error: "e" },
}));
jest.mock("expo-router", () => ({
  useLocalSearchParams: () => ({ id: "ev-1" }),
  useRouter: () => ({ replace: jest.fn(), back: jest.fn(), canGoBack: () => true }),
}));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock("../../../context/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1" } }) }));
jest.mock("../../../hooks/useManagedEventRoute", () => ({
  useManagedEventRoute: () => ({ event: mockEvent, isLoading: false, replacementEventId: null }),
}));
const mockEvent = { id: "ev-1", brandId: "b1", event_type: "event", timezone: "America/New_York" };
jest.mock("../../../store/scanStore", () => ({
  useScanStore: Object.assign((pick: (s: unknown) => unknown) => pick({ entries: mockNone }), {
    getState: () => ({ recordScan: jest.fn() }),
  }),
}));
const mockNone: unknown[] = [];
jest.mock("../../../lib/netinfoSafe", () => ({ useNetInfoSafe: () => ({ isConnected: true, isInternetReachable: true }) }));
jest.mock("../../../hooks/useEventOrders", () => ({ eventOrdersKeys: { all: ["event-orders"] } }));
jest.mock("../../../components/offering/offeringKind", () => ({
  capitalizeNoun: (word: string) => word,
  offeringKindConfig: () => ({ noun: "event" }),
  offeringKindFromEventType: () => "event",
}));
for (const name of ["Button", "Pill", "Sheet", "EmptyState", "Icon", "IconChrome"]) {
  jest.doMock(`../../ui/${name}`, () => ({ [name]: mockProbe(name) }));
}
jest.mock("../../../wrappers/SmartScrollView", () => ({ ScrollView: mockProbe("ScrollView") }));

const { fetchDoorCard, readDoorCard, sendDoorAction, DOOR_CARD_WAIT_MS } = require("../loyalty/doorLoyaltyService");
const { wentThrough } = require("../loyalty/DoorLoyaltyCard");
const { doorRewardsHeight } = require("../loyalty/doorRewardsHeight");
const { DoorGuestSearchPanel } = require("../DoorGuestSearchSheet");
const Scanner = require("../../../../app/event/[id]/scanner/index").default;

const good = (): any => JSON.parse(JSON.stringify((examples as any).answers.loyalty_door_card));
const answers = (data: unknown) => Promise.resolve({ data, error: null });
const gives = (): unknown[][] => mockRpc.mock.calls.filter(([name]) => name === "loyalty_reward_give");
const doorCalls = (): unknown[][] => mockRpc.mock.calls.filter(([name]) => name === "loyalty_door_card");

let screen: Renderer | undefined;
const started = jest.fn();
/** How far this phone's clock has been moved on: people look before they tap again. */
let later = 0;
const clock = Date.now;
beforeEach(() => {
  later = 0;
  jest.spyOn(Date, "now").mockImplementation(() => clock() + later);
  started.mockClear();
  mockRpc.mockReset();
  mockScan.mockReset();
  mockAdmit.mockReset();
  mockSearch.mockReset().mockResolvedValue({
    orders: [
      {
        orderId: "o-ada", displayName: "Ada O.", maskedEmail: null, isGuestList: false, cameWithName: null, viaLinkLabel: null,
        tickets: ["t1", "t2"].map((ticketId) => ({ ticketId, ticketName: "GA", status: "valid", usedAt: null, eventDateIds: [] })),
      },
    ],
    truncated: false,
  });
});
afterEach(async () => {
  nodeOf = () => null;
  jest.useRealTimers();
  await act(async () => screen?.unmount());
  screen = undefined;
});

const wait = async (ms = 0): Promise<void> => {
  await act(async () => {
    await new Promise((done) => setTimeout(done, ms));
  });
};
const settle = async (): Promise<void> => {
  for (let i = 0; i < 8; i += 1) await wait(2);
};
/** A busy machine takes longer to load the card's code: wait for the words, then fail loudly. */
const shows = async (part: string): Promise<void> => {
  for (let i = 0; i < 400 && !words().includes(part); i += 1) await wait(10);
  expect(words()).toContain(part);
};
const words = (): string => {
  const read = (node: Found | string): string => (typeof node === "string" ? node : node.children.map(read).join(""));
  return screen!.root.findAll((node) => node.type === "Text").map(read).join(" | ").replace(/\u00a0/g, " ");
};
const flat = (node: Found): Record<string, unknown> => Object.assign({}, ...[node.props.style].flat(5).filter(Boolean));
const byId = (id: string): Found[] =>
  screen!.root.findAll((node) => node.props.testID === id && typeof node.type === "string");
const press = async (id: string): Promise<void> => {
  later += 1500;
  // Not awaited: some of these calls never answer.
  await act(async () => void byId(id)[0].props.onPress());
  await settle();
};
const result = (over: object = {}) => ({
  result: "success", ticketId: "t1", orderId: "o-ada", buyerName: "Ada O.", ticketName: "GA", scanId: null,
  nextStartAt: null, lastEndAt: null, eventDateId: null, ...over,
});

/** What a ref holds, for the tests that ask it to scroll. */
let nodeOf: (element: any) => unknown = () => null;
const openCamera = async (): Promise<void> => {
  await act(async () => {
    screen = (TestRenderer as any).create(<Scanner />, { createNodeMock: (element: any) => nodeOf(element) });
  });
};
const scan = async (code: string): Promise<void> => {
  await act(async () => screen!.root.findAll((node) => node.type === "Camera")[0].props.onBarcodeScanned({ data: code }));
  const up = (): boolean => screen!.root.findAll((node) => node.props.accessibilityHint === "Dismisses the scan result").length > 0;
  for (let i = 0; i < 400 && !up(); i += 1) await wait(10);
  await settle();
};
const dismiss = async (): Promise<void> => {
  await act(async () =>
    screen!.root.findAll((node) => node.props.accessibilityHint === "Dismisses the scan result")[0].props.onPress(),
  );
  await wait(300);
};

const BROKEN: [string, () => unknown][] = [
  ["never answers", () => new Promise(() => undefined)],
  ["fails", () => Promise.reject(new Error("down"))],
  ["throws", () => { throw new Error("no client"); }],
  ["refuses", () => answers({ ok: false, code: "off", message: "Loyalty isn’t on for this brand yet." })],
  ["isn't there", () => Promise.resolve({ data: null, error: { code: "PGRST202" } })],
  ["answers nonsense", () => answers({ ok: true, door: { state: 7, rewards: "x" } })],
  ["answers half a card", () => answers({ ok: true, door: { state: "party" } })],
];

describe("the camera", () => {
  it.each(BROKEN)("lets people in one after another when the loyalty call %s", async (_how, call) => {
    mockRpc.mockImplementation(call);
    await openCamera();
    for (const [code, name] of [["a", "Ada O."], ["b", "Tunde B."], ["c", "Jo P."]]) {
      mockScan.mockResolvedValueOnce(result({ ticketId: `t-${code}`, buyerName: name }));
      await scan(code);
      await shows(`${name} checked in`);
      expect(words()).not.toMatch(/Stamp|loyalty|Loyalty/);
      await dismiss();
    }
    expect(mockScan).toHaveBeenCalledTimes(3);
  });

  it("puts the result up before it asks for the card, and never waits for it", async () => {
    let shownWhenAsked = "";
    mockRpc.mockImplementation(() => {
      shownWhenAsked = words();
      return new Promise(() => undefined);
    });
    mockScan.mockResolvedValue(result());
    await openCamera();
    await scan("a");
    expect(shownWhenAsked).toContain("Ada O. checked in");
  });

  it("shows the stamp and the reward, and keeps them up after the result has gone", async () => {
    mockRpc.mockImplementation(() => answers(good()));
    mockScan.mockResolvedValue(result());
    await openCamera();
    await scan("a");
    expect(doorCalls()).toEqual([["loyalty_door_card", { p_event_id: "ev-1", p_ref: "ticket:t1" }]]);
    await dismiss();
    await shows("Stamp 6 of 6");
    expect(words()).toContain("Check ID first");
    // Two lines of their own, so neither can push the other off its edge.
    expect(words()).toContain("Under age? Give this instead: | A free soft drink and snack");
    await press("door-loyalty-close");
    expect(words()).not.toContain("Stamp 6 of 6");
  });

  it("opens the same card for a ticket that was already used", async () => {
    mockRpc.mockImplementation(() => answers(good()));
    mockScan.mockResolvedValue(result({ result: "duplicate" }));
    await openCamera();
    await scan("a");
    await shows("Already checked in");
    await shows("Stamp 6 of 6");
  });

  it("asks nothing for a ticket that wasn't let in, or a scan with no signal, and clears the last card", async () => {
    mockRpc.mockImplementation(() => answers(good()));
    mockScan.mockResolvedValueOnce(result());
    await openCamera();
    await scan("a");
    await dismiss();
    mockScan.mockResolvedValueOnce(result({ result: "void" }));
    await scan("b");
    expect(words()).not.toContain("Stamp 6 of 6");
    await dismiss();
    mockScan.mockResolvedValueOnce(result());
    await scan("a again");
    await shows("Stamp 6 of 6");
    await dismiss();
    mockScan.mockRejectedValueOnce(new Error("offline"));
    await scan("c");
    await shows("Scan failed");
    expect(words()).not.toContain("Stamp 6 of 6");
    expect(doorCalls()).toHaveLength(2);
  });

  it("never shows a slow answer under the next person", async () => {
    let late: (value: unknown) => void = () => undefined;
    mockRpc.mockImplementationOnce(() => new Promise((done) => { late = done; }));
    mockScan.mockResolvedValueOnce(result());
    await openCamera();
    await scan("a");
    await dismiss();
    const next = good();
    next.door.name = "Tunde B.";
    next.door.lines = ["Stamp 2 of 6"];
    mockRpc.mockImplementationOnce(() => answers(next));
    mockScan.mockResolvedValueOnce(result({ ticketId: "t9", buyerName: "Tunde B." }));
    await scan("b");
    late({ data: good(), error: null });
    await settle();
    await shows("Stamp 2 of 6");
    expect(words()).not.toContain("Stamp 6 of 6");
  });
});

describe("the card is always the guest on screen", () => {
  const cardOf = (name: string): any => {
    const card = good();
    Object.assign(card.door, { name, lines: [`Stamp for ${name}`] });
    return card;
  };
  const defer = () => {
    let go: (value: unknown) => void = () => undefined;
    const promise = new Promise((done) => { go = done; });
    return { promise, go };
  };

  it("the last guest's Given goes the moment the next scan starts, and stays gone if that scan fails", async () => {
    mockRpc.mockImplementation(() => answers(cardOf("Ada")));
    await openCamera();
    mockScan.mockResolvedValueOnce(result());
    await scan("a");
    await dismiss();
    await shows("Stamp for Ada");
    const next = defer();
    mockScan.mockImplementationOnce(() => next.promise);
    await act(async () => screen!.root.findAll((node) => node.type === "Camera")[0].props.onBarcodeScanned({ data: "b" }));
    expect(words()).not.toContain("Stamp for Ada");
    expect(byId("door-loyalty-given")).toHaveLength(0);
    next.go(Promise.reject(new Error("offline")));
    await shows("Scan failed");
    expect(words()).not.toContain("Stamp for Ada");
  });

  it("a late answer to Given never lands on the next guest", async () => {
    mockRpc.mockImplementation(() => answers(cardOf("Ada")));
    await openCamera();
    mockScan.mockResolvedValueOnce(result({ ticketId: "late-a" }));
    await scan("a");
    await dismiss();
    await shows("Stamp for Ada");
    const late = defer();
    mockRpc.mockImplementation((name: string) => (name === "loyalty_reward_give" ? late.promise : answers(cardOf("Bo"))));
    await press("door-loyalty-given");
    mockScan.mockResolvedValueOnce(result({ ticketId: "late-b", buyerName: "Bo" }));
    await scan("b");
    await dismiss();
    await shows("Stamp for Bo");
    const adaGiven = cardOf("Ada");
    Object.assign(adaGiven.door.rewards[0], { state: "used", canGive: false, canUndo: true, whyNot: "already_used" });
    late.go({ data: adaGiven, error: null });
    await settle();
    expect(words()).toContain("Stamp for Bo");
    expect(words()).not.toContain("Stamp for Ada");
    expect(byId("door-loyalty-given")[0].props.disabled).toBe(false);
    expect(byId("door-loyalty-undo")).toHaveLength(0);
  });

  it("the same guest again while Given is on its way: the button waits, then shows how it ended", async () => {
    mockRpc.mockImplementation(() => answers(cardOf("Ada")));
    await openCamera();
    mockScan.mockResolvedValue(result({ ticketId: "again" }));
    await scan("a");
    await dismiss();
    await shows("Stamp for Ada");
    const late = defer();
    mockRpc.mockImplementation((name: string) => (name === "loyalty_reward_give" ? late.promise : answers(cardOf("Ada"))));
    await press("door-loyalty-given");
    // A real scan takes a moment, so the first card has gone by the time this one arrives.
    mockScan.mockImplementationOnce(() => new Promise((done) => setTimeout(() => done(result({ ticketId: "again" })), 30)));
    await scan("a once more");
    await dismiss();
    await shows("Stamp for Ada");
    expect(byId("door-loyalty-given")[0].props.disabled).toBe(true);
    await press("door-loyalty-given");
    expect(gives()).toHaveLength(1);
    const used = cardOf("Ada");
    Object.assign(used.door.rewards[0], { state: "used", canGive: false, canUndo: true, whyNot: "already_used" });
    mockRpc.mockImplementation(() => answers(used));
    late.go({ data: used, error: null });
    await settle();
    expect(byId("door-loyalty-given")).toHaveLength(0);
    expect(byId("door-loyalty-undo")[0].props.disabled).toBe(false);
  });

  it("an older look at the same guest never replaces a newer one", async () => {
    await openCamera();
    const looks = [defer(), defer()];
    let at = 0;
    const working = cardOf("Ada");
    Object.assign(working.door, { state: "working", rewards: [] });
    mockRpc.mockImplementationOnce(() => answers(working)).mockImplementation(() => looks[at++].promise);
    mockScan.mockResolvedValueOnce(result({ ticketId: "older" }));
    await scan("a");
    await dismiss();
    await shows("still catching up");
    // Staff look again; before it answers, the card's own second look goes out too.
    // Late enough that both are waiting at once: a look gives up after 2 seconds.
    await wait(2000);
    await press("door-loyalty-again");
    for (let i = 0; i < 500 && at < 2; i += 1) await wait(10);
    expect(at).toBe(2);
    const used = cardOf("Ada");
    Object.assign(used.door.rewards[0], { state: "used", canGive: false, canUndo: true, whyNot: "already_used" });
    looks[1].go({ data: used, error: null });
    await settle();
    expect(byId("door-loyalty-undo")).toHaveLength(1);
    looks[0].go({ data: cardOf("Ada"), error: null });
    await settle();
    expect(byId("door-loyalty-given")).toHaveLength(0);
    expect(byId("door-loyalty-undo")).toHaveLength(1);
  }, 15000);
});

describe("Find by name", () => {
  const openSearch = async (): Promise<void> => {
    await act(async () => {
      screen = TestRenderer.create(
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })}>
          <DoorGuestSearchPanel eventId="ev-1" noun="event" onAdmitStart={started} />
        </QueryClientProvider>,
      );
    });
    await act(async () => byId("door-guest-search-input")[0].props.onChangeText("ada"));
    await wait(350);
    await settle();
  };
  const tap = async (label: RegExp): Promise<void> => {
    const [button] = screen!.root.findAll((node) => node.type === "Button" && label.test(node.props.accessibilityLabel ?? ""));
    await act(async () => button.props.onPress());
    await settle();
  };

  it("admits a group with the loyalty call hanging, and can admit again at once", async () => {
    mockRpc.mockImplementation(() => new Promise(() => undefined));
    mockAdmit.mockResolvedValue(result());
    await openSearch();
    await tap(/^Admit all 2/);
    await shows("Ada O.: 2 checked in");
    expect(doorCalls()).toEqual([["loyalty_door_card", { p_event_id: "ev-1", p_ref: "order:o-ada" }]]);
    await tap(/^Admit Ada O\., GA/);
    expect(mockAdmit).toHaveBeenCalledTimes(3);
  });

  it("shows the card for the one ticket admitted, and nothing when the admit fails", async () => {
    mockRpc.mockImplementation(() => answers(good()));
    mockAdmit.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(result());
    await openSearch();
    await tap(/^Admit Ada O\., GA/);
    expect(doorCalls()).toHaveLength(0);
    await tap(/^Admit Ada O\., GA/);
    expect(doorCalls()[0][1]).toEqual({ p_event_id: "ev-1", p_ref: "ticket:t1" });
    await shows("Stamp 6 of 6");
  });

  // FAILS ON REVERT: a second scroller inside the sheet's own keeps its last button out of reach.
  it("is drawn whole inside the sheet, which does the scrolling", async () => {
    mockRpc.mockImplementation(() => answers(good()));
    mockAdmit.mockResolvedValueOnce(result());
    await openSearch();
    await tap(/^Admit Ada O\., GA/);
    await shows("Stamp 6 of 6");
    expect(byId("door-loyalty-given")).toHaveLength(1);
    expect(byId("door-loyalty-scroll")).toHaveLength(0);
  });

  it("the next admit clears the last card at once and tells the camera to, even when it then fails", async () => {
    mockRpc.mockImplementation(() => answers(good()));
    mockAdmit.mockResolvedValueOnce(result()).mockRejectedValueOnce(new Error("offline"));
    await openSearch();
    await tap(/^Admit Ada O\., GA/);
    await shows("Stamp 6 of 6");
    await tap(/^Admit Ada O\., GA/);
    expect(words()).not.toContain("Stamp 6 of 6");
    expect(byId("door-loyalty-given")).toHaveLength(0);
    expect(started).toHaveBeenCalledTimes(2);
  });

  it("someone already in can have their card opened again, and someone who isn't in can't", async () => {
    const guest = (orderId: string, displayName: string, tickets: [string, string | null][]) => ({
      orderId, displayName, maskedEmail: null, isGuestList: false, cameWithName: null, viaLinkLabel: null,
      tickets: tickets.map(([ticketId, usedAt]) => ({ ticketId, ticketName: "GA", status: usedAt ? "used" : "valid", usedAt, eventDateIds: [] })),
    });
    const at = "2026-12-24T20:00:00Z";
    mockSearch.mockResolvedValue({ truncated: false, orders: [guest("o1", "Ada O.", [["t1", at], ["t2", null]]), guest("o2", "Jo P.", [["t3", null]]), guest("o3", "Tunde B.", [["t4", at], ["t5", at]])] });
    mockRpc.mockImplementation(() => answers(good()));
    await openSearch();
    expect(byId("door-loyalty-open").map((node) => node.props.accessibilityLabel)).toEqual([
      "Open Ada O.’s loyalty card", "Open Tunde B.’s loyalty card",
    ]);
    mockRpc.mockClear();
    await tap(/^Open Ada/);
    await shows("Stamp 6 of 6");
    await tap(/^Open Tunde/);
    expect(doorCalls().map(([, args]) => (args as any).p_ref)).toEqual(["ticket:t1", "order:o3"]);
  });
});

describe("handing it over", () => {
  /** A new guest each time: a call left hanging in one test is still that guest's in the next. */
  let guests = 0;
  const openWith = async (change: (door: any) => void = () => undefined): Promise<void> => {
    const card = good();
    change(card.door);
    mockRpc.mockImplementation(() => answers(card));
    mockScan.mockResolvedValue(result({ ticketId: `hand-${(guests += 1)}` }));
    await openCamera();
    await scan("a");
    await shows(card.door.state === "no_account" ? "Loyalty card" : "Ada O.");
    for (let i = 0; i < 400 && byId(`door-loyalty-${card.door.state}`).length === 0; i += 1) await wait(10);
    mockRpc.mockClear();
  };
  const given = (): any => {
    const card = good();
    Object.assign(card.door.rewards[0], { state: "used", canGive: false, canUndo: true, whyNot: "already_used" });
    return card;
  };

  it("Given, then Undo", async () => {
    await openWith();
    mockRpc.mockImplementation(() => answers(given()));
    await press("door-loyalty-given");
    expect(mockRpc).toHaveBeenCalledWith("loyalty_reward_give", {
      p_event_id: "ev-1", p_reward_id: good().door.rewards[0].rewardId, p_action: "given", p_reason: null,
    });
    expect(byId("door-loyalty-given")).toHaveLength(0);
    mockRpc.mockImplementation(() => answers(good()));
    await press("door-loyalty-undo");
    expect(mockRpc.mock.calls.at(-1)[1].p_action).toBe("undo");
    expect(byId("door-loyalty-given")).toHaveLength(1);
  });

  it("two quick taps send one Given", async () => {
    await openWith();
    mockRpc.mockImplementation(() => new Promise(() => undefined));
    const [button] = byId("door-loyalty-given");
    await act(async () => {
      button.props.onPress();
      button.props.onPress();
    });
    expect(mockRpc).toHaveBeenCalledTimes(1);
  });

  // FAILS ON REVERT: list a given reward last, or take a tap the moment the buttons change.
  it("a fast second tap never gives the next reward, and nothing moves under the finger", async () => {
    const two = (): any => {
      const card = good();
      const [first] = card.door.rewards;
      card.door.rewards = [first, { ...first, rewardId: "50220000-0000-4000-8000-0000000000ff", title: "A free soda" }];
      return card;
    };
    /** The server lists what's been given last. */
    const after = two();
    after.door.rewards.reverse();
    Object.assign(after.door.rewards[1], { state: "used", canGive: false, canUndo: true, whyNot: "already_used" });
    await openWith((door) => Object.assign(door, two().door));
    mockRpc.mockImplementation(() => answers(after));
    const tapNow = async (id: string, at = 0): Promise<void> => {
      await act(async () => void byId(id)[at].props.onPress());
      await settle();
    };
    await tapNow("door-loyalty-given");
    expect(gives()).toHaveLength(1);
    // Still first, now with Undo; the other one is still below it.
    expect(words().indexOf("A free cocktail")).toBeLessThan(words().indexOf("A free soda"));
    expect(byId("door-loyalty-given")).toHaveLength(1);
    // The second tap of a double tap: neither the next reward nor Undo.
    await tapNow("door-loyalty-given");
    await tapNow("door-loyalty-undo");
    expect(gives()).toHaveLength(1);
    // Someone who has looked can give the other one.
    later += 1500;
    await tapNow("door-loyalty-given");
    expect(gives().map(([, args]) => (args as any).p_reward_id)).toEqual([good().door.rewards[0].rewardId, "50220000-0000-4000-8000-0000000000ff"]);
  });

  it("can't give it now sends a reason", async () => {
    await openWith();
    await press("door-loyalty-cant");
    expect(mockRpc).not.toHaveBeenCalled();
    const [reason] = byId("door-loyalty-reason");
    await act(async () => {
      reason.props.onPress();
      reason.props.onPress();
    });
    expect(gives()).toHaveLength(1);
    expect(mockRpc.mock.calls[0][1]).toMatchObject({ p_action: "cant", p_reason: "We’ve run out" });
    // FAILS ON REVERT: go back to the same card with nothing said.
    await settle();
    expect(byId("door-loyalty-not-given")).toHaveLength(1);
    expect(words()).toContain("Not given. They keep the reward.");
    expect(byId("door-loyalty-problem")).toHaveLength(0);
    expect(byId("door-loyalty-cant")).toHaveLength(0);
    expect(byId("door-loyalty-given")).toHaveLength(1);
  });

  // FAILS ON REVERT: offer Given for a reward the next tap refuses, or leave the reason out.
  it.each<[string, object, string]>([
    ["a day off", { whyNot: "blackout" }, "It can’t be used today. It’s one of the days off."],
    ["a paused host", { whyNot: "clock_stopped" }, "Rewards are paused right now. Their card is safe."],
    ["held when the host was paused", { state: "held", heldUntil: "2026-12-24T21:10:00Z", whyNot: "clock_stopped" }, "Rewards are paused right now. Their card is safe."],
    ["another one being handed over", { whyNot: "already_held" }, "It can’t be given right now."],
  ])("a reward that can't be used now says why and has no button: %s", async (_what, reward, says) => {
    await openWith((door) => Object.assign(door.rewards[0], { canGive: false, ...reward }));
    await shows("A free cocktail");
    expect(words()).toContain(says);
    for (const id of ["given", "cant", "age"]) expect(byId(`door-loyalty-${id}`)).toHaveLength(0);
  });

  it.each(["already_used", "not_on_now", "blackout", "expired", "busy", "clock_stopped", "own_card"])(
    "says why in the server's words: %s",
    async (code) => {
      await openWith();
      const message = (examples as any).refusals[code];
      mockRpc.mockImplementation(() => answers({ ok: false, code, message }));
      await press("door-loyalty-given");
      await shows(message);
    },
  );

  const refuseGiving = (code: string, now: unknown): void => {
    const message = (examples as any).refusals[code];
    mockRpc.mockImplementation((name: string) => answers(name === "loyalty_reward_give" ? { ok: false, code, message } : now));
  };

  it("already used elsewhere: looks again and shows it as given", async () => {
    await openWith();
    refuseGiving("already_used", given());
    await press("door-loyalty-given");
    await shows("Already used.");
    expect(doorCalls()).toHaveLength(1);
    for (const id of ["door-loyalty-given", "door-loyalty-cant", "door-loyalty-age"]) expect(byId(id)).toHaveLength(0);
    expect(byId("door-loyalty-undo")).toHaveLength(1);
  });

  it.each<[string, unknown]>([
    ["expired", { ok: true, door: { ...good().door, rewards: [] } }],
    ["not_on_now", good()],
    ["blackout", null],
    ["not_waiting", { ok: true, door: { ...good().door, rewards: [] } }],
  ])("a settled refusal never leaves Given there: %s", async (code, now) => {
    await openWith();
    refuseGiving(code, now);
    await press("door-loyalty-given");
    await shows((examples as any).refusals[code]);
    expect(byId("door-loyalty-given")).toHaveLength(0);
    expect(byId("door-loyalty-cant")).toHaveLength(0);
  });

  // FAILS ON REVERT: keep the card as it was after a refusal.
  it.each(["given", "cant"])("points taken back while it waited: says so and looks again (%s)", async (tap) => {
    await openWith((door) => Object.assign(door.rewards[0], { state: "held", heldUntil: "2026-12-24T20:10:00Z" }));
    const looks = (): number => mockRpc.mock.calls.filter(([name]) => name === "loyalty_door_card").length;
    const before = looks();
    refuseGiving("not_waiting", { ok: true, door: { ...good().door, rewards: [] } });
    await press(`door-loyalty-${tap}`);
    if (tap === "cant") await press("door-loyalty-reason");
    await shows("This reward isn’t waiting any more. Some points were taken back.");
    expect(looks()).toBe(before + 1);
    for (const id of ["given", "cant", "reason", "row"]) expect(byId(`door-loyalty-${id}`)).toHaveLength(0);
  });

  it("a passing problem keeps Given live, and the next tap works", async () => {
    await openWith();
    for (const trouble of [
      () => answers({ ok: false, code: "busy", message: (examples as any).refusals.busy }),
      () => Promise.resolve({ data: null, error: { code: "57014", message: "SERVER WORDS" } }),
    ]) {
      mockRpc.mockImplementation(trouble);
      await press("door-loyalty-given");
      expect(byId("door-loyalty-problem")).toHaveLength(1);
      expect(byId("door-loyalty-given")[0].props.disabled).toBe(false);
    }
    mockRpc.mockImplementation(() => answers(given()));
    await press("door-loyalty-given");
    expect(byId("door-loyalty-problem")).toHaveLength(0);
    expect(byId("door-loyalty-undo")).toHaveLength(1);
  });

  it("two rewards: shows whole rows, or the next one's title and nothing under it", async () => {
    await openWith((door) => door.rewards.push({ ...door.rewards[0], rewardId: "r-2" }));
    const size = async (height: number): Promise<number> => {
      for (const at of [0, 1]) {
        await act(async () => {
          const row = byId("door-loyalty-row")[at];
          (row as any).findAll((node: Found) => node.type === "Text" && node.props.onLayout)[0].props.onLayout({ nativeEvent: { layout: { y: 12, height: 28 } } });
          row.props.onLayout({ nativeEvent: { layout: { y: 0, height } } });
        });
      }
      await act(async () => byId("door-loyalty-rewards")[0].props.onLayout({ nativeEvent: { layout: { y: 80, height } } }));
      return flat(byId("door-loyalty-scroll")[0]).maxHeight as number;
    };
    // The words above the rewards are in the same scroller, so their height and the edge under it are added.
    expect(await size(100)).toBe(80 + 100 + 16 + 100 + 16);
    expect(await size(400)).toBe(80 + 400 + 16 + 40 + 4 + 16);
    expect(doorRewardsHeight([{ height: 700, title: 40 }], 16, 600)).toBe(700);
  });

  // FAILS ON REVERT: only the rewards scroll, and at a large text size the words
  // above them and the buttons under them push each other off the screen.
  it("everything on the card is in one scroller that gives way to the screen", async () => {
    await openWith();
    const [scroller] = byId("door-loyalty-scroll");
    const inside = (id: string): number =>
      (scroller as any).findAll((node: Found) => node.props.testID === id && typeof node.type === "string").length;
    for (const id of ["door-loyalty-close", "door-loyalty-given", "door-loyalty-cant", "door-loyalty-age"]) expect(inside(id)).toBe(1);
    expect((scroller as any).findAll((node: Found) => node !== scroller && node.type === "ScrollView")).toHaveLength(0);
    expect(flat(scroller).flexShrink).toBe(1);
    expect(flat(byId("door-loyalty-party").concat(byId(`door-loyalty-${good().door.state}`))[0])).toMatchObject({ flexShrink: 1, minHeight: 0 });
  });

  it("shows a bar while there is more to read, and never when it all fits", async () => {
    await openWith();
    const measure = async (view: number, all: number): Promise<void> => {
      await act(async () => {
        const [scroller] = byId("door-loyalty-scroll");
        scroller.props.onLayout({ nativeEvent: { layout: { height: view } } });
        scroller.props.onContentSizeChange(300, all);
      });
    };
    await measure(200, 900);
    expect(screen!.root.findAll((node) => node.props.testID === "door-loyalty-more").length).toBeGreaterThan(0);
    await measure(900, 900);
    expect(screen!.root.findAll((node) => node.props.testID === "door-loyalty-more")).toHaveLength(0);
  });

  it("every button's words may wrap, and no line grows past its longest word", async () => {
    await openWith((door) => {
      door.rewards[0].title = "Complimentary refreshments";
    });
    for (const id of ["door-loyalty-given", "door-loyalty-cant"]) expect(byId(id)[0].props.wrapLabel).toBe(true);
    const said = (text: string): any =>
      screen!.root.findAll((node) => node.type === "Text" && node.children.join("").replace(/\u00a0/g, " ") === text)[0];
    const { growthThatFits, wordWidth } = require("@mingla/offering-rendering/wordFit");
    const width = require("react-native").useWindowDimensions().width - 34;
    const title = said("Complimentary refreshments");
    const size = flat(title).fontSize as number;
    expect(title.props.maxFontSizeMultiplier).toBe(growthThatFits("Complimentary refreshments", size, width));
    // The door and the loyalty pages each carry this sum: they always agree.
    const { doorGrowth } = require("../loyalty/DoorLoyaltyCard");
    for (const text of ["Can’t give it now", "Adebayo-Montgomery", "₦10,500.50 off", "", "WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW"]) {
      expect(doorGrowth(text, 16, 300)).toBeCloseTo(growthThatFits(text, 16, 300), 6);
    }
    expect(wordWidth("Complimentary") * size * title.props.maxFontSizeMultiplier).toBeLessThanOrEqual(width + 0.01);
  });

  it("saying why a reward can't be given takes the whole list, and going back brings the rest", async () => {
    await openWith((door) => door.rewards.push({ ...door.rewards[0], rewardId: "r-2", title: "A free dessert" }));
    await act(async () => byId("door-loyalty-cant")[1].props.onPress());
    expect(byId("door-loyalty-row")).toHaveLength(1);
    expect(words()).toContain("A free dessert");
    expect(byId("door-loyalty-reason")).toHaveLength(3);
    await act(async () => screen!.root.findAll((node: Found) => node.props.label === "Go back")[0].props.onPress());
    expect(byId("door-loyalty-row")).toHaveLength(2);
    expect(byId("door-loyalty-reason")).toHaveLength(0);
  });

  // FAILS ON REVERT: start from the reward's name, which can fill a small phone at the largest text.
  it("the choices are brought up when they open", async () => {
    const scrollTo = jest.fn();
    nodeOf = (element) => (element.props.testID === "door-loyalty-scroll" ? { scrollTo } : null);
    await openWith();
    const [scroller] = byId("door-loyalty-scroll");
    await act(async () => {
      scroller.props.onLayout({ nativeEvent: { layout: { height: 300 } } });
      scroller.props.onContentSizeChange(300, 2000);
      byId("door-loyalty-rewards")[0].props.onLayout({ nativeEvent: { layout: { y: 200, height: 900 } } });
    });
    await press("door-loyalty-cant");
    scrollTo.mockClear();
    await act(async () => byId("door-loyalty-why")[0].props.onLayout({ nativeEvent: { layout: { y: 640, height: 40 } } }));
    expect(scrollTo).toHaveBeenLastCalledWith({ y: 840, animated: false });
    // The question grows no larger than its answers, or it fills a small phone by itself.
    const [asks] = (byId("door-loyalty-why")[0] as any).findAll((node: Found) => node.type === "Text");
    expect(asks.props.maxFontSizeMultiplier).toBeLessThanOrEqual(2.2);
    // Where it needs two lines, the second is never one lonely word.
    await act(async () => screen!.root.findAll((node: Found) => node.props.label === "Go back")[0].props.onPress());
    expect(byId("door-loyalty-cant")[0].props.label).toBe("Can’t give\u00a0it\u00a0now");
  });

  it("inside a sheet, the sheet's own scroller brings them up", async () => {
    const DoorLoyaltyCard = require("../loyalty/DoorLoyaltyCard").default;
    const { Platform } = require("react-native");
    const before = Platform.OS;
    Platform.OS = "ios";
    mockRpc.mockImplementation(() => answers(good()));
    const scrollTo = jest.fn();
    const inner = {};
    const sheet = { current: { scrollTo, getInnerViewRef: () => inner } };
    const measureLayout = jest.fn((_to: unknown, done: (x: number, y: number) => void) => done(0, 730));
    await act(async () => {
      screen = (TestRenderer as any).create(
        <DoorLoyaltyCard eventId="e" checkInRef="ticket:t1" look={{}} onClose={jest.fn()} inSheet scroller={sheet} />,
        { createNodeMock: () => ({ measureLayout }) },
      );
    });
    await shows("Check ID first");
    await press("door-loyalty-cant");
    await act(async () => byId("door-loyalty-why")[0].props.onLayout({ nativeEvent: { layout: { y: 640, height: 40 } } }));
    Platform.OS = before;
    expect(measureLayout.mock.calls[0][0]).toBe(inner);
    expect(scrollTo).toHaveBeenLastCalledWith({ y: 730, animated: false });
  });

  describe("nobody answered", () => {
    const lose = (now: () => unknown): void => {
      mockRpc.mockImplementation((name: string) => (name === "loyalty_reward_give" ? Promise.reject(new Error("down")) : now()));
    };
    const giveButtons = ["door-loyalty-given", "door-loyalty-cant", "door-loyalty-undo"];

    it.each<[string, () => unknown]>([
      ["fails", () => Promise.reject(new Error("down"))],
      ["is unreadable", () => answers("x")],
      ["has no code", () => Promise.resolve({ data: null, error: { message: "Network request failed", code: "" } })],
    ])("an answer that %s may have gone through", async (_how, call) => {
      mockRpc.mockImplementation(call);
      const said = await sendDoorAction("e", "r", "given", null, "ticket:x");
      expect(said).toEqual({ door: null, problem: "We didn’t hear back, so that may have gone through.", why: "lost" });
    });

    it("says it may have gone through and offers nothing until it has looked", async () => {
      await openWith();
      lose(() => new Promise(() => undefined));
      await press("door-loyalty-given");
      expect(words()).toContain("that may have gone through");
      for (const id of giveButtons) expect(byId(id)).toHaveLength(0);
      expect(doorCalls()).toHaveLength(1);
    });

    it("it had gone through: says so, and only Undo is there", async () => {
      await openWith();
      lose(() => answers(given()));
      await press("door-loyalty-given");
      await shows("it did go through");
      expect(byId("door-loyalty-given")).toHaveLength(0);
      expect(byId("door-loyalty-undo")).toHaveLength(1);
    });

    it("it hadn't: says so, and Given is back", async () => {
      await openWith();
      lose(() => answers(good()));
      await press("door-loyalty-given");
      await shows("You can try again");
      expect(byId("door-loyalty-given")[0].props.disabled).toBe(false);
    });

    it("a lost \"can't\" on an unchanged reward doesn't claim to know", async () => {
      await openWith();
      lose(() => answers(good()));
      await press("door-loyalty-cant");
      await press("door-loyalty-reason");
      await shows("We didn’t hear back. You can try again.");
      expect(words()).not.toContain("doesn’t look like");
    });

    it("can't look either: Look again is the only way on, and it settles it", async () => {
      await openWith();
      lose(() => Promise.reject(new Error("down")));
      await press("door-loyalty-given");
      for (const id of giveButtons) expect(byId(id)).toHaveLength(0);
      lose(() => answers(given()));
      await press("door-loyalty-again");
      await shows("it did go through");
      expect(byId("door-loyalty-again")).toHaveLength(0);
    });

    it("tells what happened from how the reward is now, not from its words", () => {
      const before = good().door.rewards[0];
      const used = { ...before, state: "used" };
      expect(wentThrough("given", before, used)).toBe(true);
      expect(wentThrough("given", before, undefined)).toBe(false);
      expect(wentThrough("undo", used, before)).toBe(true);
      expect(wentThrough("undo", used, used)).toBe(false);
      expect(wentThrough("cant", before, { ...before })).toBe(false);
      expect(wentThrough("cant", before, { ...before, endsOn: "2027-09-09" })).toBe(true);
    });
  });

  it("your own card, no account, and a card still catching up", async () => {
    await openWith((door) => {
      door.state = "own";
      Object.assign(door.rewards[0], { canGive: false, whyNot: "own_card" });
    });
    await shows("This is your own card.");
    expect(byId("door-loyalty-given")).toHaveLength(0);
    await act(async () => screen!.unmount());
    await openWith((door) => Object.assign(door, { state: "no_account", name: null, lines: [], rewards: [] }));
    await shows("No Mingla account on this ticket");
    await act(async () => screen!.unmount());
    await openWith((door) => Object.assign(door, { state: "working", lines: [], rewards: [] }));
    expect(byId("door-loyalty-again")).toHaveLength(1);
    mockRpc.mockImplementation(() => answers(good()));
    await press("door-loyalty-again");
    await shows("Stamp 6 of 6");
  });
});

describe("the read itself", () => {
  it("gives up after 2 seconds", async () => {
    jest.useFakeTimers();
    mockRpc.mockImplementation(() => new Promise(() => undefined));
    let answer: unknown = "waiting";
    void fetchDoorCard("e", "ticket:1").then((value: unknown) => { answer = value; });
    await jest.advanceTimersByTimeAsync(1999);
    expect(answer).toBe("waiting");
    await jest.advanceTimersByTimeAsync(2);
    expect(answer).toBeNull();
    expect(DOOR_CARD_WAIT_MS).toBe(2000);
  });
  it("drops rewards it can't read and asks for ID when it isn't clear", () => {
    const card = good();
    card.door.rewards = [null, { title: "x" }, { ...card.door.rewards[0], checkId: "yes" }];
    const read = readDoorCard(card);
    expect(read.rewards).toHaveLength(1);
    expect(read.rewards[0].checkId).toBe(true);
    expect(read.rewards[0].endsOn).toBe(good().door.rewards[0].endsOn);
    for (const bad of [null, 1, "x", [], {}, { ok: true }, { ok: true, door: [] }, { ok: true, door: { state: "nothing" } }]) {
      expect(readDoorCard(bad)).toBeNull();
    }
  });
});
