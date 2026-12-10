/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * #4842 — Creators add their bank first, and their rates use only that bank's currency.
 *
 *   - Setup order: Payout account is step 1 everywhere (setupNav, programNav).
 *   - Rates: no currency chips. One line names the bank's country and currency,
 *     and every save sends the bank's currency.
 *   - Rates, no bank: the notice and "Add your bank", which opens the payout step.
 *   - Rates in another currency: "Reprice in NGN", the banner, an empty price on
 *     open, and Continue stays locked until a matching rate exists. Turning such
 *     a rate off keeps its own currency.
 *   - M2: a gig the bank can't receive says so, with no Send interest button.
 *   - The server's refusals read in plain words with the bank's currency.
 *
 * Runs under app-mobile/jest.issue2774.render.cjs.
 */
import React from "react";

const TestRenderer =
  // @ts-expect-error react-test-renderer ships without declarations here.
  require("react-test-renderer") as typeof import("react-test-renderer");
const { act } = TestRenderer;

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
  configurable: true,
  value: true,
});

type QueryResult = { data?: unknown; isLoading: boolean; isError: boolean; error?: unknown; refetch: () => void };
const mockQueries: Record<string, QueryResult> = {};
const mockPush = jest.fn();
const mockReplace = jest.fn();
const mockBack = jest.fn();
const mockSavePackage = jest.fn();
const mockSendInterest = jest.fn();

jest.mock("expo-router", () => ({
  useRouter: () => ({ push: mockPush, replace: mockReplace, back: mockBack, canGoBack: () => true }),
  useLocalSearchParams: () => ({ gigId: "gig-1" }),
}));

jest.mock("@tanstack/react-query", () => ({
  useQuery: ({ queryKey }: { queryKey: readonly unknown[] }) =>
    mockQueries[queryKey.join("/")] ?? { data: undefined, isLoading: false, isError: false, refetch: jest.fn() },
  useQueryClient: () => ({ invalidateQueries: jest.fn(() => Promise.resolve()), fetchQuery: jest.fn() }),
}));

jest.mock("../../../services/supabase", () => ({ supabase: { from: jest.fn() } }));
jest.mock("../../../services/postHogService", () => ({ postHogService: { capture: jest.fn() } }));

jest.mock("../../../services/creatorProgramService", () => ({
  creatorProgramService: {
    status: jest.fn(),
    savePackage: (...args: unknown[]) => mockSavePackage(...args),
  },
  setupChecks: (status: { checks?: unknown[] } | null | undefined) => status?.checks ?? [],
}));

jest.mock("../../../services/creatorGigsService", () => ({
  creatorGigsService: { detail: jest.fn(), home: jest.fn(), saveGig: jest.fn(), sendInterest: (...args: unknown[]) => mockSendInterest(...args), changeInterestPrice: jest.fn(), withdrawInterest: jest.fn() },
}));

jest.mock("../../../services/payoutService", () => ({
  payoutService: { status: jest.fn() },
  payoutCountry: (code: string | null | undefined) =>
    code === "NG" ? { code: "NG", name: "Nigeria", currency: "NGN" }
      : code === "GB" ? { code: "GB", name: "United Kingdom", currency: "GBP" } : null,
}));

jest.mock("react-native", () => {
  const actual = jest.requireActual("react-native");
  return { ...actual, Alert: { alert: jest.fn() } };
});

jest.mock("../../programs/ProgramPickers", () => {
  const ReactActual = jest.requireActual("react");
  return { Chip: (props: Record<string, unknown>) => ReactActual.createElement("Chip", props) };
});

jest.mock("../../programs/VideoTile", () => ({ VideoTile: () => null, playPublicVideo: jest.fn() }));
jest.mock("../../programs/useProgramRefresh", () => ({ useRefreshOnFocus: () => undefined }));
jest.mock("../../ui/Icon", () => ({ Icon: () => null }));
jest.mock("../contract/contractWords", () => ({ sectionWord: (k: string) => k }));

