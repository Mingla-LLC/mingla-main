/* eslint-disable import/first */
// MINGLA-INVARIANT: I-5022-HOST-SUMS-FROM-SERVER | issue #5022 | every loyalty number a host sees comes from the database's answer; nothing is saved, stopped or closed before the server has said what it does to people collecting, and always against the version the host was looking at.
/**
 * #5022 — the host's loyalty screens: the card, one program, setting one up,
 * regulars, missing stamps and who came. Real screens, real hooks, real service;
 * the database's answers come from the shared contract's examples.
 * FAILS ON REVERT: save a live program without showing the change, save against
 * a newer version than the one on screen, drop a refusal's words, or show an
 * edit button to someone who can only look -> red.
 */
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import examples from "../../../../../packages/loyalty-contract/src/examples.json";

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

interface Found {
  type: unknown;
  props: Record<string, any>;
  children: (Found | string)[];
  parent?: Found | null;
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

// The dates here are written for 2026, and a date in another year is shown with its year: the clock stays in December.
// Only the date is held; timers run as they are.
beforeAll(() => void jest.useFakeTimers({
  now: new Date("2026-12-24T12:00:00Z"),
  doNotFake: ["hrtime", "nextTick", "performance", "queueMicrotask", "requestAnimationFrame", "cancelAnimationFrame", "requestIdleCallback", "cancelIdleCallback", "setImmediate", "clearImmediate", "setInterval", "clearInterval", "setTimeout", "clearTimeout"],
}));
afterAll(() => void jest.useRealTimers());

const mockRpc = jest.fn();
const mockPush = jest.fn();
const mockReplace = jest.fn();
const mockBack = jest.fn();
let mockParams: Record<string, string> = {};
const mockToast = jest.fn();
const mockProbe = (name: string) => (props: Record<string, unknown>) =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require("react").createElement(name, props, props.children as React.ReactNode);
const mockShown = (name: string) => (props: Record<string, unknown>) =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  props.visible ? require("react").createElement(name, props, props.children as React.ReactNode) : null;

const mockAuth: { isAuthReady: boolean; user: object | null } = { isAuthReady: true, user: { id: "host" } };
jest.mock("../../../context/AuthContext", () => ({ useAuth: () => mockAuth }));
jest.mock("../../../services/supabase", () => ({ supabase: { rpc: (...args: unknown[]) => mockRpc(...args) } }));
const mockOptions = jest.fn();
const mockNavigation = { setOptions: mockOptions };
const mockRouter = { push: mockPush, replace: mockReplace, back: mockBack, canGoBack: () => true };
jest.mock("expo-router", () => ({ useLocalSearchParams: () => mockParams, useRouter: () => mockRouter, useNavigation: () => mockNavigation, useFocusEffect: () => undefined }));
jest.mock("../../../hooks/useResponsiveLayout", () => ({ useResponsiveLayout: () => ({ isWideDesktop: false }) }));
jest.mock("../../programs/useScreenLifecycle", () => ({ useRefreshOnFocus: () => undefined }));
jest.mock("../../programs/ProgramSheet", () => ({ ProgramSheet: mockShown("Sheet") }));
jest.mock("../../ui/SheetScrollLayout", () => ({
  SheetScrollLayout: (props: any) =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("react").createElement("SheetBody", { testID: props.testID }, props.children, props.footer &&
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      require("react").createElement("SheetFooter", null, props.footer)),
}));
jest.mock("../../ui/toastStore", () => ({
  nextToastEntryId: () => 1,
  useToastStore: { getState: () => ({ upsert: mockToast, remove: jest.fn() }) },
}));
jest.mock("../../programs/ProgramKit", () => {
  const probe = mockProbe;
  return {
    Card: probe("Card"),
    FieldError: ({ message }: any) => (message ? probe("Text")({ children: message }) : null),
    ListGroup: probe("ListGroup"),
    ProgramButton: probe("Button"),
    ProgramColumns: ({ primary, support }: any) => [primary, support],
    ProgramEmpty: ({ title, body, action }: any) =>
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      require("react").createElement("Empty", null, probe("Text")({ children: `${title} ${body}` }), action),
    ProgramLoading: ({ label }: any) => probe("Loading")({ testID: "loading", label }),
    ProgramScreen: ({ children, footer, overlay, ...props }: any) =>
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      require("react").createElement("Screen", props, children, footer, overlay),
    SectionLabel: probe("Text"),
    StatusTag: ({ label }: any) => probe("Text")({ children: label }),
    SummaryLine: ({ label, value }: any) => probe("Text")({ children: `${label}: ${value}` }),
  };
});
jest.mock("../../ui/Button", () => ({ Button: mockProbe("Button") }));
jest.mock("../../ui/Input", () => ({ Input: mockProbe("Input") }));
jest.mock("../../ui/Icon", () => ({ Icon: mockProbe("Icon") }));
jest.mock("../../ui/Avatar", () => ({ Avatar: mockProbe("Avatar") }));
jest.mock("../../ui/GlassCard", () => ({ GlassCard: mockProbe("GlassCard") }));
jest.mock("../../ui/DateField", () => ({ DateField: mockProbe("DateField") }));
jest.mock("../../ui/NumberStepper", () => ({ NumberStepper: mockProbe("Stepper") }));
jest.mock("../../ui/Switch", () => ({ Switch: mockProbe("Switch") }));

const screenOf = (name: string): React.ComponentType => require(`../screens/Loyalty${name}Screen`).default;

const ids = { brand: "50220000-0000-4000-8000-000000000001", visits: "50220000-0000-4000-8000-000000000003", holder: "50220000-0000-4000-8000-000000000006", event: "50220000-0000-4000-8000-000000000007" };
const example = (call: string): any => JSON.parse(JSON.stringify((examples as any).answers[call]));
const refusal = (code: string, more: object = {}): any => ({ ok: false, code, message: (examples as any).refusals[code], ...more });

let answers: Record<string, any>;
let screen: Renderer | undefined;
let lastClient: QueryClient | undefined;
beforeEach(() => {
  [mockPush, mockReplace, mockBack, mockToast, mockOptions].forEach((fn) => fn.mockReset());
  mockParams = { id: ids.brand };
  answers = {};
  mockRpc.mockReset().mockImplementation(async (name: string, args: any) => {
    const answer = answers[name] ?? example(name);
    const data = typeof answer === "function" ? await answer(args) : answer;
    return data instanceof Error ? { data: null, error: data } : { data, error: null };
  });
});
afterEach(async () => {
  nodeOf = () => null;
  await act(async () => screen?.unmount());
  screen = undefined;
});

const wait = async (ms = 0): Promise<void> => {
  await act(async () => {
    await new Promise((done) => setTimeout(done, ms));
  });
};
const settle = async (): Promise<void> => {
  for (let i = 0; i < 10; i += 1) await wait(3);
};
const sums = async (): Promise<void> => {
  await wait(430);
  await settle();
};
/** What a ref holds, for the tests that ask it to scroll. */
let nodeOf: (element: any) => unknown = () => null;
async function open(name: string, params: Record<string, string> = {}): Promise<void> {
  mockParams = { id: ids.brand, ...params };
  const Screen = screenOf(name);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } } });
  lastClient = client;
  await act(async () => {
    screen = (TestRenderer as any).create(
      <QueryClientProvider client={client}>
        <Screen />
      </QueryClientProvider>,
      { createNodeMock: (element: any) => nodeOf(element) },
    );
  });
  await settle();
}
const words = (): string => {
  const read = (node: Found | string): string => (typeof node === "string" ? node : node.children.map(read).join(""));
  return screen!.root
    .findAll((node) => node.type === "Text")
    .map(read)
    .join(" | ")
    .replace(/\u00a0/g, " ")
    .replace(/\u2011/g, "-");
};
const byId = (id: string): Found[] =>
  screen!.root.findAll((node) => node.props.testID === id && typeof node.type === "string");
const press = async (id: string, at = 0): Promise<void> => {
  expect(byId(id).length).toBeGreaterThan(at);
  await act(async () => byId(id)[at].props.onPress());
  await settle();
};
const type = async (id: string, text: string): Promise<void> => {
  await act(async () => byId(id)[0].props.onChangeText(text));
};
const sent = (name: string): any[] => mockRpc.mock.calls.filter(([call]) => call === name).map(([, args]) => args);
const withCard = (change: (card: any) => void): void => {
  answers.loyalty_host_card = () => {
    const answer = example("loyalty_host_card");
    change(answer.card);
    return answer;
  };
};

/**
 * A phone reads "grows and shrinks" on the only such child of a row as "starts
 * from nothing": its flexBasis is ignored, and the words are squeezed to a
 * letter a line instead of the row wrapping. A browser wraps, so drawings there
 * can't show it. FAILS ON REVERT: let the words of a wrapping row shrink.
 */
const squeezed = (): string[] =>
  screen!.root
    .findAll((node) => typeof node.type === "string")
    .filter((node) => look(node).flexDirection === "row" && look(node).flexWrap === "wrap")
    .flatMap((node) => {
      const flexible = node.children.filter((child): child is Found => typeof child !== "string" && (look(child).flexGrow > 0 || look(child).flexShrink > 0));
      return flexible.length === 1 && look(flexible[0]).flexGrow > 0 && look(flexible[0]).flexShrink > 0 ? [String(node.props.testID ?? node.type)] : [];
    });
const look = (node: Found): Record<string, any> => Object.assign({}, ...[typeof node.props.style === "function" ? node.props.style({}) : node.props.style].flat(5).filter(Boolean));

describe("rows on a phone", () => {
  it.each<[string, Record<string, string>]>([
    ["Edit", { program: ids.visits }],
    ["Program", { programId: ids.visits }],
    ["Card", {}],
    ["Person", { holderId: ids.holder }],
    ["Regulars", {}],
    ["Came", { eventId: ids.event }],
  ])("%s: a name is never squeezed to make room for what stands beside it", async (name, params) => {
    const native = jest.requireActual("react-native") as typeof import("react-native");
    jest.spyOn(native, "useWindowDimensions").mockReturnValue({ width: 375, height: 667, scale: 2, fontScale: 1 });
    await open(name, params);
    if (name === "Edit") await sums();
    const wraps = screen!.root.findAll((node) => typeof node.type === "string" && look(node).flexWrap === "wrap");
    expect(wraps.length).toBeGreaterThan(0);
    expect(squeezed()).toEqual([]);
  });
});

