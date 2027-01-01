// MINGLA-INVARIANT: I-5022-OFF-IS-INVISIBLE | issue #5022 | with loyalty off, the calls missing, a refusal or a failed read, Explorer shows no Profile row and no "Counts toward your loyalty card" line, and never an error for them.
// MINGLA-INVARIANT: I-5022-REFUSAL-BY-CODE | issue #5022 | a loyalty refusal is shown in the reader's language by its code; the server's English message never reaches a screen.
/**
 * #5022 — the Explorer loyalty screens over the real service and hooks; only
 * the network answer is faked.
 *
 * Runs under app-mobile/jest.issue2774.render.cjs (`--maxWorkers=2` locally).
 * FAILS ON REVERT: throw instead of answering "no cards" when the calls are
 * missing, show `message` for a refusal, or let the hold wait for a network ->
 * red.
 */
import React from "react";
import { onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import examples from "../../../../../packages/loyalty-contract/src/examples.json";

const TestRenderer =
  // @ts-expect-error react-test-renderer ships without declarations here.
  require("react-test-renderer") as typeof import("react-test-renderer");
const { act } = TestRenderer;
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

const USER = "50220000-0000-4000-8000-0000000000aa";
const CARD = (examples as any).answers.loyalty_card.card.cardId as string;

jest.mock("react-i18next", () => {
  const words = jest.requireActual("../../../i18n/locales/en/loyalty.json");
  const t = (key: string, options: Record<string, unknown> = {}): string =>
    String(words[key] ?? `MISSING:${key}`).replace(/{{\s*(\w+)\s*}}/g, (match, name) =>
      name in options ? String(options[name]) : match,
    );
  return { useTranslation: () => ({ t }) };
});
jest.mock("../../../i18n", () => ({ __esModule: true, default: { language: "en" } }));
jest.mock("../../../utils/localeUtils", () => ({ getUserLocale: () => "en-US" }));
const mockRpc = jest.fn();
jest.mock("../../../services/supabase", () => ({
  supabase: { rpc: (...args: unknown[]) => mockRpc(...args) },
}));
const mockState = { user: { id: "50220000-0000-4000-8000-0000000000aa" } as { id: string } | null };
jest.mock("../../../store/appStore", () => ({
  useAppStore: (pick: (state: unknown) => unknown) => pick(mockState),
}));
const mockPush = jest.fn();
const mockReplace = jest.fn();
const mockHome = jest.fn(() => false);
jest.mock("../../../services/deepLinkService", () => ({ openShellDestination: (to: unknown) => (mockHome as jest.Mock)(to) }));
const mockDismissAll = jest.fn();
const mockHold = jest.fn(async (_path: string) => undefined);
jest.mock("../../forms/formsStartup", () => ({ setPendingFormRoute: (path: string) => mockHold(path) }));
const mockParams: { cardId: string; program?: string } = { cardId: "50220000-0000-4000-8000-000000000002" };
jest.mock("expo-router", () => ({
  useRouter: () => ({ push: mockPush, replace: mockReplace, back: jest.fn(), canGoBack: () => true, dismissAll: mockDismissAll }),
  useLocalSearchParams: () => mockParams,
}));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 47, bottom: 0, left: 0, right: 0 }),
}));
jest.mock("../../../hooks/useReturnToStartOnSignOut", () => ({
  ...jest.requireActual("../../../hooks/useReturnToStartOnSignOut"),
  useReturnToStartOnSignOut: () => undefined,
}));
jest.mock("../../../hooks/usePullToRefresh", () => ({ usePullToRefresh: () => ({}) }));
jest.mock("../../ui/Icon", () => ({ Icon: () => null }));
jest.mock("../../ui/GlassCard", () => ({
  GlassCard: ({ children }: { children: React.ReactNode }) => children,
}));
const mockSheet: { props: any; field: any } = { props: null, field: null };
jest.mock("../../ui/BaseBottomSheet", () => ({
  BaseBottomSheet: ({ visible, children, ...props }: { visible: boolean; children: React.ReactNode }) => {
    mockSheet.props = props;
    return visible ? children : null;
  },
  BottomSheetTextInput: (props: Record<string, unknown>) => {
    mockSheet.field = props;
    return null;
  },
}));
jest.mock("@mingla/offering-rendering", () => ({}));

const { LoyaltyCardsRow } = require("../LoyaltyCardsRow");
const { LoyaltyCardsScreen } = require("../LoyaltyCardsScreen");
const { StampDots } = require("../LoyaltyHero");
const { LoyaltyCardScreen } = require("../LoyaltyCardScreen");
const { LoyaltyDealScreen } = require("../LoyaltyDealScreen");
const { LoyaltyOfferLine } = require("../LoyaltyOfferLine");
const { loyaltyKeys, loyaltyOfferKeys } = require("../../../hooks/queryKeys");
const { shouldDehydrateMinglaQuery, shouldRemoveForAuthChange } = require("../../../utils/queryPersistence");

type Renderer = import("react-test-renderer").ReactTestRenderer;
type Node = import("react-test-renderer").ReactTestInstance;
type Answer = unknown | ((args: any) => unknown);

let answers: Record<string, Answer>;
let client: QueryClient;
const mounted: Renderer[] = [];
const copyOf = require("../../../i18n/locales/en/loyalty.json");
const copy = <T,>(value: T): T => JSON.parse(JSON.stringify(value));

beforeEach(() => {
  jest.useFakeTimers({ now: new Date("2026-12-24T20:00:00Z") });
  answers = copy((examples as any).answers);
  (answers.loyalty_card as any).card.now = new Date().toISOString();
  mockState.user = { id: USER };
  mockPush.mockReset();
  mockReplace.mockReset();
  mockHome.mockReset().mockReturnValue(false);
  mockDismissAll.mockReset();
  mockHold.mockClear();
  mockRpc.mockReset().mockImplementation(async (name: string, args: unknown) => {
    const answer = answers[name];
    const value = typeof answer === "function" ? answer(args) : answer;
    if (value instanceof Error) return { data: null, error: { code: value.name, message: value.message } };
    return { data: copy(value), error: null };
  });
  client = new QueryClient({ defaultOptions: { queries: { retryDelay: 1, gcTime: Infinity } } });
});
afterEach(() => {
  while (mounted.length) {
    const one = mounted.pop() as Renderer;
    act(() => one.unmount());
  }
  client.clear();
  onlineManager.setOnline(true);
  jest.useRealTimers();
});