jest.mock("../../programs/ProgramUi", () => {
  const ReactActual = jest.requireActual("react");
  const h = ReactActual.createElement;
  const host = (name: string) => (props: Record<string, unknown>) => h(name, props, props.children as React.ReactNode);
  return {
    programStyles: {},
    PROGRAM_COLORS: {},
    ProgramScreen: ({ children, footer }: { children: React.ReactNode; footer?: React.ReactNode }) =>
      h("Screen", null, h("ScreenBody", null, children), footer ? h("ScreenFooter", null, footer) : null),
    ProgramSheet: ({ visible, children, footer }: { visible: boolean; children: React.ReactNode; footer?: React.ReactNode }) =>
      visible ? h("Sheet", null, h("SheetBody", null, children), footer ? h("SheetFooter", null, footer) : null) : null,
    ProgramButton: host("ProgramButton"),
    ProgramField: host("ProgramField"),
    ProgramLoading: host("ProgramLoading"),
    ProgramLoadError: host("ProgramLoadError"),
    ProgramNotice: host("ProgramNotice"),
    ProgramCard: host("ProgramCard"),
    ProgramRow: host("ProgramRow"),
    ProgramPill: host("ProgramPill"),
    ProgramEmpty: host("ProgramEmpty"),
  };
});

const CreatorRatesStep = require("../../../../app/creator/setup/rates").default;
const CreatorGigScreen = require("../../../../app/creator/gig/[gigId]").default;
const { SETUP_STEPS, stepTitle } = require("../setupNav");
const { nextSetupNav } = require("../../programs/programNav");
const { programErrorText } = require("../../../services/programResult");

type Renderer = import("react-test-renderer").ReactTestRenderer;
type Instance = import("react-test-renderer").ReactTestInstance;

function ok(data: unknown): QueryResult {
  return { data, isLoading: false, isError: false, refetch: jest.fn() };
}

async function mount(element: React.ReactElement): Promise<Renderer> {
  let renderer: Renderer | null = null;
  await act(async () => {
    renderer = TestRenderer.create(element);
  });
  return renderer as unknown as Renderer;
}

const all = (root: Instance, type: string): Instance[] => root.findAll((n) => (n.type as unknown) === type);
const only = (root: Instance, type: string): Instance => root.find((n) => (n.type as unknown) === type);
const button = (root: Instance, label: string): Instance =>
  root.find((n) => (n.type as unknown) === "ProgramButton" && n.props.label === label);
const texts = (root: Instance): string[] =>
  root.findAll((n) => typeof n.children?.[0] === "string").map((n) => n.children.join(""));

const NG_BANK = { connected: true, summary: "GTBank · ending 1234", countryCode: "NG", pending: false };
const usdRate = {
  id: "pkg-usd", format_key: "date_idea", platforms: ["instagram", "tiktok"], price_minor: 15000, currency: "USD",
  turnaround_days: 3, includes_usage_days: 90, extra_usage_price_minor: null, active: true, needs_reprice: true,
};

beforeEach(() => {
  for (const key of Object.keys(mockQueries)) delete mockQueries[key];
  mockPush.mockReset(); mockReplace.mockReset(); mockBack.mockReset();
  mockSavePackage.mockReset(); mockSavePackage.mockResolvedValue({ ok: true });
});

describe("#4842 setup order", () => {
  it("puts the bank first everywhere", () => {
    expect(SETUP_STEPS).toEqual(["payout", "profile", "rates", "showcase", "socials", "agreement"]);
    expect(stepTitle("payout")).toBe("Payout account 1/6");
    expect(stepTitle("profile")).toBe("Your profile 2/6");
    expect(nextSetupNav("payout")).toEqual({ kind: "push", href: "/creator/setup/payout" });
  });
});