describe("the card", () => {
  it("keeps what's owed on screen and lists what needs doing", async () => {
    await open("Card");
    const text = words();
    for (const part of ["Lantern Room", "210", "people collecting", "$126", "what they’re worth", "A free cocktail at 6 visits", "$10 off at 200 points", "148 people", "Giving the head start", "25 of 44 so far", "Who came to Wine tasting?", "2 guests say a stamp is missing"]) {
      expect(text).toContain(part);
    }
    expect(text).not.toContain("US$");
    // The preview reads the way a guest sees it: a whole line, on its own.
    expect(text.split(" | ")).toEqual(expect.arrayContaining(["A free cocktail at 6 visits", "$10 off at 200 points"]));
  });

  it.each([["off"], ["not_available"], ["not_allowed"]])("%s says so and offers nothing", async (code) => {
    answers.loyalty_host_card = refusal(code);
    await open("Card");
    expect(words()).toContain((examples as any).refusals[code]);
    expect(byId("loyalty-retry")).toHaveLength(0);
  });

  it("a failed load can be tried again", async () => {
    let down = true;
    answers.loyalty_host_card = () => (down ? new Error("down") : example("loyalty_host_card"));
    await open("Card");
    await wait(1100);
    expect(words()).toContain("This didn’t load");
    down = false;
    await press("loyalty-retry");
    expect(words()).toContain("Lantern Room");
  });

  it("someone who can only look gets no way to change or fix anything", async () => {
    withCard((card) => { card.can = { edit: false, fix: false, see: true }; card.headStart = null; card.headStartPeople = 44; card.programs.pop(); });
    await open("Card");
    expect(byId("loyalty-read-only")).toHaveLength(1);
    for (const id of ["loyalty-add", "loyalty-head-start", "loyalty-who-came", "loyalty-requests"]) expect(byId(id)).toHaveLength(0);
  });

  it("a manager can fix but not change", async () => {
    withCard((card) => { card.can = { edit: false, fix: true, see: true }; });
    await open("Card");
    expect(byId("loyalty-requests").length).toBeGreaterThan(0);
    expect(byId("loyalty-add")).toHaveLength(0);
  });

  it("an empty card starts with one of two programs", async () => {
    withCard((card) => Object.assign(card, { programs: [], people: 0, headStart: null, openRequests: 0, whoCame: [] }));
    await open("Card");
    await press("loyalty-add-points");
    expect(mockPush).toHaveBeenCalledWith(`/brand/${ids.brand}/loyalty/edit?kind=points`);
  });

  it("the head start says who gets it before it's given", async () => {
    withCard((card) => Object.assign(card, { headStart: null, headStartPeople: 44 }));
    answers.loyalty_program_stage = () => {
      const answer = example("loyalty_program_stage");
      answer.preview.headStartPeople = 44;
      return answer;
    };
    await open("Card");
    await press("loyalty-head-start");
    expect(sent("loyalty_program_stage")).toEqual([expect.objectContaining({ p_action: "head_start", p_preview: true })]);
    expect(words()).toContain("44 people who came in the last 6 months will get one visit");
    await press("loyalty-stage-confirm");
    expect(sent("loyalty_program_stage").at(-1)).toMatchObject({ p_action: "head_start", p_preview: false, p_expected: 3 });
  });
});

describe("one program", () => {
  it("closing shows the dates and what it could cost, then closes that version", async () => {
    await open("Program", { programId: ids.visits });
    expect(words()).toContain("There’s no delete. 148 people are collecting.");
    expect(byId("loyalty-delete")).toHaveLength(0);
    await press("loyalty-close");
    const text = words();
    for (const part of ["All 148 are told", "Mar 24, 2027", "Jun 22, 2027", "Could still fill up", "43", "$728"]) expect(text).toContain(part);
    await press("loyalty-stage-confirm");
    expect(sent("loyalty_program_stage").at(-1)).toEqual({ p_program_id: ids.visits, p_action: "close", p_expected: 3, p_preview: false });
    expect(mockToast).toHaveBeenCalled();
  });

  // FAILS ON REVERT: say "is" about a last day that has gone.
  it.each([["2020-01-02", "was"], ["2099-01-02", "is"]])("while closing, the last day to earn %s reads right", async (day, verb) => {
    answers.loyalty_host_card = () => {
      const answer = example("loyalty_host_card");
      Object.assign(answer.card.programs.find((one: any) => one.programId === ids.visits), { stage: "closing", lastEarnOn: day, lastUseOn: "2099-06-02" });
      return answer;
    };
    await open("Program", { programId: ids.visits });
    expect(words()).toContain(`Last day to earn ${verb} Jan 2, ${day.slice(0, 4)}, and last day to use a reward is`);
  });

  it.each(["changed_elsewhere", "wrong_stage", "over_thirty", "stopped_for_refusals"])(
    "a refusal is shown in the server's words and nothing can be confirmed: %s",
    async (code) => {
      answers.loyalty_program_stage = refusal(code);
      await open("Program", { programId: ids.visits });
      await press("loyalty-stop");
      expect(words()).toContain((examples as any).refusals[code]);
      // Someone else's change comes first; anything else is settled, so its button goes.
      if (code === "changed_elsewhere") expect(byId("loyalty-stage-confirm")[0].props.disabled).toBe(true);
      else expect(byId("loyalty-stage-confirm")).toHaveLength(0);
      expect(sent("loyalty_program_stage").every((args) => args.p_preview === true)).toBe(true);
      expect(sent("loyalty_host_card").length).toBeGreaterThan(1);
    },
  );

  it.each<[string, () => unknown]>([
    ["something else was saving", () => refusal("busy")],
    ["the connection dropped", () => new Error("down")],
  ])("%s: the button stays live and asks again before anything is done", async (_why, trouble) => {
    let down = true;
    answers.loyalty_program_stage = () => (down ? trouble() : example("loyalty_program_stage"));
    await open("Program", { programId: ids.visits });
    await press("loyalty-stop");
    await wait(1100);
    await settle();
    expect(byId("loyalty-stage-problem").length).toBeGreaterThan(0);
    expect(byId("loyalty-stage-confirm")[0].props).toMatchObject({ disabled: false, label: "Try again" });
    down = false;
    await press("loyalty-stage-confirm");
    expect(byId("loyalty-stage-problem")).toHaveLength(0);
    expect(sent("loyalty_program_stage").every((args) => args.p_preview === true)).toBe(true);
    // Nothing was changed yet, so nothing may have gone through.
    expect(words()).not.toContain("may have gone through");
    down = true;
    await press("loyalty-stage-confirm");
    expect(sent("loyalty_program_stage").at(-1).p_preview).toBe(false);
    if (_why === "the connection dropped") {
      expect(words()).toContain("We didn’t hear back, so that may have gone through. Check before you try again.");
    } else expect(words()).not.toContain("may have gone through");
    expect(byId("loyalty-stage-confirm")[0].props.disabled).toBe(false);
    down = false;
    await press("loyalty-stage-confirm");
    expect(mockToast).toHaveBeenCalled();
  });

  it("a change the database turned down didn't go through; one nobody answered may have", async () => {
    const service = require("../../../services/loyaltyHostService");
    const visit = { holderId: "h", action: "add", on: "2026-12-01", reason: "x" };
    const changes: [string, () => Promise<unknown>][] = [
      ["loyalty_entry_by_hand", () => service.changeLoyaltyVisit(visit)],
      ["loyalty_attendance", () => service.tickLoyaltyAttendance("e", ["ticket:1"])],
      ["loyalty_request", () => service.answerLoyaltyRequest("r", "added")],
      ["loyalty_program_save", () => service.saveLoyaltyProgram({ brandId: "b", draft: {}, expected: null, preview: false })],
    ];
    for (const [name, run] of changes) {
      answers[name] = new Error("down");
      expect(service.loyaltyProblemWords(await run().catch((error) => error))).toContain("may have gone through");
      answers[name] = Object.assign(new Error("no"), { code: "23514" });
      expect(service.loyaltyProblemWords(await run().catch((error) => error))).toContain("didn’t go through");
    }
    answers.loyalty_people = new Error("down");
    const read = await service.fetchLoyaltyPeople("b", null, null).catch((error: unknown) => error);
    expect(service.loyaltyProblemWords(read)).toContain("Check your connection");
  });

  it("delete only when nobody ever collected, and it goes back to the card", async () => {
    withCard((card) => Object.assign(card.programs[0], { stage: "draft", people: 0, canDelete: true }));
    answers.loyalty_program_stage = (args: any) => ({ ...example("loyalty_program_stage"), program: args.p_preview ? example("loyalty_program_stage").program : null });
    await open("Program", { programId: ids.visits });
    expect(byId("loyalty-start").length).toBeGreaterThan(0);
    await press("loyalty-delete");
    await press("loyalty-stage-confirm");
    expect(mockReplace).toHaveBeenCalledWith(`/brand/${ids.brand}/loyalty`);
  });

  it("a program paused by refusals can't be started by the host", async () => {
    withCard((card) => Object.assign(card.programs[0], { stage: "stopped", stoppedBy: "refusals" }));
    await open("Program", { programId: ids.visits });
    expect(words()).toContain("Contact Mingla to start again");
    expect(byId("loyalty-resume")).toHaveLength(0);
  });

  it("an announced change shows its day", async () => {
    await open("Program", { programId: "50220000-0000-4000-8000-000000000004" });
    expect(words()).toContain("From Mar 25, 2027: $10 off at 250 points.");
  });
});