const settle = async (ms = 50): Promise<void> => {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
};
async function show(element: React.ReactElement, options?: object): Promise<Renderer> {
  let renderer: Renderer | undefined;
  await act(async () => {
    renderer = TestRenderer.create(
      <QueryClientProvider client={client}>{element}</QueryClientProvider>,
      options as never,
    );
  });
  mounted.push(renderer as Renderer);
  await settle();
  return renderer as Renderer;
}
function text(renderer: Renderer): string {
  return renderer.root
    .findAll((node: Node) => typeof node.type === "string" && node.children.some((c: any) => typeof c === "string"))
    .map((node: Node) => node.children.filter((c: any) => typeof c === "string").join(""))
    .join(" | ")
    .replace(/\u00a0/g, " ");
}
const find = (renderer: Renderer, testID: string): Node[] =>
  renderer.root.findAll((node: Node) => node.props.testID === testID && typeof node.props.onPress === "function");
const byLabel = (renderer: Renderer, label: string): Node[] =>
  renderer.root.findAll(
    (node: Node) =>
      String(node.props.accessibilityLabel ?? "").replace(/\u00a0/g, " ") === label &&
      typeof node.props.onPress === "function",
  );
const press = async (node: Node): Promise<void> => {
  await act(async () => {
    node.props.onPress();
  });
  await settle();
};
const missingCall = (): Error => Object.assign(new Error("no function"), { name: "PGRST202" });
const broken = (): Error => Object.assign(new Error("SERVER BROKE"), { name: "500" });
const colors = { card: "#111", border: "#222", text: "#fff", textSoft: "#ccc" };
const row = <LoyaltyCardsRow userId={USER} onOpen={() => undefined} />;
const line = <LoyaltyOfferLine brandId="b1" eventId="e1" colors={colors} />;

/** The page settles, the question is asked, the answer lands. */
async function showLine(): Promise<Renderer> {
  const screen = await show(line);
  await settle(1_000);
  await settle();
  expect(mockRpc).toHaveBeenCalledWith("loyalty_offer", { p_brand_id: "b1", p_event_id: "e1" });
  return screen;
}

describe("off means invisible", () => {
  const nothing: [string, Answer][] = [
    ["switched off or no card", { ok: true, cards: [], rewardsReady: 0 }],
    ["a database without the calls", missingCall()],
    ["a failed read", broken()],
    ["a refusal", { ok: false, code: "off", message: "SERVER WORDS" }],
  ];
  it.each(nothing)("the Profile row is nothing for %s", async (_why, answer) => {
    answers.my_loyalty_cards = answer;
    const screen = await show(row);
    expect(screen.toJSON()).toBeNull();
  });
  it("the Profile row says how many rewards are ready", async () => {
    const screen = await show(row);
    expect(text(screen)).toContain("Loyalty cards");
    expect(find(screen, "profile-loyalty-row").length).toBeGreaterThan(0);
  });
  it.each<[string, Answer]>([
    ["no offer", { ok: true, offer: null }],
    ["a database without the call", missingCall()],
    ["a failed read", broken()],
    ["a refusal", { ok: false, code: "off", message: "SERVER WORDS" }],
  ])("the page line is nothing for %s", async (_why, answer) => {
    answers.loyalty_offer = answer;
    expect((await showLine()).toJSON()).toBeNull();
  });
  it("the page line is nothing when this event doesn't count", async () => {
    (answers.loyalty_offer as any).offer.counts = false;
    expect((await showLine()).toJSON()).toBeNull();
  });
  it("the page line tells a holder where they are, from the offer alone", async () => {
    const offer = (answers.loyalty_offer as any).offer;
    offer.mine.line = "SERVER WORDS";
    offer.mine.rewardTitle = "A free glass of wine";
    const words = text(await showLine());
    expect(words).toContain("3 visits to go for a free glass of wine");
    expect(words).not.toContain("SERVER WORDS");
    expect(mockRpc.mock.calls.some(([name]) => name === "my_loyalty_cards")).toBe(false);
    // Their stamps keep the deal they started on, so today's reward isn't promised to them.
    expect(words).not.toContain(offer.programs[0].rewards[0].title);
  });
  it.each([null, undefined])("the page line doesn't guess a reward the server leaves as %s", async (rewardTitle) => {
    const offer = (answers.loyalty_offer as any).offer;
    offer.mine.rewardTitle = rewardTitle;
    const words = text(await showLine());
    expect(words).toContain("3 visits to go");
    expect(words).not.toContain("to go for");
    expect(words).not.toContain(offer.programs[0].rewards[0].title);
  });
  it("the page line names a points reward, and says when it can be used", async () => {
    const { mine } = (answers.loyalty_offer as any).offer;
    Object.assign(mine, { kind: "points", have: 160, need: 200, rewardTitle: "$10 off" });
    expect(text(await showLine())).toContain("40 points to go for $10 off");
    // An older server sends no state, so there the numbers decide.
    Object.assign(mine, { have: 210, state: undefined });
    client.clear();
    expect(text(await showLine())).toContain("$10 off · Ready to use");
  });
  // FAILS ON REVERT: "Ready to use" while the points are set aside for the one staff are handing over.
  it("the page line says one is waiting to be handed over, in the card's own words", async () => {
    const { mine } = (answers.loyalty_offer as any).offer;
    Object.assign(mine, { kind: "points", have: 210, held: 200, need: 200, rewardTitle: "$10 off" });
    const screen = await showLine();
    const waits = "It costs 200 points. They only leave your card when staff hand it over.";
    expect(text(screen)).toContain(`You're using a reward | ${waits}`);
    expect(text(screen)).not.toMatch(/Ready to use|to go|\$10 off/);
    expect(find(screen, "loyalty-line")[0].props.accessibilityLabel.replace(/\u00a0/g, " ")).toContain(waits);

    const card = (answers.loyalty_card as any).card;
    card.rewards = [{ ...READY, ...HELD, programId: card.programs[1].programId, checkId: false, swapTitle: null, pointsPrice: 200 }];
    expect(text(await show(<LoyaltyCardScreen />))).toContain(waits);

    mine.have = 400;
    client.clear();
    const both = text(await showLine());
    // Enough points for another, but none can start until this one is settled.
    expect(both).toContain(`You're using a reward | ${waits}`);
    expect(both).not.toContain("Ready to use");
  });
  it("the page line still finds the progress when the server doesn't send the numbers", async () => {
    const { mine } = (answers.loyalty_offer as any).offer;
    for (const key of ["state", "kind", "have", "need"]) delete mine[key];
    expect(text(await showLine())).toContain("A free cocktail · 3 visits to go");
  });
  it("the page line speaks from the numbers, never the server's own line", async () => {
    const offer = (answers.loyalty_offer as any).offer;
    offer.line = "SERVER WORDS";
    offer.mine = null;
    const words = text(await showLine());
    expect(words).toContain("Counts toward your loyalty card");
    expect(words).toContain("visit");
    expect(words).not.toContain("SERVER WORDS");
  });
});