describe("#4842 rates step", () => {
  it("with no bank, shows the notice and 'Add your bank', which opens the payout step", async () => {
    mockQueries["creator/status"] = ok({ profile: true, packages: [] });
    mockQueries["creator/payout"] = ok({ connected: false, summary: "Not connected", countryCode: null, pending: false });
    const r = await mount(React.createElement(CreatorRatesStep));
    const notices = all(only(r.root, "ScreenBody"), "ProgramNotice");
    expect(notices.map((n) => n.props.text)).toEqual(["Add your bank first. Your rates use your bank’s currency."]);
    expect(all(r.root, "ProgramRow")).toHaveLength(0);
    await act(async () => { button(only(r.root, "ScreenFooter"), "Add your bank").props.onPress(); });
    expect(mockPush).toHaveBeenCalledWith("/creator/setup/payout");
  });

  it("with a Nigerian bank: no currency chips, the currency line, and a save in NGN", async () => {
    mockQueries["creator/status"] = ok({ profile: true, packages: [] });
    mockQueries["creator/payout"] = ok(NG_BANK);
    const r = await mount(React.createElement(CreatorRatesStep));
    expect(texts(r.root)).toContain("Paid to your bank in Nigeria, so your rates are in NGN.");
    await act(async () => { all(r.root, "ProgramRow")[0].props.onPress(); });
    const sheet = only(r.root, "Sheet");
    const chipLabels = all(sheet, "Chip").map((c) => String(c.props.label));
    for (const currency of ["USD", "NGN", "GBP", "EUR", "CAD"]) expect(chipLabels.some((l) => l.includes(currency))).toBe(false);
    expect(texts(sheet)).not.toContain("Currency");
    const price = only(sheet, "ProgramField");
    expect(price.props.suffix).toBe("NGN");
    await act(async () => { price.props.onChangeText("150000"); });
    await act(async () => { button(only(r.root, "SheetFooter"), "Save rate").props.onPress(); await new Promise((res) => setTimeout(res, 0)); });
    expect(mockSavePackage).toHaveBeenCalledWith(expect.objectContaining({ currency: "NGN", active: true }));
  });

  it("a rate in another currency shows 'Reprice in NGN', the banner, opens empty, and does not count", async () => {
    mockQueries["creator/status"] = ok({ profile: true, packages: [usdRate] });
    mockQueries["creator/payout"] = ok(NG_BANK);
    const r = await mount(React.createElement(CreatorRatesStep));
    const body = only(r.root, "ScreenBody");
    expect(all(body, "ProgramNotice").map((n) => n.props.text)).toContain("Your bank pays in NGN. Set these rates in NGN so hosts can book you.");
    const row = all(body, "ProgramRow").find((n) => n.props.title === "Date idea");
    expect(row).toBeDefined();
    expect(row?.props.value).toBeUndefined();
    expect(row?.props.right?.props.label).toBe("Reprice in NGN");
    expect(button(only(r.root, "ScreenFooter"), "Set at least one rate").props.disabled).toBe(true);
    await act(async () => { row?.props.onPress(); });
    expect(only(only(r.root, "Sheet"), "ProgramField").props.value).toBe("");
    // Turning it off is always allowed and keeps the rate's own currency and price.
    await act(async () => { button(only(r.root, "SheetFooter"), "Stop offering this format").props.onPress(); await new Promise((res) => setTimeout(res, 0)); });
    expect(mockSavePackage).toHaveBeenCalledWith(expect.objectContaining({ currency: "USD", priceMinor: 15000, active: false }));
  });

  it("the server's refusals name the bank's currency", () => {
    expect(programErrorText(new Error("package_currency_mismatch:NGN"))).toBe("Your rates must be in NGN.");
    expect(programErrorText(new Error("payout_required"))).toBe("Add your bank first.");
    expect(programErrorText(new Error("creator_cannot_be_paid:GBP"))).toBe("This creator can’t be paid in GBP.");
  });
});