describe("setting one up", () => {
  const fresh = (change: (card: any) => void = () => undefined): void =>
    withCard((card) => {
      Object.assign(card, { programs: [], usualSpend: { minor: 0, checkIns: 4, enough: false } });
      change(card);
    });
  const addReward = async (): Promise<void> => {
    await press("loyalty-reward-add");
    await type("loyalty-reward-title", "A free cocktail");
    await type("loyalty-reward-worth", "14");
    await press("loyalty-reward-save");
  };

  it("asks the server nothing until the form is whole, then shows only its numbers", async () => {
    fresh();
    await open("Edit", { kind: "visits" });
    await sums();
    expect(sent("loyalty_quote")).toHaveLength(0);
    expect(words()).toContain("Add a reward to see the sums.");
    await addReward();
    await type("loyalty-usual-spend", "48");
    await sums();
    expect(sent("loyalty_quote")).toHaveLength(1);
    expect(sent("loyalty_quote")[0].p_programs[0]).toMatchObject({ usualSpendMinor: 4800, visitsNeeded: null, rewards: [{ title: "A free cocktail", worthMinor: 1400, price: null }] });
    for (const part of ["A free cocktail after 6 visits", "About 2 months", "Visits gives back: About 4.9%", "Whole card gives back: About 9.9%"]) expect(words()).toContain(part);
    await press("loyalty-save");
    expect(sent("loyalty_program_save")[0]).toMatchObject({ p_preview: false });
  });

  it.each([["over_thirty", "gives back more than 30%"], ["too_far", "too many visits away"]])("%s stops the save and says why", async (code, part) => {
    fresh();
    answers.loyalty_quote = () => {
      const { quote } = example("loyalty_quote");
      quote.blocked = code;
      quote.programs[0].tooFar = code === "too_far";
      quote.programs[0].visitsWanted = 15;
      return refusal(code, { quote });
    };
    await open("Edit", { kind: "visits" });
    await addReward();
    await type("loyalty-usual-spend", "48");
    await sums();
    expect(words()).toContain(part);
    if (code === "too_far") expect(words()).toContain("This would take 15 visits");
    expect(byId("loyalty-save")[0].props.disabled).toBe(true);
  });

  // FAILS ON REVERT: suggest a number of visits the host can't pick.
  it.each([[2, "the sums say 3 visits"], [5, "the sums say 5 visits"], [15, null]])("when the sums want %s visits, the suggestion is one the host can use", async (wanted, says) => {
    answers.loyalty_quote = () => {
      const answer = example("loyalty_quote");
      Object.assign(answer.quote.programs[0], { visitsNeeded: 8, visitsWanted: wanted });
      return answer;
    };
    await open("Edit", { program: ids.visits });
    await sums();
    await act(async () => byId("loyalty-visits")[0].props.onChange(9));
    await sums();
    if (says) expect(words()).toContain(says);
    else expect(byId("loyalty-visits-suggested")).toHaveLength(0);
  });

  it("over 15% is a warning, not a stop", async () => {
    fresh();
    answers.loyalty_quote = () => { const answer = example("loyalty_quote"); Object.assign(answer.quote, { warn: true, totalBps: 2100 }); return answer; };
    await open("Edit", { kind: "visits" });
    await addReward();
    await type("loyalty-usual-spend", "48");
    await sums();
    expect(byId("loyalty-sums-warn").length).toBeGreaterThan(0);
    expect(byId("loyalty-save")[0].props.disabled).toBe(false);
  });

  it("alcohol needs something for under-age guests", async () => {
    fresh();
    await open("Edit", { kind: "visits" });
    await press("loyalty-reward-add");
    await type("loyalty-reward-title", "A free cocktail");
    await type("loyalty-reward-worth", "14");
    await act(async () => byId("loyalty-reward-age")[0].props.onValueChange(true));
    await press("loyalty-reward-save");
    expect(words()).toContain("Add what under-age guests get instead.");
    await type("loyalty-reward-swap", "A free soft drink");
    await press("loyalty-reward-save");
    expect(words()).toContain("Check their age");
  });

  it("a measured spend is shown, not asked for, and points say no when nobody pays", async () => {
    await open("Edit", { program: ids.visits });
    expect(words()).toContain("$48 each time they come, from 212 check-ins");
    expect(byId("loyalty-usual-spend")).toHaveLength(0);
    await act(async () => screen!.unmount());
    fresh((card) => { card.usualSpend = { minor: 0, checkIns: 40, enough: true }; });
    await open("Edit", { kind: "points" });
    await sums();
    expect(words()).toContain("Visits works better for free events");
    expect(sent("loyalty_quote").filter((args) => args.p_programs[0].kind === "points")).toHaveLength(0);
  });

  const editDays = async (): Promise<void> => {
    await open("Edit", { program: ids.visits });
    await press("loyalty-reward-days-90");
    await sums();
  };

  it("a live program shows better and worse before anything is saved", async () => {
    await editDays();
    await press("loyalty-save");
    expect(sent("loyalty_program_save").map((args) => args.p_preview)).toEqual([true]);
    expect(words()).toContain("Better, so it starts today");
    expect(words()).toContain("Worse, so only new rounds get it");
    await press("loyalty-change-save");
    expect(sent("loyalty_program_save").at(-1)).toMatchObject({ p_preview: false, p_expected: 3 });
  });

  it("someone else saved first: shows their words, then starts from their version", async () => {
    let version = 3;
    withCard((card) => { card.programs[0].lockVersion = version; card.programs[0].deal.rewardDays = version === 3 ? 60 : 180; });
    answers.loyalty_program_save = () => { version = 4; return refusal("changed_elsewhere"); };
    await editDays();
    await press("loyalty-save");
    expect(words()).toContain("Someone else saved first.");
    expect(byId("loyalty-save")[0].props.disabled).toBe(true);
    expect(sent("loyalty_program_save")[0].p_expected).toBe(3);
    expect(words()).toContain("What you changed here will be lost.");
    expect(byId("loyalty-see-latest")[0].props.label).toBe("Load the latest version");
    await press("loyalty-see-latest");
    await press("loyalty-reward-days-365");
    await sums();
    await press("loyalty-save");
    expect(sent("loyalty_program_save").at(-1).p_expected).toBe(4);
  });

  it.each<[string, () => unknown]>([["busy", () => refusal("busy")], ["no connection", () => new Error("down")]])(
    "a passing problem never blocks the save: %s",
    async (_why, trouble) => {
      let down = false;
      answers.loyalty_quote = () => (down ? trouble() : example("loyalty_quote"));
      answers.loyalty_program_save = () => (down ? trouble() : example("loyalty_program_save"));
      await open("Edit", { program: ids.visits });
      down = true;
      await press("loyalty-reward-days-90");
      await sums();
      await wait(1100);
      await settle();
      expect(byId("loyalty-save")[0].props).toMatchObject({ disabled: false, label: "Try again" });
      down = false;
      await press("loyalty-save");
      expect(sent("loyalty_program_save")).toHaveLength(0);
      down = true;
      await press("loyalty-save");
      expect(byId("loyalty-save-problem").length).toBeGreaterThan(0);
      // At the largest text the problem scrolls by itself: it never covers the page and its way back.
      const [pinned] = screen!.root.findAll((node) => node.type === "ScrollView" && node.props.testID === "loyalty-pinned-note");
      expect((pinned as any).findAll((node: Found) => node.props.testID === "loyalty-save-problem").length).toBeGreaterThan(0);
      let holds = pinned as Found;
      while (look(holds).maxHeight === undefined) holds = holds.parent!;
      expect(look(holds).maxHeight).toBeLessThanOrEqual(require("react-native").useWindowDimensions().height * 0.4 + 1);
      expect(byId("loyalty-save")[0].props.disabled).toBe(false);
      down = false;
      await press("loyalty-save");
      down = true;
      await press("loyalty-change-save");
      expect(byId("loyalty-change-save")[0].props.disabled).toBe(false);
    },
  );

  it("someone saves while the change is being checked: only their version can be opened", async () => {
    answers.loyalty_program_save = (args: any) => (args.p_preview ? example("loyalty_program_save") : refusal("changed_elsewhere"));
    await editDays();
    await press("loyalty-save");
    await press("loyalty-change-save");
    expect(byId("loyalty-change-save")).toHaveLength(0);
    // The change that can't be saved any more goes, so the way on is all there is to read.
    expect(words()).toContain("Someone else saved first | Load the latest version to see their change. What you changed here will be lost.");
    expect(words()).not.toContain("Better, so it starts today");
    await press("loyalty-change-latest");
    expect(byId("loyalty-change-latest")).toHaveLength(0);
  });

  // FAILS ON REVERT: leave it to an iPhone's own bar, which hides, or leave a new problem above what's on screen.
  it("the change shows there is more below, and a problem with it is read from the top", async () => {
    const scrollTo = jest.fn();
    nodeOf = (element) => (element.props.testID === "loyalty-change-sheet-scroll" ? { scrollTo } : null);
    answers.loyalty_program_save = (args: any) => (args.p_preview ? example("loyalty_program_save") : refusal("busy"));
    await editDays();
    await press("loyalty-save");
    const measure = async (view: number, all: number): Promise<void> => {
      await act(async () => {
        const [scroller] = byId("loyalty-change-sheet-scroll");
        scroller.props.onLayout({ nativeEvent: { layout: { height: view } } });
        scroller.props.onContentSizeChange(300, all);
      });
    };
    const bar = (): number => screen!.root.findAll((node) => node.props.testID === "loyalty-change-sheet-scroll-more").length;
    await measure(200, 900);
    expect(bar()).toBeGreaterThan(0);
    await measure(900, 900);
    expect(bar()).toBe(0);
    scrollTo.mockClear();
    await press("loyalty-change-save");
    expect(scrollTo).toHaveBeenLastCalledWith({ y: 0, animated: false });
  });

  // FAILS ON REVERT: start again from the card this page already had, which can be the one from before their save.
  it("their version is read again before it is loaded, and a failed read says so and can be tried again", async () => {
    let version = 3;
    let late: "old" | "down" | "new" = "old";
    answers.loyalty_host_card = () => {
      if (late === "down") return new Error("down");
      const answer = example("loyalty_host_card");
      answer.card.programs[0].lockVersion = late === "new" ? version : 3;
      return answer;
    };
    answers.loyalty_program_save = () => { version = 9; return refusal("changed_elsewhere"); };
    await editDays();
    await press("loyalty-save");
    late = "down";
    await press("loyalty-see-latest");
    await wait(1100);
    await settle();
    expect(words()).toContain("Check your connection and try again.");
    late = "new";
    await press("loyalty-see-latest");
    await press("loyalty-reward-days-365");
    await sums();
    await press("loyalty-save");
    expect(sent("loyalty_program_save").at(-1).p_expected).toBe(9);
  });

  it("a program that started closing meanwhile can't be saved again", async () => {
    let closing = false;
    withCard((card) => { if (closing) card.programs[0].stage = "closing"; });
    answers.loyalty_program_save = () => { closing = true; return refusal("wrong_stage"); };
    await editDays();
    await press("loyalty-save");
    expect(words()).toContain("This program is closing, so it can’t be changed.");
    expect(byId("loyalty-save")).toHaveLength(0);
  });

  it("points that get worse name the day it starts", async () => {
    answers.loyalty_program_save = () => ({ ...example("loyalty_program_save"), better: [], worse: ["$10 off costs 250 points instead of 200"], worseStartsOn: "2027-03-24" });
    await open("Edit", { program: "50220000-0000-4000-8000-000000000004" });
    await press("loyalty-reward-days-90");
    await sums();
    await press("loyalty-save");
    expect(words()).toContain("Worse, so it waits until Mar 24, 2027");
  });

  it("people who can only look can't open the form", async () => {
    withCard((card) => { card.can.edit = false; });
    await open("Edit", { program: ids.visits });
    expect(words()).toContain("Only owners and admins can change the programs.");
    expect(byId("loyalty-save")).toHaveLength(0);
  });
});