describe("the list", () => {
  it("keeps the server's order and opens a card", async () => {
    const rows = (answers.my_loyalty_cards as any).cards;
    const words = text(await show(<LoyaltyCardsScreen />));
    expect(words.indexOf(rows[0].brandName)).toBeLessThan(words.indexOf(rows[1].brandName));
    await press(find(mounted[0], `loyalty-card-${rows[0].cardId}`)[0]);
    expect(mockPush).toHaveBeenCalledWith(`/loyalty/${rows[0].cardId}`);
  });
  const dots = (screen: Renderer): number =>
    screen.root.findAll((node: Node) => node.type === StampDots).length;
  it("draws the stamps so far under a visits card, and nothing when the numbers aren't there", async () => {
    const screen = await show(<LoyaltyCardsScreen />);
    expect(text(screen)).toContain("A free cocktail · 3 visits to go");
    expect(dots(screen)).toBe(1); // The ready points card has its label instead.
    const rows = (answers.my_loyalty_cards as any).cards;
    for (const key of ["kind", "have", "need"]) delete rows[1][key];
    client.clear();
    const older = await show(<LoyaltyCardsScreen />);
    expect(text(older)).toContain("A free cocktail · 3 visits to go");
    expect(dots(older)).toBe(0);
  });
  it("says the same number as its dots, whatever else the server sends", async () => {
    Object.assign((answers.my_loyalty_cards as any).cards[1], { state: "closing", toGo: 1 });
    const screen = await show(<LoyaltyCardsScreen />);
    const { have, need } = screen.root.findAll((node: Node) => node.type === StampDots)[0].props;
    expect(text(screen)).toContain(`${need - have} visits to go`);
    expect(text(screen)).not.toContain("1 visit to go");
  });
  it.each([
    ["the list", () => <LoyaltyCardsScreen />, "/loyalty"],
    ["a card", () => <LoyaltyCardScreen />, `/loyalty/${CARD}`],
    ["a deal", () => <LoyaltyDealScreen />, `/loyalty/${CARD}`],
  ])("signed out, %s offers the sign-in and is held for afterwards", async (_name, screen, path) => {
    mockState.user = null;
    let saved: () => void = () => undefined;
    mockHold.mockImplementationOnce(() => new Promise<undefined>((done) => { saved = () => done(undefined); }));
    await press(byLabel(await show(screen()), "Sign in")[0]);
    expect(mockHold).toHaveBeenCalledWith(path);
    // Leaving before it is saved would lose the way back.
    expect(mockDismissAll).not.toHaveBeenCalled();
    saved();
    await settle();
    expect(mockDismissAll).toHaveBeenCalledTimes(1);
  });
  it("is empty, signed out, or didn't load with a way to try again", async () => {
    answers.my_loyalty_cards = { ok: true, cards: [], rewardsReady: 0 };
    expect(text(await show(<LoyaltyCardsScreen />))).toContain("Nothing here. Go out more.");
    client.clear();
    mockState.user = null;
    expect(text(await show(<LoyaltyCardsScreen />))).toContain("Sign in to see your loyalty cards");
    mockState.user = { id: USER };
    answers.my_loyalty_cards = broken();
    const failed = await show(<LoyaltyCardsScreen />);
    expect(text(failed)).toContain("This didn't load");
    expect(text(failed)).not.toContain("SERVER BROKE");
    answers.my_loyalty_cards = copy((examples as any).answers.my_loyalty_cards);
    await press(byLabel(failed, "Try again")[0]);
    expect(text(failed)).toContain((examples as any).answers.my_loyalty_cards.cards[0].brandName);
  });
  // FAILS ON REVERT: drop `on` from the service or the screen -> a saved link opens on "Nothing here."
  it.each<[string, Answer, boolean]>([
    ["switched off", { ok: true, on: false, cards: [], rewardsReady: 0 }, true],
    ["a database without the call", missingCall(), true],
    ["no card yet", { ok: true, on: true, cards: [], rewardsReady: 0 }, false],
    ["an older server", { ok: true, cards: [], rewardsReady: 0 }, false],
  ])("a saved link with %s", async (_why, answer, off) => {
    answers.my_loyalty_cards = answer;
    const screen = await show(<LoyaltyCardsScreen />);
    expect(text(screen).includes("Loyalty cards aren't available right now")).toBe(off);
    expect(text(screen).includes("Nothing here. Go out more.")).toBe(!off);
    if (!off) return;
    await press(byLabel(screen, "Explore")[0]);
    expect(mockHome).toHaveBeenCalledWith({ kind: "page", page: "home" });
    expect(mockReplace).toHaveBeenCalledWith("/");
  });
  // FAILS ON REVERT: always open "/" -> a second Home on top of the one underneath, which can't run.
  it("Explore goes back to the Home that is already open", async () => {
    mockHome.mockReturnValue(true);
    answers.my_loyalty_cards = { ok: true, on: false, cards: [], rewardsReady: 0 };
    await press(byLabel(await show(<LoyaltyCardsScreen />), "Explore")[0]);
    expect(mockHome).toHaveBeenCalledWith({ kind: "page", page: "home" });
    expect(mockReplace).not.toHaveBeenCalled();
  });
  // FAILS ON REVERT: send a card that is off to the list, where the same thing is said again.
  it.each<[string, boolean, number, boolean]>([
    ["loyalty is off", false, 0, true],
    ["loyalty is on", true, 0, false],
    ["loyalty is off but another card is kept", false, 1, false],
  ])("a card that can't be opened when %s", async (_why, on, kept, off) => {
    answers.loyalty_card = { ok: false, code: "not_found", message: "That card can't be found." };
    answers.my_loyalty_cards = { ok: true, on, cards: (examples as any).answers.my_loyalty_cards.cards.slice(0, kept), rewardsReady: 0 };
    const screen = await show(<LoyaltyCardScreen />);
    expect(byLabel(screen, "Explore").length > 0).toBe(off);
    expect(text(screen).includes("Loyalty cards aren't available right now")).toBe(off);
    expect(byLabel(screen, "See all your cards").length > 0).toBe(!off);
  });
  it("with no signal and nothing saved says so plainly", async () => {
    onlineManager.setOnline(false);
    answers.my_loyalty_cards = broken();
    expect(text(await show(<LoyaltyCardsScreen />))).toContain("You're offline");
  });
});

const READY = {
  rewardId: "r-1",
  title: "A free cocktail",
  worthMinor: 1400,
  state: "ready",
  checkId: true,
  swapTitle: "A free soft drink",
  pointsPrice: null,
  endsOn: "2027-02-20",
  expiresAt: "2027-02-21T04:59:59.999Z",
  heldUntil: null,
  usedOn: null,
  usedAt: null,
  canSayMissing: false,
};
const withReward = (reward: object): void => {
  const card = (answers.loyalty_card as any).card;
  card.rewards = [{ ...READY, programId: card.programs[0].programId, ...reward }];
};
const HELD = { state: "held", heldUntil: "2026-12-24T20:10:00Z" };