describe("#4842 M2 a gig the bank can't receive", () => {
  const gig = {
    id: "gig-1", title_public: "Rooftop supper club launch", brief_public: "A rooftop night", format_key: "night_out",
    deliverables: [], city_name: "London", category: "nightlife", shoot_window: { start: "2027-01-10", end: "2027-01-12" },
    post_by: "2027-01-20", usage_days: 90, sales_share_bps: null, slots_left: 2, currency: "GBP", pay_up_to_minor: 40000,
  };

  it("says why up front, with no Send interest button and a way back", async () => {
    mockQueries["creator/gig/gig-1"] = ok({ ...gig, can_be_paid: false });
    mockQueries["creator/status"] = ok({ profile: true, verification: "verified", packages: [{ ...usdRate, format_key: "night_out", currency: "NGN", needs_reprice: false }] });
    mockQueries["creator/home"] = ok({ interests: [], saved: [] });
    const r = await mount(React.createElement(CreatorGigScreen));
    expect(all(r.root, "ProgramNotice").map((n) => n.props.text)).toContain("This gig pays in GBP, which your bank can’t receive.");
    const labels = all(only(r.root, "ScreenFooter"), "ProgramButton").map((b) => b.props.label);
    expect(labels).toEqual(["Back to gigs"]);
    await act(async () => { button(only(r.root, "ScreenFooter"), "Back to gigs").props.onPress(); });
    expect(mockBack).toHaveBeenCalled();
  });

  it("a gig the bank can receive keeps the interest button", async () => {
    mockQueries["creator/gig/gig-1"] = ok({ ...gig, can_be_paid: true });
    mockQueries["creator/status"] = ok({ profile: true, verification: "verified", packages: [{ ...usdRate, format_key: "night_out", currency: "GBP", needs_reprice: false }] });
    mockQueries["creator/home"] = ok({ interests: [], saved: [] });
    const r = await mount(React.createElement(CreatorGigScreen));
    expect(all(only(r.root, "ScreenFooter"), "ProgramButton").map((b) => b.props.label)).toEqual(["I’m interested"]);
  });

  it("I1-I4: a GBP rate on a USD gig is typed, checked and sent in USD, and starts empty", async () => {
    mockSendInterest.mockReset(); mockSendInterest.mockResolvedValue({ ok: true });
    mockQueries["creator/gig/gig-1"] = ok({ ...gig, currency: "USD", pay_up_to_minor: 50000, can_be_paid: true });
    mockQueries["creator/status"] = ok({ profile: true, verification: "verified", packages: [{ ...usdRate, id: "pkg-gbp", format_key: "night_out", price_minor: 30000, currency: "GBP", needs_reprice: false }] });
    mockQueries["creator/home"] = ok({ interests: [], saved: [] });
    const r = await mount(React.createElement(CreatorGigScreen));
    await act(async () => { button(only(r.root, "ScreenFooter"), "I’m interested").props.onPress(); });
    const field = all(only(r.root, "Sheet"), "ProgramField").find((f) => f.props.label === "Your price") as Instance;
    expect(field.props.prefix).toBe("$");
    expect(field.props.suffix).toBe("USD");
    expect(field.props.value).toBe("");
    expect(field.props.hint).toContain("Your saved rate is £300. This gig pays in USD.");
    await act(async () => { field.props.onChangeText("250"); });
    await act(async () => { button(only(r.root, "SheetFooter"), "Send interest").props.onPress(); await new Promise((res) => setTimeout(res, 0)); });
    expect(mockSendInterest).toHaveBeenCalledWith("gig-1", "pkg-gbp", 25000, "");
  });

  it("I2: a rate in the gig's currency still prefills", async () => {
    mockQueries["creator/gig/gig-1"] = ok({ ...gig, currency: "GBP", pay_up_to_minor: 40000, can_be_paid: true });
    mockQueries["creator/status"] = ok({ profile: true, verification: "verified", packages: [{ ...usdRate, id: "pkg-gbp", format_key: "night_out", price_minor: 30000, currency: "GBP", needs_reprice: false }] });
    mockQueries["creator/home"] = ok({ interests: [], saved: [] });
    const r = await mount(React.createElement(CreatorGigScreen));
    await act(async () => { button(only(r.root, "ScreenFooter"), "I’m interested").props.onPress(); });
    const field = all(only(r.root, "Sheet"), "ProgramField").find((f) => f.props.label === "Your price") as Instance;
    expect(field.props.suffix).toBe("GBP");
    expect(field.props.value).not.toBe("");
    expect(field.props.hint).not.toContain("This gig pays in");
  });
});