describe("above 30%, and a start that's refused", () => {
  // FAILS ON REVERT: hide why a card is past 30%, promise something the server
  // refuses, or leave a refused start with nothing to press but Go back -> red.
  const POINTS = "50220000-0000-4000-8000-000000000004";
  const past = (change: (card: any) => void = () => undefined): void =>
    withCard((card) => { card.totalBackBps = 3420; card.programs[0].backBps = 2920; change(card); });
  const draft = (card: any): void => { Object.assign(card.programs[0], { stage: "draft", people: 0, canDelete: true }); };

  it.each([["Card", {}], ["Program", { programId: ids.visits }]])("%s says why, that guests keep theirs, and what can be done", async (name, params) => {
    past();
    await open(name as string, params as Record<string, string>);
    expect(words()).toContain("Your whole card gives back about 34.2% of sales. The limit is 30%, so no change can push it higher.");
    await press("loyalty-over-thirty-open");
    const text = words();
    for (const part of ["the best deal anyone still has, including older deals and programs that are closing", "They keep what they were promised.", "Edit Visits to give back less.", "Edit Points to give back less. Everyone moves to the new deal after 90 days.", "Stop new people", "Close a program.", "Until you’re under 30%, you can’t start another program, and no change can push it higher."]) {
      expect(text).toContain(part);
    }
    expect(text).not.toContain("stops counting by itself");
    await press("loyalty-over-thirty-close");
    expect(byId("loyalty-over-thirty-sheet")).toHaveLength(0);
  });

  it.each<[string, (card: any) => void, boolean]>([
    ["a Visits reward could still come back", () => undefined, true],
    ["nobody was ever given one", (card) => { card.rewardsGiven = 0; }, false],
    ["only Points is running", (card) => { card.programs = card.programs.filter((program: any) => program.kind === "points"); }, false],
    ["Visits is closed", (card) => { card.programs[0].stage = "closed"; }, false],
  ])("a used reward that still counts is explained only when it can be: %s", async (_when, change, said) => {
    past(change);
    await open("Card");
    await press("loyalty-over-thirty-open");
    expect(words().includes("A reward someone has used can still count for a while, in case it has to be given back. That’s usually 7 days. If they say they never got it, it’s 30 days from then.")).toBe(said);
  });

  it("says nothing at 30% or under, and never calls a card past it 30%", async () => {
    withCard((card) => { card.totalBackBps = 3000; });
    await open("Card");
    expect(byId("loyalty-over-thirty")).toHaveLength(0);
    await act(async () => screen!.unmount());
    withCard((card) => { card.totalBackBps = 3001; });
    await open("Card");
    expect(words()).toContain("gives back just over 30% of sales");
  });

  it("only offers what this person, and this card, can really do", async () => {
    past((card) => { card.can.edit = false; });
    await open("Card");
    await press("loyalty-over-thirty-open");
    expect(words()).toContain("Owners and admins can change the programs.");
    expect(words()).not.toContain("Edit Visits");
    await act(async () => screen!.unmount());
    past((card) => { card.programs[0].stage = "closing"; card.programs[1].stage = "closed"; });
    await open("Card");
    await press("loyalty-over-thirty-open");
    expect(words()).toContain("stops counting by itself after its last day to earn");
    for (const part of ["Edit Visits", "Edit Points", "Stop new people", "Close a program"]) expect(words()).not.toContain(part);
    await act(async () => screen!.unmount());
    past((card) => { card.on = false; });
    await open("Card");
    await press("loyalty-over-thirty-open");
    expect(words()).not.toContain("Edit Visits");
    expect(words()).toContain("Close a program.");
  });

  it("a program's own number says what it counts, even one set up as free, but not once it's closed", async () => {
    withCard((card) => { Object.assign(card.programs[0], { usualSpendMinor: 0, backBps: 2920 }); });
    await open("Program", { programId: ids.visits });
    expect(words()).toContain("Gives back | Counts the best deal any guest still has | About 29.2%");
    await act(async () => screen!.unmount());
    past((card) => { card.programs[0].stage = "closed"; });
    await open("Program", { programId: ids.visits });
    expect(words()).not.toContain("Gives back");
    expect(byId("loyalty-over-thirty")).toHaveLength(0);
  });

  it.each([
    ["not_free", ids.visits, "Edit it to say what people usually spend, then start it."],
    ["too_far", POINTS, "Edit it to add a smaller reward or give back more, then start it."],
    ["over_thirty", ids.visits, "Edit it to give back less, then start it."],
    ["too_many_rewards", POINTS, "Edit it to keep some of the ones you have, or start it later."],
  ])("start refused with %s says what to change and opens the form", async (code, programId, part) => {
    withCard((card) => { card.programs.forEach((program: any) => Object.assign(program, { stage: "draft", people: 0, canDelete: true })); });
    answers.loyalty_program_stage = refusal(code);
    await open("Program", { programId });
    await press("loyalty-start");
    expect(sent("loyalty_program_stage")).toEqual([expect.objectContaining({ p_action: "start", p_preview: true })]);
    expect(words()).toContain(part);
    expect(byId("loyalty-stage-confirm")).toHaveLength(0);
    // Two taps in the same instant open the form once.
    const { onPress } = byId("loyalty-stage-edit")[0].props;
    mockPush.mockClear();
    await act(async () => { onPress(); onPress(); });
    await settle();
    expect(mockPush.mock.calls).toEqual([[`/brand/${ids.brand}/loyalty/edit?program=${programId}`]]);
    expect(byId("loyalty-stage-start")).toHaveLength(0);
  });

  it("while the card is past 30%, only a start waits: the server never refuses taking new people or keeping going for that", async () => {
    answers.loyalty_program_stage = refusal("over_thirty");
    const server = (examples as any).refusals.over_thirty as string;
    const cases: [string, (card: any) => void, string][] = [
      ["loyalty-start", draft, "Your card gives back about 34.2%. A new program has to wait until that’s under 30%, and has to fit under it too. It comes down as older deals run out, or when you give back less."],
      ["loyalty-resume", (card) => { Object.assign(card.programs[0], { stage: "stopped", stoppedBy: "host" }); }, server],
      ["loyalty-keep", (card) => { Object.assign(card.programs[0], { stage: "closing", lastEarnOn: "2999-01-01", lastUseOn: "2999-04-01" }); }, server],
    ];
    for (const [button, change, part] of cases) {
      past(change);
      await open("Program", { programId: ids.visits });
      await press(button);
      expect(words()).toContain(part);
      expect(byId("loyalty-stage-edit")).toHaveLength(0);
      await act(async () => screen!.unmount());
    }
  });

  const quoted = (change: (quote: any) => void, code?: string): void => {
    answers.loyalty_quote = () => {
      const answer = example("loyalty_quote");
      change(answer.quote);
      return code ? refusal(code, { quote: answer.quote }) : answer;
    };
  };
  const editNow = async (): Promise<void> => {
    await open("Edit", { program: ids.visits });
    await press("loyalty-reward-days-90");
    await sums();
  };

  it("a save past 30% that adds nothing can go ahead, and says why it's allowed", async () => {
    past();
    quoted((quote) => Object.assign(quote, { beforeBps: 3420, totalBps: 3420, warn: true }));
    await editNow();
    expect(words()).toContain("A change can still be saved, as long as it doesn’t add to that.");
    expect(words()).toContain("The whole card counts the best deal any guest still has.");
    expect(byId("loyalty-save")[0].props.disabled).toBe(false);
  });

  it.each([
    ["it was past 30% already", { beforeBps: 3420, totalBps: 3600 }, "Your card already gives back about 34.2%, and the limit is 30%. This change would add to that."],
    ["past 30% already, and so is this deal by itself", { beforeBps: 3420, totalBps: 3600, mine: 3600 }, "Your card already gives back about 34.2%, and the limit is 30%. This change would add to that."],
    ["the whole card would go past it", { beforeBps: 1000, totalBps: 3300 }, "This change would bring your whole card to about 33%. That counts everything on the card, deals guests still have and rewards used lately."],
  ])("a refused change says what is really over: %s", async (_why, { mine, ...total }: { beforeBps: number; totalBps: number; mine?: number }, part) => {
    quoted((quote) => { Object.assign(quote, total); if (mine) quote.programs[0].backBps = mine; }, "over_thirty");
    await editNow();
    expect(words()).toContain(part);
    expect(words()).toContain("Give back less to save it.");
    expect(words()).not.toContain((examples as any).refusals.over_thirty);
  });

  it("a deal that is over 30% by itself keeps the server's words, and a new program is told what it waits for", async () => {
    quoted((quote) => { quote.programs[0].backBps = 3500; quote.totalBps = 4000; }, "over_thirty");
    await editNow();
    expect(words()).toContain((examples as any).refusals.over_thirty);
    await act(async () => screen!.unmount());
    past(draft);
    quoted((quote) => Object.assign(quote, { beforeBps: 3420, totalBps: 3900 }), "over_thirty");
    await editNow();
    expect(words()).toContain("A new program has to wait until that’s under 30%, and has to fit under it too. It comes down as older deals run out, or when you give back less.");
  });

  // Points: rewards used on it never count, whether or not Visits is on the card.
  const pointsOnly = (card: any): void => { card.programs = card.programs.filter((program: any) => program.kind === "points"); };
  it.each([
    ["Visits is running and rewards were used", () => undefined, true],
    ["nobody was ever given one", (card: any) => { card.rewardsGiven = 0; }, false],
    ["the card is points only", pointsOnly, false],
  ])("used rewards are part of the reason only when they can count: %s", async (_when, change: (card: any) => void, said) => {
    const ending = `It comes down as older deals run out${said ? " and used rewards stop counting" : ""}, or when you give back less.`;
    const points = (card: any): any => card.programs.find((program: any) => program.kind === "points");
    past((card) => { change(card); Object.assign(points(card), { stage: "draft", people: 0, canDelete: true }); });
    answers.loyalty_program_stage = refusal("over_thirty");
    await open("Program", { programId: POINTS });
    await press("loyalty-start");
    expect(words()).toContain(`has to fit under it too. ${ending}`);
    await act(async () => screen!.unmount());

    withCard(change);
    quoted((quote) => {
      Object.assign(quote, { beforeBps: 1000, totalBps: 3300 });
      if (!quote.programs.some((row: any) => row.kind === "points")) quote.programs[0].kind = "points";
    }, "over_thirty");
    await open("Edit", { program: POINTS });
    await press("loyalty-reward-days-90");
    await sums();
    expect(words()).toContain(said
      ? "That counts everything on the card, deals guests still have and rewards used lately."
      : "That counts everything on the card and deals guests still have.");
  });

  it("a free program after people paid: one tap asks what they spend", async () => {
    withCard((card) => {
      draft(card);
      card.programs[0].usualSpendMinor = 0;
      card.usualSpend = { minor: 900, checkIns: 4, enough: false };
    });
    answers.loyalty_quote = (args: any) => (args.p_programs[0].freeEvents ? refusal("not_free") : example("loyalty_quote"));
    await open("Edit", { program: ids.visits });
    await sums();
    expect(words()).toContain("Say what people usually spend instead.");
    await press("loyalty-not-free");
    expect(words()).toContain("Add what people usually spend to see the sums.");
    await type("loyalty-usual-spend", "9");
    await sums();
    expect(sent("loyalty_quote").at(-1).p_programs[0]).toMatchObject({ freeEvents: false, usualSpendMinor: 900 });
    expect(byId("loyalty-save")[0].props.disabled).toBe(false);
  });

  it("too many swapped rewards is refused in plain words, and the form stays open", async () => {
    answers.loyalty_program_save = refusal("too_many_rewards");
    await open("Edit", { program: POINTS });
    await press("loyalty-reward-days-90");
    await sums();
    await press("loyalty-save");
    expect(words()).toContain("You’ve swapped rewards too many times in 90 days. Keep some of the ones you have, or try again later.");
    expect(sent("loyalty_program_save").every((args) => args.p_preview)).toBe(true);
    expect(byId("loyalty-save")).toHaveLength(1);
  });
});