describe("the card", () => {
  // FAILS ON REVERT: work a day out from the moment beside it. Here the two are
  // days apart, so no clock this runs on can make them agree.
  it.each<[string, object, string]>([
    ["ready", { endsOn: "2027-02-20", expiresAt: "2027-02-10T12:00:00Z" }, "Ready until Feb 20, 2027"],
    ["used", { state: "used", usedOn: "2026-12-14", usedAt: "2026-12-04T12:00:00Z" }, "Used on Dec 14"],
    ["ended", { state: "expired", endsOn: "2026-12-20", expiresAt: "2026-12-04T12:00:00Z" }, "Ended on Dec 20"],
  ])("a %s reward shows the day the server names", async (_what, reward, line) => {
    withReward(reward);
    expect(text(await show(<LoyaltyCardScreen />)).replace(/[\u00a0\u2060]/g, " ")).toContain(line);
  });

  it("reads the stamps out as one sentence", async () => {
    const card = (answers.loyalty_card as any).card;
    const screen = await show(<LoyaltyCardScreen />);
    const visits = card.programs[0];
    expect(
      screen.root.findAll(
        (node: Node) =>
          node.props.accessibilityLabel ===
          `${visits.have} of ${visits.need} visits stamped. ${visits.deal.rewards[0].title} when it's full.`,
      ).length,
    ).toBeGreaterThan(0);
  });

  it("leaves out a kind of program it hasn't met, here and on the page line", async () => {
    const card = (answers.loyalty_card as any).card;
    const newer = { kind: "nights", have: 3, need: 6 };
    card.programs = [{ ...card.programs[0], ...newer, programId: "newer", deal: { ...card.programs[0].deal, kind: "nights" } }];
    const page = text(await show(<LoyaltyCardScreen />));
    expect(page).toContain(card.brandName);
    expect(page).not.toMatch(/\b[36] points?\b/i);
    const offer = (answers.loyalty_offer as any).offer;
    offer.mine = null;
    offer.programs = [{ ...offer.programs[0], kind: "nights", rewards: [{ ...offer.programs[0].rewards[0], price: 6 }] }];
    expect(text(await showLine())).not.toMatch(/\bpoints?\b/i);
  });

  it("uses a reward: asks first, then shows staff the reward, the time and the ID check", async () => {
    withReward({});
    answers.loyalty_reward_use = () => {
      withReward(HELD);
      return { ok: true, reward: (answers.loyalty_card as any).card.rewards[0], now: new Date().toISOString() };
    };
    const screen = await show(<LoyaltyCardScreen />);
    await press(byLabel(screen, "Use: A free cocktail")[0]);
    expect(mockRpc.mock.calls.some(([name]) => name === "loyalty_reward_use")).toBe(false);
    expect(text(screen)).toContain("If you're under age you get this instead: A free soft drink.");
    await press(find(screen, "loyalty-start-use")[0]);
    expect(mockRpc).toHaveBeenCalledWith("loyalty_reward_use", { p_reward_id: "r-1" });
    const words = text(screen);
    expect(words).toContain("Show this to the staff");
    expect(words).toContain("Check ID first");
    expect(words).toMatch(/\b(10:00|9:5\d)\b/);
  });

  it("says a refusal by its code, in the sheet, and never the server's words", async () => {
    withReward({});
    answers.loyalty_reward_use = { ok: false, code: "blackout", message: "SERVER WORDS" };
    const screen = await show(<LoyaltyCardScreen />);
    await press(byLabel(screen, "Use: A free cocktail")[0]);
    await press(find(screen, "loyalty-start-use")[0]);
    expect(text(screen)).toContain("This reward can't be used today.");
    expect(text(screen)).not.toContain("SERVER WORDS");
  });

  const holds = (): number => mockRpc.mock.calls.filter(([name]) => name === "loyalty_reward_use").length;
  const openUse = async () => {
    withReward({});
    const screen = await show(<LoyaltyCardScreen />);
    await press(byLabel(screen, "Use: A free cocktail")[0]);
    return screen;
  };

  it("two taps in the same instant start one reward", async () => {
    const screen = await openUse();
    answers.loyalty_reward_use = { ok: false, code: "busy", message: "x" };
    const [button] = find(screen, "loyalty-start-use");
    await act(async () => {
      button.props.onPress();
      button.props.onPress();
    });
    await settle();
    expect(holds()).toBe(1);
    await press(find(screen, "loyalty-start-use")[0]);
    expect(holds()).toBe(2);
  });

  it("the answer was lost but it started: shows the reward running, never Use again", async () => {
    const screen = await openUse();
    answers.loyalty_reward_use = () => {
      withReward(HELD);
      return broken();
    };
    await press(find(screen, "loyalty-start-use")[0]);
    await settle(200);
    expect(text(screen)).toContain("Show this to the staff");
    expect(find(screen, "loyalty-start-use")).toHaveLength(0);
    expect(holds()).toBe(1);
  });

  it("the answer was lost and the card can't be read: says so, and checks before offering it again", async () => {
    const screen = await openUse();
    const card = answers.loyalty_card;
    answers.loyalty_reward_use = broken();
    answers.loyalty_card = broken();
    await press(find(screen, "loyalty-start-use")[0]);
    await settle(3_000);
    expect(text(screen)).toContain("this may have gone through");
    expect(find(screen, "loyalty-start-use")).toHaveLength(0);
    // Still no answer: still no button.
    await press(find(screen, "loyalty-check-use")[0]);
    await settle(3_000);
    expect(find(screen, "loyalty-start-use")).toHaveLength(0);
    answers.loyalty_card = card;
    await press(find(screen, "loyalty-check-use")[0]);
    await settle(3_000);
    expect(find(screen, "loyalty-start-use").length).toBeGreaterThan(0);
    expect(holds()).toBe(1);
  });

  it("a refusal nobody taught this app about never blames the connection", async () => {
    const screen = await openUse();
    answers.loyalty_reward_use = { ok: false, code: "bad_request", message: "SERVER WORDS" };
    await press(find(screen, "loyalty-start-use")[0]);
    expect(text(screen)).toContain("It's us, not you.");
    expect(text(screen)).not.toMatch(/connection|SERVER WORDS/);
  });

  it("never lines a hold up for later: with no signal it fails now and stays failed", async () => {
    withReward({});
    const screen = await show(<LoyaltyCardScreen />);
    await press(byLabel(screen, "Use: A free cocktail")[0]);
    onlineManager.setOnline(false);
    answers.loyalty_reward_use = broken();
    await press(find(screen, "loyalty-start-use")[0]);
    expect(text(screen)).toContain("That didn't work.");
    const tries = (): number => mockRpc.mock.calls.filter(([name]) => name === "loyalty_reward_use").length;
    expect(tries()).toBe(1);
    onlineManager.setOnline(true);
    await settle(5_000);
    expect(tries()).toBe(1);
  });

  it.each([
    ["given", { state: "used", heldUntil: null, usedOn: "2026-12-24", usedAt: "2026-12-24T20:01:00Z", canSayMissing: true }, "Enjoy it"],
    ["refused", {}, "Staff couldn't give it this time"],
  ])("says when staff have it %s", async (_what, after, title) => {
    withReward(HELD);
    const screen = await show(<LoyaltyCardScreen />);
    withReward(after);
    (answers.loyalty_card as any).card.now = "2026-12-24T20:01:00Z";
    await press(find(screen, "loyalty-check-now")[0]);
    expect(text(screen)).toContain(title);
  });
  it("believes the server about how it ended", async () => {
    withReward(HELD);
    const screen = await show(<LoyaltyCardScreen />);
    // Back on the card a minute after the time was up, but staff had said no before that.
    withReward({});
    const card = (answers.loyalty_card as any).card;
    card.now = "2026-12-24T20:11:00Z";
    card.lastHold = { rewardId: "r-1", title: "A free cocktail", ended: "refused", at: "2026-12-24T20:09:00Z" };
    await press(find(screen, "loyalty-check-now")[0]);
    expect(text(screen)).toContain("Staff couldn't give it this time");
    expect(text(screen)).not.toContain("Time ran out");
  });

  // FAILS ON REVERT: say "Time ran out" whatever ended the wait.
  it.each([
    [0, "You still have 0 points."],
    [1, "You still have 1 point."],
    [80, "You still have 80 points."],
  ])("says when points were taken back, and that %i are left", async (have, left) => {
    withReward(HELD);
    const screen = await show(<LoyaltyCardScreen />);
    const card = (answers.loyalty_card as any).card;
    card.rewards = [];
    card.programs[0].have = have;
    card.now = "2026-12-24T20:04:00Z";
    card.lastHold = { rewardId: "r-1", title: "$10 off", ended: "ran_out", reason: "points_taken_back", at: card.now };
    await press(find(screen, "loyalty-check-now")[0]);
    const said = text(screen).replace(/[\u00a0\u2060]/g, " ");
    expect(said).toContain(
      `Some points were taken back after a refund or a change to a visit, so your reward isn't waiting any more. ${left}`,
    );
    expect(said).not.toContain("Time ran out");
    expect(said).not.toContain("back on your card");
    expect(find(screen, "loyalty-check-now")).toHaveLength(0);
  });

  it("asks again by itself when the time is up, and says it ran out", async () => {
    withReward(HELD);
    const screen = await show(<LoyaltyCardScreen />);
    withReward({});
    (answers.loyalty_card as any).card.now = "2026-12-24T20:10:01Z";
    await settle(10 * 60_000 + 1_500);
    await settle(); // The read it asked for lands.
    expect(text(screen)).toContain("Time ran out");
    expect(text(screen)).toContain("This is back on your card: A free cocktail.");
  });

  // FAILS ON REVERT: leave the page where it was, with the countdown above what's on screen.
  it("goes to the top when a countdown starts, and only then", async () => {
    withReward({});
    answers.loyalty_reward_use = () => {
      withReward(HELD);
      return { ok: true, reward: (answers.loyalty_card as any).card.rewards[0], now: new Date().toISOString() };
    };
    const scroll = jest.fn();
    const screen = await show(<LoyaltyCardScreen />, {
      createNodeMock: () => ({ scroll, addEventListener: jest.fn(), removeEventListener: jest.fn(), setAttribute: jest.fn() }),
    });
    await press(byLabel(screen, "Use: A free cocktail")[0]);
    expect(scroll).not.toHaveBeenCalled();
    await press(find(screen, "loyalty-start-use")[0]);
    expect(text(screen)).toContain("Show this to the staff");
    expect(scroll).toHaveBeenCalledTimes(1);
    expect(scroll.mock.calls[0][0]).toMatchObject({ top: 0 });
  });

  // FAILS ON REVERT: thank them at the top of the page, far from the row they tapped.
  it("thanks someone right where they said they didn't get it", async () => {
    const card = (answers.loyalty_card as any).card;
    card.rewards.push({ ...card.rewards[0], rewardId: "older", title: "A free dessert" });
    const screen = await show(<LoyaltyCardScreen />);
    await press(byLabel(screen, "I didn't get it. A free dessert")[0]);
    await press(find(screen, "loyalty-tell-mingla")[0]);
    const words = text(screen);
    const thanks = (copyOf as Record<string, string>).notGivenSent;
    expect(words.split(thanks)).toHaveLength(2);
    expect(words.indexOf(thanks)).toBeGreaterThan(words.indexOf("A free dessert"));
    expect(byLabel(screen, "I didn't get it. A free dessert")).toHaveLength(0);
    expect(byLabel(screen, "I didn't get it. $10 off").length).toBeGreaterThan(0);
  });

  it("says one of something as one, and only the ending that's right", async () => {
    const card = (answers.loyalty_card as any).card;
    const [visits, points] = card.programs;
    Object.assign(visits, { stage: "closing", lastEarnOn: "2027-03-24", lastUseOn: "2027-06-22" });
    points.have = 1;
    card.pointsChoices = [{ ...card.pointsChoices[0], canUse: false, price: 2, shortBy: 1 }];
    const words = text(await show(<LoyaltyCardScreen />));
    expect(words).toContain("2 points. 1 point to go");
    expect(words).not.toMatch(/\b1 points\b/);
    expect(words).toContain("Your points last until");
    expect(words).not.toContain("Your stamps");
  });

  it("offers nothing to use once the host has left", async () => {
    withReward({});
    Object.assign((answers.loyalty_card as any).card, { hostLeft: true, state: "host_left" });
    const screen = await show(<LoyaltyCardScreen />);
    expect(text(screen)).toContain("This host has left Mingla");
    expect(byLabel(screen, "Use: A free cocktail")).toHaveLength(0);
  });

  it("asks the host about a missing stamp with the day, and shows a refusal", async () => {
    answers.loyalty_request = { ok: false, code: "already_asked", message: "SERVER WORDS" };
    const screen = await show(<LoyaltyCardScreen />);
    await press(byLabel(screen, "Missing a stamp?")[0]);
    await press(find(screen, "loyalty-day-2026-12-22")[0]);
    await press(find(screen, "loyalty-ask-host")[0]);
    expect(mockRpc).toHaveBeenCalledWith("loyalty_request", {
      p_action: "ask",
      p_card_id: CARD,
      p_on: "2026-12-22",
      p_words: null,
    });
    expect(text(screen)).toContain("You've already asked about that day.");
  });

  // FAILS ON REVERT: leave the sheet's scroll where it was. On a small phone, or
  // with large text, the keyboard comes up over the box being typed in.
  it("keeps the box being typed in just above the keyboard, and follows it as it grows", async () => {
    const shown: (() => void)[] = [];
    const listen = jest.spyOn(require("react-native").Keyboard, "addListener").mockImplementation(((name: string, run: () => void) => {
      if (name === "keyboardDidShow") shown.push(run);
      return { remove: () => undefined };
    }) as never);
    const screen = await show(<LoyaltyCardScreen />);
    await press(byLabel(screen, "Missing a stamp?")[0]);
    const { scrollProps, topInset } = mockSheet.props;
    // The sheet rises for the keyboard, but never behind the clock.
    expect(topInset).toBeGreaterThanOrEqual(47);
    let at = 0;
    scrollProps.ref.current = { scrollTo: ({ y }: { y: number }) => { at = y; } };
    const fieldEnds = (y: number, height: number): void =>
      screen.root
        .findAll((node: Node) => node.props.testID === "loyalty-sheet-field" && typeof node.props.onLayout === "function")[0]
        .props.onLayout({ nativeEvent: { layout: { y, height } } });
    const view = (height: number): void => scrollProps.onLayout({ nativeEvent: { layout: { height } } });
    // The Done bar and a little air, above the keyboard.
    const bar = 54;
    const hidden = (end: number, height: number): number => 6 + end + bar - (at + height);

    act(() => { view(600); scrollProps.onContentSizeChange(375, 900); fieldEnds(420, 76); });
    expect(at).toBe(0);
    act(() => mockSheet.field.onFocus());
    act(() => view(260));
    expect(hidden(496, 260)).toBe(0);
    // Three more lines of words.
    act(() => { scrollProps.onContentSizeChange(375, 960); fieldEnds(420, 136); });
    expect(hidden(556, 260)).toBe(0);
    // The sheet puts its words back to the top while it moves. Once still, it's right again.
    at = 0;
    act(() => shown.forEach((run) => run()));
    await settle(200);
    expect(hidden(556, 260)).toBe(0);
    // The sheet scrolls, not the box, so every line typed is on screen.
    expect(mockSheet.field.scrollEnabled).toBe(false);
    listen.mockRestore();
  });

  // FAILS ON REVERT: add the held reward's price to a number that already has it, or draw below nothing.
  it.each([
    ["as sent, never with the held price added", 212, "212 points"],
    ["after a refund took it below what's set aside", 150, "150 points"],
    ["with nothing left", 0, "0 points"],
    ["below nothing", -5, "0 points"],
  ])("points while one is held: %s", async (_what, have, says) => {
    const card = (answers.loyalty_card as any).card;
    const points = card.programs[1];
    Object.assign(points, { have, held: 200, toGo: 188 });
    card.programs = [points];
    card.rewards = [{ ...READY, ...HELD, programId: points.programId, title: "$10 off", checkId: false, swapTitle: null, pointsPrice: 200 }];
    card.pointsChoices = [{ ...card.pointsChoices[0], canUse: false, shortBy: 188 }];
    const words = text(await show(<LoyaltyCardScreen />));
    expect(words.split(" | ")).toContain(says);
    expect(words).toContain("It costs 200 points. They only leave your card when staff hand it over.");
    // How many more it takes isn't known until the hold is settled.
    expect(words).not.toMatch(/188|412|350|-\d|Ready|You can use now/);
  });

  // FAILS ON REVERT: say the host couldn't find a visit nobody looked for.
  it("a question the program's end closed says so, and an answered one still says not found", async () => {
    const card = (answers.loyalty_card as any).card;
    const ask = { requestId: "a", words: null, answer: "not_found", askedAt: "2026-12-10T09:00:00Z", name: null };
    card.requests = [{ ...ask, visitOn: "2026-12-02", endedByClosing: true }, { ...ask, requestId: "b", visitOn: "2026-12-03" }];
    const words = text(await show(<LoyaltyCardScreen />));
    expect(words).toContain("Dec 2: the program ended before the host answered");
    expect(words).not.toContain("Dec 2: the host couldn't find that visit");
    expect(words).toContain("Dec 3: the host couldn't find that visit");
  });

  it("a program that has ended gives the last day of a reward that came back later", async () => {
    const card = (answers.loyalty_card as any).card;
    const [visits] = card.programs;
    Object.assign(visits, { stage: "closed", lastEarnOn: "2026-12-01", lastUseOn: "2026-12-20" });
    card.programs = [visits];
    withReward({ endsOn: "2027-01-02" });
    const words = text(await show(<LoyaltyCardScreen />));
    expect(words).toContain("Jan 2");
    expect(words).not.toContain("Dec 20");
  });

  // FAILS ON REVERT: tell someone to use their rewards by a day that has gone.
  it("a program that has ended with nothing left says so, and gives no day", async () => {
    const card = (answers.loyalty_card as any).card;
    const [visits] = card.programs;
    Object.assign(visits, { stage: "closed", lastEarnOn: "2026-12-01", lastUseOn: "2026-12-20" });
    card.programs = [visits];
    withReward({ state: "used", usedOn: "2026-12-19", endsOn: "2026-12-20" });
    const words = text(await show(<LoyaltyCardScreen />));
    expect(words).toContain("This has closed. Nothing more can be earned on it.");
    expect(words).not.toMatch(/Use your rewards by|Dec 20/);
  });

  // FAILS ON REVERT: let the words shrink. A phone then squeezes them beside the button, a letter a line.
  it("a reward's name is never squeezed by the button beside it", async () => {
    withReward({ title: "Complimentary refreshments" });
    const screen = await show(<LoyaltyCardScreen />);
    const look = (props: any): any => Object.assign({}, ...[typeof props?.style === "function" ? props.style({}) : props?.style].flat(5).filter(Boolean));
    const rows = screen.root.findAll((node: any) => look(node.props).flexDirection === "row" && look(node.props).flexWrap === "wrap");
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      const flexible = [row.props.children].flat(5).map((child: any) => look(child?.props)).filter((style: any) => style.flexGrow > 0 || style.flexShrink > 0);
      expect(flexible.length === 1 && flexible[0].flexGrow > 0 && flexible[0].flexShrink > 0).toBe(false);
    }
  });

  it("a note with several dates is several lines, so they aren't read as one", async () => {
    const card = (answers.loyalty_card as any).card;
    const [visits] = card.programs;
    Object.assign(visits, { stage: "closing", lastEarnOn: "2027-01-10", lastUseOn: "2027-03-11" });
    card.programs = [visits];
    withReward({ endsOn: "2027-02-20" });
    const words = text(await show(<LoyaltyCardScreen />)).split(" | ");
    expect(words.filter((one) => /Jan 10|Mar 11/.test(one))).toHaveLength(2);
  });

  // FAILS ON REVERT: keep naming the last day for stamps once it has gone.
  it("after the last day to earn, says it has closed", async () => {
    const card = (answers.loyalty_card as any).card;
    const [visits] = card.programs;
    Object.assign(visits, { stage: "closing", lastEarnOn: "2020-12-24", lastUseOn: "2099-03-11", canEarn: false });
    card.programs = [visits];
    const words = text(await show(<LoyaltyCardScreen />));
    expect(words).not.toContain("Last day for stamps");
    expect(words).toContain("This has closed. Nothing more can be earned on it.");
  });

  it("is plain about a card that isn't there", async () => {
    answers.loyalty_card = missingCall();
    expect(text(await show(<LoyaltyCardScreen />))).toContain("This card isn't available");
  });
});