describe("people", () => {
  it("searches and loads more pages", async () => {
    answers.loyalty_people = (args: any) => ({ ...example("loyalty_people"), person: null, next: args.p_after ? null : "after-1" });
    await open("Regulars");
    expect(words()).toContain("Ada Okafor");
    await press("loyalty-people-more");
    expect(sent("loyalty_people").at(-1)).toMatchObject({ p_after: "after-1" });
    expect(byId("loyalty-people-more")).toHaveLength(0);
    await type("loyalty-people-search", "  Tun ");
    await wait(320);
    await settle();
    expect(sent("loyalty_people").at(-1)).toMatchObject({ p_search: "Tun" });
  });

  it("adds a visit by hand only with a day and a reason", async () => {
    await open("Person", { holderId: ids.holder });
    for (const part of ["9 visits · first came in March", "Round 2 · 3 visits to go", "Added by hand by Kemi Adeyemi", "“Scanner was down”"]) expect(words()).toContain(part);
    await press("loyalty-visit-add");
    await press("loyalty-visit-save");
    expect(words()).toContain("Add a reason first.");
    expect(sent("loyalty_entry_by_hand")).toHaveLength(0);
    await act(async () => byId("loyalty-visit-day")[0].props.onChangeValue("2026-12-14"));
    await type("loyalty-visit-reason", "Scanner was down");
    answers.loyalty_entry_by_hand = refusal("day_taken");
    await press("loyalty-visit-save");
    expect(words()).toContain("That day already has a stamp.");
    delete answers.loyalty_entry_by_hand;
    await press("loyalty-visit-save");
    expect(sent("loyalty_entry_by_hand").at(-1)).toEqual({ p_holder_id: ids.holder, p_action: "add", p_on: "2026-12-14", p_reason: "Scanner was down" });
  });

  // FAILS ON REVERT: offer Add a visit while the host is paused, or print the server's words for a guest.
  it.each<[string, () => void]>([
    ["the card says so", () => {
      answers.loyalty_host_card = () => { const card = example("loyalty_host_card"); card.card.paused = true; return card; };
    }],
    ["only a reward says so", () => {
      answers.loyalty_people = () => {
        const answer = example("loyalty_people");
        answer.person.rewards = [{ ...answer.person.rewards[0], state: "ready", canUse: false, reason: "clock_stopped" }];
        return answer;
      };
    }],
  ])("a paused host can't add or take off a visit, and reads why: %s", async (_how, pause) => {
    pause();
    await open("Person", { holderId: ids.holder });
    expect(byId("loyalty-visit-add")).toHaveLength(0);
    expect(words()).toContain("Your loyalty card is paused, so visits can’t be added or taken off right now. Everyone keeps what they have.");
    expect(byId("loyalty-visit-2026-12-14").every((row) => !row.props.onPress)).toBe(true);
  });

  it("a pause that starts while a visit is being added says so in the host's words, with nothing left to press", async () => {
    answers.loyalty_entry_by_hand = refusal("clock_stopped");
    await open("Person", { holderId: ids.holder });
    await press("loyalty-visit-add");
    await act(async () => byId("loyalty-visit-day")[0].props.onChangeValue("2026-12-14"));
    await type("loyalty-visit-reason", "Scanner was down");
    await press("loyalty-visit-save");
    expect(words()).toContain("Your loyalty card is paused, so this can’t be done right now. Everyone keeps what they have.");
    expect(words()).not.toContain((examples as any).refusals.clock_stopped);
    expect(byId("loyalty-visit-save")).toHaveLength(0);
  });

  it("takes a visit off from the history", async () => {
    await open("Person", { holderId: ids.holder });
    await press("loyalty-visit-2026-12-14");
    await type("loyalty-visit-reason", "Checked in by mistake");
    await press("loyalty-visit-save");
    expect(sent("loyalty_entry_by_hand")[0]).toMatchObject({ p_action: "remove", p_on: "2026-12-14" });
  });

  it("a stamp someone else answered moves to Answered, and says so", async () => {
    let done = false;
    answers.loyalty_request = (args: any) => {
      if (args.p_action === "answer") { done = true; return refusal("already_answered"); }
      const answer = example("loyalty_request");
      if (done) answer.requests[0].answer = "added";
      return answer;
    };
    await open("Requests");
    await press("loyalty-request-add");
    expect(sent("loyalty_request").find((args) => args.p_action === "answer")).toMatchObject({ p_answer: "added" });
    expect(words()).toContain((examples as any).refusals.already_answered);
    expect(words()).toContain("Answered");
    expect(byId("loyalty-request-add")).toHaveLength(0);
  });

  it.each([["already_answered", 0, 0], ["day_taken", 0, 1], ["busy", 1, 1]])(
    "after %s only the answers that can still work are offered",
    async (code, add, notFound) => {
      answers.loyalty_request = (args: any) => (args.p_action === "answer" ? refusal(code) : example("loyalty_request"));
      await open("Requests");
      await press("loyalty-request-add");
      expect(words()).toContain((examples as any).refusals[code]);
      expect(byId("loyalty-request-add")).toHaveLength(add);
      expect(byId("loyalty-request-not-found")).toHaveLength(notFound);
      for (const button of byId("loyalty-request-add")) expect(button.props.disabled).toBe(false);
    },
  );

  it.each([["nothing_that_day", 0], ["busy", 1]])("taking a visit off: %s", async (code, buttons) => {
    answers.loyalty_entry_by_hand = refusal(code);
    await open("Person", { holderId: ids.holder });
    await press("loyalty-visit-2026-12-14");
    await type("loyalty-visit-reason", "Checked in by mistake");
    await press("loyalty-visit-save");
    expect(words()).toContain((examples as any).refusals[code]);
    expect(byId("loyalty-visit-save")).toHaveLength(buttons);
    for (const button of byId("loyalty-visit-save")) expect(button.props.disabled).toBe(false);
  });

  it.each([["too_late", 0], ["busy", 1]])("ticking who came: %s", async (code, buttons) => {
    let over = false;
    answers.loyalty_attendance = (args: any) => {
      if (args.p_refs) { over = true; return refusal(code); }
      return over && code === "too_late" ? refusal(code) : example("loyalty_attendance");
    };
    await open("Came", { eventId: ids.event });
    const ref = example("loyalty_attendance").attendance.guests.find((guest: any) => guest.canStamp && !guest.stamped).ref;
    await press(`loyalty-came-${ref}`);
    await press("loyalty-came-save");
    expect(words()).toContain((examples as any).refusals[code]);
    expect(byId("loyalty-came-save")).toHaveLength(buttons);
    for (const button of byId("loyalty-came-save")) expect(button.props.disabled).toBe(false);
  });

  // FAILS ON REVERT: offer the ticks while the host is paused, or leave the pause unsaid.
  it("while paused, Who came shows who was there, says why nobody can be ticked, and offers nothing to press", async () => {
    const guest = example("loyalty_attendance").attendance.guests.find((one: any) => one.canStamp && !one.stamped);
    // What the server really answers during a pause: nobody can be ticked, and nobody "counts" (W-PAUSED in issue_5022_loyalty_messages).
    answers.loyalty_attendance = () => {
      const answer = example("loyalty_attendance");
      answer.attendance.paused = true;
      answer.attendance.guests = [
        { ...guest, canStamp: false, whyNot: "does_not_count" },
        { ...guest, ref: "guest:old", name: "Ben Older", canStamp: false, whyNot: undefined },
        { ...guest, ref: "guest:team", name: "Cyd Team", canStamp: false, whyNot: "team" },
        { ...guest, ref: "guest:done", name: "Dee Done", canStamp: false, stamped: true, whyNot: null },
      ];
      return answer;
    };
    await open("Came", { eventId: ids.event });
    expect(words()).toContain("Ben Older");
    expect(words()).not.toContain("doesn’t count");
    expect(words()).toContain("Nothing to do for 2 people");
    expect(words()).toContain("Team members don’t collect");
    expect(words()).toContain("Ticked, and it counted");
    expect(words()).toContain("Your loyalty card is paused, so visits can’t be added or taken off right now. Everyone keeps what they have.");
    expect(words()).toContain(guest.name);
    expect(words()).not.toContain("Tick who came");
    for (const id of ["loyalty-came-save", "loyalty-came-all", "loyalty-came-done", `loyalty-came-${guest.ref}`]) expect(byId(id)).toHaveLength(0);
  });

  it("a pause that starts while ticking is said, whether or not the server's list can say it", async () => {
    let over = false;
    answers.loyalty_attendance = (args: any) => {
      if (args.p_refs) { over = true; return refusal("clock_stopped"); }
      const answer = example("loyalty_attendance");
      if (over) delete answer.attendance.paused;
      return answer;
    };
    await open("Came", { eventId: ids.event });
    await press(`loyalty-came-${example("loyalty_attendance").attendance.guests.find((one: any) => one.canStamp && !one.stamped).ref}`);
    await press("loyalty-came-save");
    expect(words()).toContain("Your loyalty card is paused, so visits can’t be added or taken off right now.");
    expect(byId("loyalty-came-save")).toHaveLength(0);
    expect(words()).not.toContain((examples as any).refusals.clock_stopped);
  });

  it.each([[true, true, true, false], [true, false, true, false], [false, false, false, true], [false, true, false, false]])(
    "the loyalty page with paused %s and on %s",
    async (paused, on, saysPaused, saysOff) => {
      answers.loyalty_host_card = () => { const card = example("loyalty_host_card"); Object.assign(card.card, { paused, on }); return card; };
      await open("Card");
      // A live program doesn't say Live under a note that says everything is paused.
      expect(words().includes("Live")).toBe(!paused);
      expect(words().includes("Paused")).toBe(paused);
      expect(words().includes("Your loyalty card is paused, so nothing can be earned or used right now. Everyone keeps what they have.")).toBe(saysPaused);
      // "Guests can still use what they've earned" isn't true while it's paused.
      expect(words().includes("Loyalty is switched off for this brand.")).toBe(saysOff);
    },
  );

  it("ticks who came, and only who was picked", async () => {
    answers.loyalty_attendance = (args: any) => {
      const answer = example("loyalty_attendance");
      const [ada] = answer.attendance.guests;
      answer.attendance.guests = [ada, { ...ada, ref: "rsvp:2", name: "Tunde Bello" }, { ...ada, ref: "rsvp:3", name: "Jo Park", canStamp: false }];
      answer.attendance.added = args.p_refs?.length ?? 0;
      return answer;
    };
    await open("Came", { eventId: ids.event });
    expect(byId("loyalty-came-save")[0].props.disabled).toBe(true);
    await press("loyalty-came-rsvp:2");
    await press("loyalty-came-save");
    expect(sent("loyalty_attendance").find((args) => args.p_refs)?.p_refs).toEqual(["rsvp:2"]);
    expect(mockToast.mock.calls.at(-1)?.[0].message).toBe("1 visit added.");
  });
});

describe("what the phone check found", () => {
  // FAILS ON REVERT: work a day out from the moment beside it. Here the two are
  // days apart, so no clock this runs on can make them agree.
  it("a reward's days are the ones the server names", async () => {
    answers.loyalty_people = () => {
      const answer = example("loyalty_people");
      const [reward] = answer.person.rewards;
      const moments = { usedAt: "2026-11-01T12:00:00Z", expiresAt: "2027-01-01T12:00:00Z" };
      answer.person.rewardsReady = 1;
      answer.person.rewards = [
        { ...reward, ...moments, rewardId: "a", state: "used", usedOn: "2026-11-20" },
        { ...reward, ...moments, rewardId: "b", state: "ready", canUse: true, usedOn: null, usedAt: null, endsOn: "2027-01-10" },
      ];
      return answer;
    };
    await open("Person", { holderId: ids.holder });
    expect(words()).toContain("Given Nov 20");
    expect(words()).toContain("Ready until Jan 10, 2027");
  });
  // FAILS ON REVERT: "Ready until" for a reward the guest's own phone says can't be used now.
  it.each([
    [2, ["Ready until Jan 10, 2027", "Ready until Jan 20, 2027"]],
    [1, ["Good until Jan 10, 2027", "Good until Jan 20, 2027"]],
    [0, ["Can’t be used right now. Good until Jan 10, 2027", "Can’t be used right now. Good until Jan 20, 2027"]],
  ])("a reward is called ready only when the server counts it as usable now: %s of 2", async (rewardsReady, says) => {
    answers.loyalty_people = () => {
      const answer = example("loyalty_people");
      const { canUse: _use, reason: _why, nextOn: _next, ...older } = answer.person.rewards[0];
      const reward = { ...older, state: "ready", usedOn: null, usedAt: null };
      answer.person.rewardsReady = rewardsReady;
      answer.person.rewards = [
        { ...reward, rewardId: "a", endsOn: "2027-01-10" },
        { ...reward, rewardId: "b", endsOn: "2027-01-20" },
        { ...reward, rewardId: "c", state: "held" },
      ];
      return answer;
    };
    await open("Person", { holderId: ids.holder });
    for (const line of says) expect(words()).toContain(line);
    expect(words()).toContain("Using it now");
    if (rewardsReady < 2) expect(words()).not.toContain("Ready");
  });
  // FAILS ON REVERT: one line for every reward, or "Ready" beside one that Use would refuse.
  it("each reward on a card says its own reason", async () => {
    const rows: [object, string][] = [
      [{ canUse: true }, "Ready until Jan 10, 2027"],
      [{ reason: "blackout", nextOn: "2026-12-25" }, "They can use it from Dec 25. Good until Jan 10, 2027"],
      [{ reason: "blackout" }, "It can’t be used today. It’s one of the days off."],
      [{ reason: "already_held" }, "They’re using another reward right now. Good until Jan 10, 2027"],
      [{ reason: "clock_stopped" }, "Rewards are paused right now. Their card is safe."],
      [{ reason: null }, "Can’t be used right now. Good until Jan 10, 2027"],
      [{ reason: "from_a_newer_server" }, "Can’t be used right now. Good until Jan 10, 2027"],
      [{ state: "held" }, "Using it now"],
      [{ state: "used", usedOn: "2026-11-20" }, "Given Nov 20"],
      [{ state: "expired" }, "Ended"],
    ];
    answers.loyalty_people = () => {
      const answer = example("loyalty_people");
      const reward = { ...answer.person.rewards[0], state: "ready", canUse: false, reason: null, nextOn: null, usedOn: null, usedAt: null, endsOn: "2027-01-10" };
      // The count disagrees on purpose: each reward's own answer decides.
      answer.person.rewardsReady = 9;
      answer.person.rewards = rows.map(([change], index) => ({ ...reward, rewardId: `r${index}`, title: `Reward ${index}`, ...change }));
      return answer;
    };
    await open("Person", { holderId: ids.holder });
    const shown = rows.map((_row, index) => {
      const row = screen!.root.findAll((node) => node.props.title === `Reward ${index}` && node.props.detail !== undefined)[0];
      return row.props.detail.replace(/\u00a0/g, " ");
    });
    expect(shown).toEqual(rows.map(([, says]) => says));
    for (const [, says] of rows) expect(words()).toContain(says);
    expect(words().split("Ready")).toHaveLength(2);
  });
  it("the last day to tick who came is the one the server names", async () => {
    answers.loyalty_attendance = () => {
      const answer = example("loyalty_attendance");
      Object.assign(answer.attendance, { closesOn: "2026-12-21", closesAt: "2026-12-29T12:00:00Z" });
      return answer;
    };
    await open("Came", { eventId: ids.event });
    expect(words()).toContain("Tick who came by Dec 21 and their stamps land.");
  });

  const { unsavedWork } = require("../../../hooks/useUnsavedChangesGuard");
  const never = () => new Promise(() => undefined);
  // FAILS ON REVERT: drop the guard, or leave the edge swipe on while there's something to lose.
  it("leaving the form asks first, however they leave, and only while there's something to lose", async () => {
    await open("Edit", { program: ids.visits });
    await sums();
    expect(unsavedWork.screens).toBe(0);
    expect(mockOptions).not.toHaveBeenCalled();
    await act(async () => byId("loyalty-giveback-exact")[0].props.onChange(4));
    // A reload and a brand switch are held by the shared guard, the swipe by the screen itself.
    expect(unsavedWork.screens).toBe(1);
    expect(mockOptions).toHaveBeenLastCalledWith({ gestureEnabled: false });
    const page = screen!.root.findAll((node) => node.type === "Screen")[0];
    await act(async () => page.props.onBack());
    expect(mockBack).not.toHaveBeenCalled();
    // Its words scroll and its buttons don't, each on its own line: a small phone at the largest text reaches both.
    const [asks] = byId("loyalty-leave") as any[];
    const scrolls = asks.findAll((node: Found) => node.type === "ScrollView");
    expect(scrolls.length).toBeGreaterThan(0);
    const inside = (id: string): number => scrolls.flatMap((one: any) => one.findAll((node: Found) => node.props.testID === id)).length;
    for (const id of ["loyalty-leave-confirm", "loyalty-leave-stay"]) {
      expect(byId(id)[0].props).toMatchObject({ wrapLabel: true, fullWidth: true });
      expect(inside(id)).toBe(0);
    }
    await press("loyalty-leave-stay");
    expect(byId("loyalty-leave")).toHaveLength(0);
    expect(mockBack).not.toHaveBeenCalled();
    await act(async () => page.props.onBack());
    await press("loyalty-leave-confirm");
    expect(mockBack).toHaveBeenCalledTimes(1);
    await act(async () => screen!.unmount());
    screen = undefined;
    expect(unsavedWork.screens).toBe(0);
    expect(mockOptions).toHaveBeenLastCalledWith({ gestureEnabled: true });
  });

  // FAILS ON REVERT: compare the form letter by letter, or keep a cleared number cleared.
  it("a value changed and changed back is nothing to save, and leaving doesn't ask", async () => {
    const saved = example("loyalty_host_card").card.programs[0];
    const flip = (id: string, there: unknown, back: unknown, how = "onChange") => async (): Promise<void> => {
      for (const value of [there, back]) await act(async () => byId(id)[0].props[how](value));
    };
    const worth = async (to: string): Promise<void> => {
      await press("loyalty-reward-0");
      await type("loyalty-reward-worth", to);
      await press("loyalty-reward-save");
    };
    const ways: [string, () => Promise<void>][] = [
      ["giveback", flip("loyalty-giveback-exact", 4, saved.givebackBps / 100)],
      ["free events", flip("loyalty-free-events", true, false, "onValueChange")],
      ["reward days", async () => { await press("loyalty-reward-days-90"); await press(`loyalty-reward-days-${saved.deal.rewardDays}`); }],
      ["worth", async () => { await worth("20"); await worth(String(saved.deal.rewards[0].worthMinor / 100)); }],
    ];
    for (const [what, thereAndBack] of ways) {
      withCard((card) => { card.usualSpend = { minor: 0, checkIns: 4, enough: false }; });
      await open("Edit", { program: ids.visits });
      await sums();
      await thereAndBack();
      expect([what, unsavedWork.screens]).toEqual([what, 0]);
      const page = screen!.root.findAll((node) => node.type === "Screen")[0];
      await act(async () => page.props.onBack());
      expect([what, mockBack.mock.calls.length]).toEqual([what, 1]);
      mockBack.mockReset();
      await act(async () => screen!.unmount());
      screen = undefined;
    }
  });

  it("the order things were picked in is not a change, and a new value still is", () => {
    const { formOf, sameForm } = require("../loyaltyDraft");
    const form = formOf(example("loyalty_host_card").card.programs[0], example("loyalty_host_card").card, "2026-12-24");
    const picked = (eventIds: string[]): object => ({ ...form, counts: { all: false, eventIds, ticketTypeIds: [] } });
    expect(sameForm(picked(["a", "b"]), picked(["b", "a"]))).toBe(true);
    expect(sameForm(picked(["a", "b"]), picked(["a"]))).toBe(false);
    expect(sameForm(form, { ...form, rewardDays: 90 })).toBe(false);
  });

  // FAILS ON REVERT: one note for the whole list, or a reason of its own for a word this version doesn't know.
  it("who came: each guest's own reason, and one general line for everything else", async () => {
    const general = "This visit doesn’t count on their card";
    const reasons: [unknown, string][] = [
      ["no_account", "No Mingla account on this one"],
      ["own", "This one is yours, so you can’t tick it"],
      ["not_yet", "Their date hasn’t started yet"],
      ["team", "Team members don’t collect"],
      ["before_start", "This was before your program started"],
      ["does_not_count", general],
      ["something_new", general],
      ["constructor", general],
      [null, general],
      [undefined, general],
    ];
    answers.loyalty_attendance = () => {
      const answer = example("loyalty_attendance");
      const [ada] = answer.attendance.guests;
      answer.attendance.guests = [
        ...reasons.map(([whyNot], index) => ({ ...ada, ref: `rsvp:${index}`, name: `Guest ${index}`, canStamp: false, whyNot })),
        { ...ada, ref: "rsvp:in", name: "Tunde Bello", canStamp: false, checkedIn: true, whyNot: "no_account" },
        { ...ada, ref: "rsvp:done", name: "Jo Park", canStamp: false, stamped: true, whyNot: null },
      ];
      return answer;
    };
    await open("Came", { eventId: ids.event });
    const detail = (name: string): string =>
      screen!.root.findAll((node) => node.props.title === name && typeof node.props.detail === "string")[0].props.detail;
    expect(reasons.map((_, index) => detail(`Guest ${index}`))).toEqual(reasons.map(([, says]) => says));
    expect(detail("Tunde Bello")).toBe("Checked in. No Mingla account on this one");
    expect(detail("Jo Park")).toBe("Ticked, and it counted");
    expect(words()).not.toContain("A stamp needs a Mingla account");
    expect(general).not.toMatch(/block|account|refund|privacy/i);
  });

  // FAILS ON REVERT: say the usual words for the code instead of the ones that came with it.
  it.each([
    "The last day to earn was Dec 24, so a later visit can’t be added.",
    "The last day to earn was Dec 24. A visit up to then can be added for 30 days after the visit.",
  ])("a visit added too late says exactly what the server says: %s", async (message) => {
    answers.loyalty_entry_by_hand = refusal("too_late", { message });
    await open("Person", { holderId: ids.holder });
    await press("loyalty-visit-add");
    await act(async () => byId("loyalty-visit-day")[0].props.onChangeValue("2026-12-14"));
    await type("loyalty-visit-reason", "Scanner was down");
    await press("loyalty-visit-save");
    expect(words()).toContain(message);
    expect(words()).not.toContain((examples as any).refusals.too_late);
    // Another day can still work.
    expect(byId("loyalty-visit-save")[0].props.disabled).toBe(false);
    await act(async () => screen!.unmount());

    answers.loyalty_request = (args: any) => (args.p_action === "answer" ? refusal("too_late", { message }) : example("loyalty_request"));
    await open("Requests");
    await press("loyalty-request-add");
    expect(words()).toContain(message);
    expect(words()).not.toContain((examples as any).refusals.too_late);
    expect(byId("loyalty-request-add")).toHaveLength(0);
    expect(byId("loyalty-request-not-found")).toHaveLength(1);
  });

  // FAILS ON REVERT: "Not found" for a question nobody answered.
  it("a question the program's end closed isn't called not found", async () => {
    answers.loyalty_request = () => {
      const answer = example("loyalty_request");
      const [ask] = answer.requests;
      answer.requests = [
        { ...ask, requestId: "a", answer: "not_found", endedByClosing: true },
        { ...ask, requestId: "b", answer: "not_found" },
      ];
      return answer;
    };
    await open("Requests");
    expect(words().split("Program ended")).toHaveLength(2);
    expect(words().split("Not found")).toHaveLength(2);
  });

  describe("large text and a small phone", () => {
    const native = require("react-native");
    let phone: jest.SpyInstance | undefined;
    const on = (width: number, height: number, fontScale: number): void => {
      phone = jest.spyOn(native, "useWindowDimensions").mockReturnValue({ width, height, fontScale, scale: 3 });
    };
    afterEach(() => phone?.mockRestore());
    const inFooter = (id: string): boolean =>
      screen!.root.findAll((node) => node.type === "SheetFooter").some((node) =>
        (node as any).findAll((one: Found) => one.props.testID === id).length > 0);

    // FAILS ON REVERT: pin the buttons above the keyboard, where they and the
    // keyboard leave no room for the box being typed in.
    it("a sheet with a box to type in keeps room for it: its buttons scroll when the screen is short or the text large", async () => {
      withCard((card) => { card.programs.pop(); });
      for (const [width, height, fontScale, pinned] of [
        [402, 874, 1, true], [402, 874, 1.353, false], [402, 874, 3.571, false], [375, 667, 3.571, false],
      ] as const) {
        on(width, height, fontScale);
        await open("Edit", { program: ids.visits });
        await press("loyalty-reward-0");
        expect([fontScale, height, inFooter("loyalty-reward-save")]).toEqual([fontScale, height, pinned]);
        expect(byId("loyalty-reward-save")).toHaveLength(1);
        await act(async () => screen!.unmount());
        screen = undefined;
      }
    });

    it("what's typed stays inside its box, and its hint is never cut", async () => {
      const { wordWidth } = require("@mingla/offering-rendering/wordFit");
      for (const [width, height] of [[375, 667], [402, 874]]) {
        on(width, height, 3.571);
        await open("Regulars");
        const { maxFontSizeMultiplier: most, placeholder } = byId("loyalty-people-search")[0].props;
        // 48 tall, words 15 high at their usual size.
        expect(most).toBeLessThanOrEqual(2.3);
        expect(wordWidth(placeholder) * 15 * most).toBeLessThanOrEqual(width - 32 - 30 - 26);
        await act(async () => screen!.unmount());
        screen = undefined;
      }
    });

    it("the brand's name on the card never breaks inside a word", async () => {
      const { wordWidth } = require("@mingla/offering-rendering/wordFit");
      on(375, 667, 3.571);
      withCard((card) => { card.brandName = "Harmattan Club"; });
      await open("Card");
      const [name] = screen!.root.findAll((node) => node.type === "Text" && node.children.join("") === "Harmattan Club");
      const size = Object.assign({}, ...[name.props.style].flat(5)).fontSize;
      expect(name.props.maxFontSizeMultiplier).toBeLessThan(3.571);
      expect(wordWidth("Harmattan") * size * name.props.maxFontSizeMultiplier).toBeLessThanOrEqual(375 - 32 - 40);
    });

    // FAILS ON REVERT: let rows grow without a limit, or keep a value beside the words: "Montgomery" and "Rewards" broke inside the word.
    it.each([[375, 667], [402, 874]])("a row never breaks a word, and its value drops under the words: %s wide", async (width, height) => {
      const { wordWidth } = require("@mingla/offering-rendering/wordFit");
      const flat = (style: any): any => Object.assign({}, ...[style].flat(5));
      on(width, height, 3.571);
      const seen = new Set<string>();
      for (const [name, params] of [["Regulars", undefined], ["Program", { programId: ids.visits }]] as const) {
        await open(name, params as any);
        for (const text of screen!.root.findAll((node) => node.type === "Text" && [15, 16].includes(flat(node.props.style).fontSize) && node.props.maxFontSizeMultiplier > 0)) {
          const spell = (node: any): string => (typeof node === "string" ? node : node.children.map(spell).join(""));
          const says = spell(text);
          const drawn = flat(text.props.style).fontSize * Math.min(3.571, text.props.maxFontSizeMultiplier);
          for (const word of says.split(/[\s-]/)) expect(wordWidth(word) * drawn).toBeLessThanOrEqual(width - 64);
          // Its words have the whole line: whatever was beside them is underneath.
          const words = screen!.root.findAll((node) => node.type === "View" && flat(node.props.style).alignSelf === "stretch" && flat(node.props.style).flexBasis === "auto" && (node as any).findAll((one: any) => one === text).length > 0).pop();
          if (words) seen.add(says);
        }
        await act(async () => screen!.unmount());
        screen = undefined;
      }
      expect([...seen]).toEqual(expect.arrayContaining(["Rewards last"]));
      expect([...seen].some((says) => says.includes("Montgomery") || says.includes("Okafor"))).toBe(true);
    });

    // FAILS ON REVERT: hold a reason to one line, or let its words grow past the row.
    it.each([[375, 667], [402, 874]])("a guest's reason is never cut at the largest text: %s wide", async (width, height) => {
      const { wordWidth } = require("@mingla/offering-rendering/wordFit");
      on(width, height, 3.571);
      answers.loyalty_attendance = () => {
        const answer = example("loyalty_attendance");
        const [ada] = answer.attendance.guests;
        answer.attendance.guests = ["no_account", "own", "not_yet", "team", "before_start", "does_not_count"].map((whyNot, index) =>
          ({ ...ada, ref: `rsvp:${index}`, canStamp: false, checkedIn: true, whyNot }));
        return answer;
      };
      await open("Came", { eventId: ids.event });
      const spell = (node: any): string => (typeof node === "string" ? node : node.children.map(spell).join(""));
      const lines = screen!.root.findAll((node) => node.type === "Text" && spell(node).startsWith("Checked"));
      expect(lines).toHaveLength(6);
      for (const line of lines) {
        expect(line.props.numberOfLines).toBeUndefined();
        const drawn = Object.assign({}, ...[line.props.style].flat(5)).fontSize * Math.min(3.571, line.props.maxFontSizeMultiplier);
        for (const word of spell(line).split(/\s/)) expect(wordWidth(word) * drawn).toBeLessThanOrEqual(width - 64);
      }
    });

    it("the percent goes under its label, and a day with its year can wrap", async () => {
      const { loyaltyDay } = require("../loyaltyWords");
      expect(loyaltyDay("2027-03-24", "2026-12-01")).toBe("Mar\u00a024,\u00a02027");
      const scale = jest.spyOn(native.PixelRatio, "getFontScale").mockReturnValue(3.571);
      expect(loyaltyDay("2027-03-24", "2026-12-01")).toBe("Mar\u00a024, 2027");
      scale.mockRestore();
      for (const [fontScale, stacked] of [[1, undefined], [3.571, true]] as const) {
        on(402, 874, fontScale);
        await open("Edit", { program: ids.visits });
        expect(byId("loyalty-giveback-exact")[0].props.stacked).toBe(stacked);
        await act(async () => screen!.unmount());
        screen = undefined;
      }
    });
  });

  // FAILS ON REVERT: only ask again after a save, and wait for the slow answer.
  it.each<[string, string, (card: any) => void, string]>([
    ["start", "loyalty-start", (card) => { card.programs[0].stage = "draft"; }, "live"],
    ["close", "loyalty-close", () => undefined, "closing"],
  ])("the new state shows at once on a slow server: %s", async (_what, button, change, stage) => {
    withCard(change);
    await open("Program", { programId: ids.visits });
    answers.loyalty_program_stage = () => {
      const answer = example("loyalty_program_stage");
      answer.program.stage = stage;
      return answer;
    };
    answers.loyalty_host_card = never;
    expect(byId(button)).toHaveLength(1);
    await press(button);
    if (byId("loyalty-stage-confirm").length > 0) await press("loyalty-stage-confirm");
    expect(sent("loyalty_program_stage").some((args) => args.p_preview === false)).toBe(true);
    expect(byId(button)).toHaveLength(0);
  });

  it("a saved change is on the card at once, and the form doesn't blink away under it", async () => {
    answers.loyalty_program_save = (args: any) => ({ ...example("loyalty_program_save"), saved: !args.p_preview });
    // A program set up for the first time: once it's on the card, this form's own link says "already there".
    withCard((card) => { card.programs = card.programs.slice(1); });
    await open("Edit", { kind: "visits" });
    await press("loyalty-reward-add");
    await type("loyalty-reward-title", "A free cocktail");
    await type("loyalty-reward-worth", "14");
    await press("loyalty-reward-save");
    await sums();
    answers.loyalty_host_card = never;
    await press("loyalty-save");
    if (byId("loyalty-change-save").length > 0) await press("loyalty-change-save");
    expect(mockReplace).toHaveBeenCalledTimes(1);
    expect(byId("loyalty-edit-closed")).toHaveLength(0);
    // The page it goes to finds it already there.
    expect(lastClient!.getQueryData<any>(["loyalty-host", ids.brand, "card"])).toMatchObject({
      programs: expect.arrayContaining([expect.objectContaining({ programId: ids.visits })]),
    });
  });

  // FAILS ON REVERT: show the spinner for every read, which pushes the page down.
  it.each<[string, Record<string, string>, string]>([
    ["Program", { programId: ids.visits }, "loyalty_host_card"],
    ["Person", { holderId: ids.holder }, "loyalty_people"],
    ["Regulars", {}, "loyalty_people"],
    ["Requests", {}, "loyalty_request"],
    ["Came", { eventId: ids.event }, "loyalty_attendance"],
  ])("only a pull shows the spinner: %s", async (name, params, call) => {
    await open(name, params);
    const page = (): Record<string, any> => screen!.root.findAll((node) => node.type === "Screen")[0].props;
    expect(sent(call).length).toBeGreaterThan(0);
    expect(page().refreshing).toBe(false);
    answers[call] = never;
    await act(async () => {
      void lastClient!.invalidateQueries();
    });
    await settle();
    expect(lastClient!.isFetching()).toBeGreaterThan(0);
    expect(page().refreshing).toBe(false);
    await act(async () => page().onRefresh());
    expect(page().refreshing).toBe(true);
  });

  it("one of something is said as one", async () => {
    withCard((card) => Object.assign(card, { people: 1, rewardsGiven: 1, rewardsOwed: 1 }));
    await open("Card");
    const text = words();
    for (const part of ["person collecting", "reward given", "reward you owe", "what it’s worth"]) expect(text).toContain(part);
    for (const part of ["people collecting |", "rewards given", "rewards you owe", "what they’re worth"]) expect(text).not.toContain(part);
  });
});