it("the deal hides nothing: what counts, how long, the days it can't be used, the promise", async () => {
  (answers.loyalty_card as any).card.programs[0].deal.blackoutDays = ["2026-12-31"];
  const words = text(await show(<LoyaltyDealScreen />));
  for (const part of ["What counts", "Good for", "Can't be used on", "Dec 31", "12 months from your last visit", "This is locked in for you"]) {
    expect(words).toContain(part);
  }
});

it("money reads the short way, like the rewards beside it", async () => {
  mockParams.program = (answers.loyalty_card as any).card.programs[1].programId;
  const words = text(await show(<LoyaltyDealScreen />));
  mockParams.program = undefined;
  expect(words).toContain("$1");
  expect(words).not.toMatch(/US\$|\$1\.00/);
});

// The next tap decides. FAILS ON REVERT: call a reward ready, or offer Use, going by anything but the server's own word.
describe("a reward that can't be used now", () => {
  const FROM = "You can use it from Dec 25";
  const TODAY = "This reward can't be used today.";
  const states: [string, object, string][] = [
    ["a day off with a next day", { state: "not_today", reason: "blackout", nextOn: "2026-12-25" }, FROM],
    ["a next day in another year", { state: "not_today", reason: "blackout", nextOn: "2027-01-02" }, "You can use it from Jan 2, 2027"],
    ["a day off with no day left", { state: "not_today", reason: "blackout", nextOn: null }, TODAY],
    ["a paused host", { state: "not_today", reason: "clock_stopped", nextOn: null }, "This host is paused"],
    ["one being handed over", { state: "held", reason: null, nextOn: null }, "You're using a reward"],
    ["one held when the host was paused", { state: "held", reason: "clock_stopped", nextOn: null }, "This host is paused"],
  ];

  it.each([...states, ["one ready", { state: "ready", reason: null, nextOn: null }, "Ready to use"] as const])(
    "the list says so: %s",
    async (_what, state, says) => {
      const cards = answers.my_loyalty_cards as any;
      cards.cards = [{ ...cards.cards[3], ...state, line: "SERVER WORDS" }];
      const words = text(await show(<LoyaltyCardsScreen />));
      expect(words).toBe(`Loyalty cards | Lantern Room | A free cocktail | ${says}`);
    },
  );
  it("the list promises nothing from a paused host, however far along the card is", async () => {
    const cards = answers.my_loyalty_cards as any;
    cards.cards = [{ ...cards.cards[1], reason: "clock_stopped" }];
    const screen = await show(<LoyaltyCardsScreen />);
    expect(text(screen)).toBe("Loyalty cards | Lantern Room | A free cocktail | This host is paused");
    expect(screen.root.findAll((node: Node) => node.type === StampDots)).toHaveLength(1);
  });

  it.each([...states.slice(0, 4).map(([what, { state: _state, ...why }, says]) => [what, why, says] as const), ["another one being handed over", { reason: "already_held", nextOn: null }, "You're using a reward"] as const])(
    "the card gives the reason and no Use: %s",
    async (_what, why: { reason?: string; nextOn?: string | null }, says) => {
      const card = (answers.loyalty_card as any).card;
      card.paused = why.reason === "clock_stopped";
      withReward({ canUse: false, ...why });
      card.pointsChoices = [{ ...card.pointsChoices[0], canUse: false, ...why }];
      const screen = await show(<LoyaltyCardScreen />);
      const words = text(screen);
      expect(words).toContain(`${READY.title} | ${says}`);
      expect(words).toContain(`$10 off | 200 points\n${says}`);
      expect(words).not.toMatch(/You can use now|Ready|Keep going|to go/);
      expect(words.includes("Good until Feb 20, 2027")).toBe(Boolean(why.nextOn));
      expect(byLabel(screen, `Use: ${READY.title}`)).toHaveLength(0);
      expect(byLabel(screen, "Use: $10 off")).toHaveLength(0);
    },
  );
  it("one of two on a day off: only the other has a button", async () => {
    withReward({ canUse: false, reason: "blackout", nextOn: "2026-12-25" });
    const screen = await show(<LoyaltyCardScreen />);
    expect(byLabel(screen, "Use: $10 off").length).toBeGreaterThan(0);
    expect(byLabel(screen, `Use: ${READY.title}`)).toHaveLength(0);
    expect(text(screen)).toContain(FROM);
  });
  it.each([
    [true, true],
    [undefined, true],
    [false, false],
  ])("says how many to go only where a visit still adds something (%s)", async (canEarn, says) => {
    const card = (answers.loyalty_card as any).card;
    Object.assign(card.programs[1], { have: 160, toGo: 40, canEarn });
    card.pointsChoices = [{ ...card.pointsChoices[0], canUse: false, shortBy: 40 }];
    const words = text(await show(<LoyaltyCardScreen />));
    expect(words.includes("200 points. 40 points to go")).toBe(says);
    expect(words.includes("Keep going for these")).toBe(says);
  });

  // FAILS ON REVERT: tell someone whose visits add nothing that one keeps their card going.
  it.each([
    ["neither", false, false, false],
    ["points", false, true, true],
    ["both", true, true, true],
  ] as const)("says a visit keeps the card going only where one counts: %s", async (_what, visits, points, says) => {
    const card = (answers.loyalty_card as any).card;
    card.programs[0].canEarn = visits;
    card.programs[1].canEarn = points;
    const words = text(await show(<LoyaltyCardScreen />));
    expect(words).toContain("Your stamps and points last until Dec 14, 2027.");
    expect(words.includes("Any visit before then keeps them going.")).toBe(says);
  });

  // FAILS ON REVERT: "Use your rewards by Mar 11" to someone with nothing to use.
  it.each<[string, (card: any) => void, boolean]>([
    ["nothing", (card) => { card.pointsChoices = [{ ...card.pointsChoices[0], canUse: false, shortBy: 40 }]; }, false],
    ["enough points", () => undefined, true],
    ["enough points on a day off", (card) => { Object.assign(card.pointsChoices[0], { canUse: false, reason: "blackout", nextOn: "2026-12-25" }); }, true],
    ["one being handed over", (card) => {
      card.rewards = [{ ...READY, ...HELD, programId: card.programs[0].programId, pointsPrice: 200 }];
      card.pointsChoices = [];
    }, true],
  ])("a program that is ending gives the last day to use only with something to use: %s", async (_what, change, says) => {
    const card = (answers.loyalty_card as any).card;
    card.programs = [{ ...card.programs[1], stage: "closing", lastEarnOn: "2027-01-10", lastUseOn: "2027-03-11", change: null }];
    change(card);
    const words = text(await show(<LoyaltyCardScreen />));
    expect(words).toContain("Last day for points is Jan 10, 2027");
    expect(words.includes("Use your rewards by Mar 11, 2027")).toBe(says);
  });

  describe.each([
    [true, "Counts toward your loyalty card"],
    [false, "You have a reward with Lantern Room"],
  ])("the event line where counts is %s", (counts, title) => {
    const say = async (mine: object): Promise<string> => {
      const { offer } = answers.loyalty_offer as any;
      // Points enough for one, a full balance or none: the state decides, never the numbers.
      Object.assign(offer, { counts, programs: counts ? offer.programs : [], line: "SERVER WORDS" });
      Object.assign(offer.mine, { kind: "points", have: 210, held: 0, need: 200, line: "SERVER WORDS", ...mine });
      return text(await showLine());
    };
    it.each(states.slice(0, 4))("%s", async (_what, state, says) => {
      expect(await say(state)).toBe(`${title} | A free cocktail | ${says}`);
    });
    it("one ready, whatever is on the balance", async () => {
      expect(await say({ state: "ready", kind: "visits", have: 0, need: 6 })).toBe(`${title} | A free cocktail · Ready to use`);
    });
    it("one being handed over", async () => {
      expect(await say({ state: "held", held: 200 })).toBe(
        `${title} | You're using a reward | It costs 200 points. They only leave your card when staff hand it over.`,
      );
    });
    it("a full card's reward being handed over sets no points aside, and still says so", async () => {
      expect(await say({ state: "held", kind: "visits", have: 0, need: 6 })).toBe(`${title} | You're using a reward`);
    });
    it("enough on the balance is never called ready without the state", async () => {
      if (counts) expect(await say({ state: "collecting" })).not.toMatch(/Ready|to go/);
      else {
        await say({ state: "collecting" });
        expect(mounted[mounted.length - 1].toJSON()).toBeNull();
      }
    });
  });
});