describe("one tap, one call", () => {
  // React hears about a tap only when it next draws, so both taps meet the same screen.
  const twice = async (id: string): Promise<void> => {
    const [button] = byId(id);
    await act(async () => {
      button.props.onPress();
      button.props.onPress();
    });
    await settle();
  };
  const ways: [string, string, string, () => Promise<void>, (args: any) => boolean][] = [
    ["adding a visit", "loyalty-visit-save", "loyalty_entry_by_hand", async () => {
      await open("Person", { holderId: ids.holder });
      await press("loyalty-visit-add");
      await act(async () => byId("loyalty-visit-day")[0].props.onChangeValue("2026-12-14"));
      await type("loyalty-visit-reason", "Scanner was down");
    }, () => true],
    ["answering a missing stamp", "loyalty-request-add", "loyalty_request", () => open("Requests"), (args) => args.p_action === "answer"],
    ["ticking who came", "loyalty-came-save", "loyalty_attendance", async () => {
      await open("Came", { eventId: ids.event });
      const ref = example("loyalty_attendance").attendance.guests.find((guest: any) => guest.canStamp && !guest.stamped).ref;
      await press(`loyalty-came-${ref}`);
    }, (args) => Boolean(args.p_refs)],
  ];
  it.each(ways)("two taps in the same instant: %s", async (_what, button, call, ready, wrote) => {
    await ready();
    await twice(button);
    expect(sent(call).filter(wrote)).toHaveLength(1);
  });
  it.each(ways)("after a failure the next tap still sends: %s", async (_what, button, call, ready, wrote) => {
    await ready();
    const before = answers[call];
    answers[call] = (args: any) => (wrote(args) ? refusal("busy") : (before ?? example(call)));
    await press(button);
    await press(button);
    expect(sent(call).filter(wrote)).toHaveLength(2);
  });
  it("two answers for two people in the same instant: only the first goes", async () => {
    answers.loyalty_request = (args: any) => {
      const answer = example("loyalty_request");
      if (args.p_action !== "answer") answer.requests.push({ ...answer.requests[0], requestId: "50220000-0000-4000-8000-0000000000aa", name: "Tunde Bello" });
      return answer;
    };
    await open("Requests");
    const [first, second] = byId("loyalty-request-add");
    await act(async () => {
      first.props.onPress();
      second.props.onPress();
    });
    await settle();
    expect(sent("loyalty_request").filter((args) => args.p_action === "answer")).toHaveLength(1);
  });
  it("every host write goes through the same guard", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const source: string = require("fs").readFileSync(require("path").join(__dirname, "../../../hooks/useLoyaltyHost.ts"), "utf8");
    expect(source.match(/\buseMutation[<(]/g)).toHaveLength(1);
    expect(source.match(/return useWrite\(/g)).toHaveLength(5);
  });
});

describe("words", () => {
  const { dealLine, keepLastWords, loyaltyDay, percent } = require("../loyaltyWords");
  it("no scrap is left alone, and a long name can still break where it should", () => {
    expect(keepLastWords("New guests can join again from their next check-in.")).toBe(
      "New guests can join again from their next\u00a0check\u2011in.",
    );
    expect(keepLastWords("Oluwaseun Adebayo-Montgomery")).toBe("Oluwaseun Adebayo-Montgomery");
    expect(keepLastWords("Short one")).toBe("Short one");
  });
  it("days never shift, years show only when they differ", () => {
    expect(loyaltyDay("2026-12-14", "2026-12-24")).toBe("Dec\u00a014");
    expect(loyaltyDay("2027-03-01", "2026-12-24")).toBe("Mar\u00a01,\u00a02027");
  });
  it("a deal names its cheapest reward", () => {
    const [visits, points] = example("loyalty_host_card").card.programs;
    expect(dealLine(visits.deal)).toBe("A free cocktail at 6 visits");
    points.deal.rewards.push({ ...points.deal.rewards[0], title: "A T-shirt", price: 1500 });
    expect(dealLine(points.deal)).toBe("$10 off at 200 points and 1 more");
    points.deal.rewards = [{ ...points.deal.rewards[0], price: 1 }];
    expect(dealLine(points.deal)).toBe("$10 off at 1 point");
    expect([486, 1000].map(percent)).toEqual(["4.9%", "10%"]);
  });
});