describe("every word on these screens", () => {
  // FAILS ON REVERT: hold a heading at its usual size while the words under it grow past it.
  it("a heading is never smaller than the words under it, at any text size", async () => {
    const { Dimensions } = require("react-native");
    const { LoyaltyText } = require("../loyaltyText");
    const usual = Dimensions.get("window");
    for (const width of [320, 375, 393, 402, 430]) {
      for (const fontScale of [0.882, 1, 1.353, 1.786, 2.143, 2.643, 3.143, 3.571]) {
        act(() => Dimensions.set({ window: { ...usual, width, fontScale } }));
        const drawn = async (size: number, words: string): Promise<number> => {
          const screen = await show(<LoyaltyText style={{ fontSize: size }}>{words}</LoyaltyText>);
          const [node] = screen.root.findAll((one: Node) => one.props.maxFontSizeMultiplier !== undefined && one.props.lineBreakStrategyIOS);
          return size * Math.min(fontScale, node.props.maxFontSizeMultiplier);
        };
        expect(await drawn(32, "Your cards")).toBeGreaterThanOrEqual(await drawn(15, "Your cards"));
        expect(await drawn(24, "Your cards")).toBeGreaterThanOrEqual(await drawn(17, "Your cards"));
      }
    }
    act(() => Dimensions.set({ window: usual }));
  });
  it("nothing scrolls behind the clock: the page itself stops under it", async () => {
    const screen = await show(<LoyaltyCardScreen />);
    const [scroller] = screen.root.findAll((node: Node) => node.props.contentInsetAdjustmentBehavior === "never");
    const flat = (style: unknown): any => Object.assign({}, ...[style].flat(5).filter(Boolean) as object[]);
    expect(parseFloat(flat(scroller.parent?.props.style).paddingTop)).toBe(47);
    expect(parseFloat(flat(scroller.props.contentContainerStyle).paddingTop)).toBeLessThan(47);
  });
  // FAILS ON REVERT: keep a reward's button beside its words in large text, or break a long name at ordinary text.
  it("a reward's button goes under its words in larger text, or when a name needs the line", async () => {
    const { Dimensions, View } = require("react-native");
    const usual = Dimensions.get("window");
    const flat = (style: unknown): any => Object.assign({}, ...[style].flat(9).filter(Boolean) as object[]);
    const shapes = async (fontScale: number): Promise<string[]> => {
      act(() => Dimensions.set({ window: { ...usual, width: 402, fontScale } }));
      client.clear();
      const screen = await show(<LoyaltyCardScreen />);
      return screen.root
        .findAll((node: Node) => node.type === View && flat(node.props.style).minHeight === 60)
        .map((node: Node) => flat(node.props.style).flexDirection);
    };
    const ordinary = await shapes(1);
    expect(ordinary).toContain("row");
    expect(new Set(await shapes(1.5))).toEqual(new Set(["column"]));
    // A name with no room beside the button, at ordinary text.
    for (const one of (answers.loyalty_card as any).card.rewards) one.title = "Complimentarychampagnereception";
    expect(await shapes(1)).toContain("column");
    act(() => Dimensions.set({ window: usual }));
  });
  it("starts on the same side, whatever the language", async () => {
    const screen = await show(<LoyaltyCardScreen />);
    const words = screen.root.findAll(
      (node: Node) => typeof node.type === "string" && node.children.some((c: any) => typeof c === "string"),
    );
    expect(words.length).toBeGreaterThan(10);
    const loose = words.filter((node: Node) => !/textAlign/.test(String(node.props.className)));
    expect(loose).toHaveLength(0);
    // What keeps words together on screen is not read out.
    const labels = screen.root.findAll((node: Node) => typeof node.type === "string").map((node: Node) => String(node.props["aria-label"] ?? ""));
    expect(labels).toContain("210 points");
  });
});

describe("what stays on the phone", () => {
  const query = (queryKey: unknown) => ({ queryKey, state: { status: "success", data: {} } });
  it("goes with the person who signed out, and offers are never written down", () => {
    for (const key of [loyaltyKeys.cards(USER), loyaltyKeys.card(USER, CARD)]) {
      expect(shouldRemoveForAuthChange(key, null)).toBe(true);
      expect(shouldRemoveForAuthChange(key, "50220000-0000-4000-8000-0000000000bb")).toBe(true);
      expect(shouldRemoveForAuthChange(key, USER)).toBe(false);
    }
    expect(shouldDehydrateMinglaQuery(query(loyaltyKeys.cards(USER)) as never, USER)).toBe(true);
    expect(shouldDehydrateMinglaQuery(query(loyaltyOfferKeys.offer(USER, "b1", "e1")) as never, USER)).toBe(false);
  });
});
