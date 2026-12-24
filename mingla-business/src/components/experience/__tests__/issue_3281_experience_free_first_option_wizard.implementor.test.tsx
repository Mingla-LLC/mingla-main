// MINGLA-INVARIANT: I-3281-EXPERIENCE-WIZARD-OPTIONS-AS-ON-SCREEN | issue #3281 | The experience wizard continues past Pricing with a free first option beside a paid one, saves exactly the options on screen (the unsaved offering's starting row renamed in place, never a stray Standard), and writes them before the Add-ons editor opens so it lists what the host sees.
/**
 * issue #3281 live-check fixes 1, 2 and 4, through the real wizard.
 *
 * FAILS-ON-REVERT:
 *  - Fix 1: check the first option's amount again -> "Kids 0, Adult 5,000"
 *    stays on Pricing with "Set a valid price (or mark it free)".
 *  - Fix 2: drop the id adoption in ensureDraft -> the first saved option has
 *    no id, so the server deletes the starting row and makes a new one.
 *  - Fix 4: drop addOnsBeforeOpen -> the Add-ons card opens on the draft's
 *    stale starting row ("Standard · Free") with nothing written.
 *
 * Harness copied from issue_3281_experience_free_one_price_continue.implementor.test.tsx.
 */
import React from "react";

import { beforeEach, describe, expect, jest, test } from "@jest/globals";

// The Add-ons card is a probe here: the test reads the props the Pricing step
// gives it (beforeOpen is the wizard's "write the options first").
// #5023: the City report card reads through React Query, which this wizard mount does not provide.
jest.mock("../../cityReport/CityReportWizardCard", () => ({ CityReportWizardCard: (): null => null }));
jest.mock("../../addOns/AddOnsEntry", () => {
  const Probe = (props: Record<string, unknown>) =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("react").createElement("AddOnsEntryProbe", props);
  return { __esModule: true, default: Probe, AddOnsEntry: Probe };
});
(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

interface TestInstance {
  type: unknown;
  props: Record<string, unknown>;
  findAll: (predicate: (node: TestInstance) => boolean) => TestInstance[];
}
interface Renderer {
  root: TestInstance;
  toJSON: () => unknown;
  update: (node: React.ReactElement) => void;
  unmount: () => void;
}
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  create: (node: React.ReactElement) => Renderer;
  act: (fn: () => Promise<void> | void) => Promise<void>;
};
const { act } = TestRenderer;

// ---------------------------------------------------------------------------

type RpcResult = { data: unknown; error: { code?: string; message?: string } | null };
const mockRpc = jest.fn<(name: string, args: Record<string, unknown>) => Promise<RpcResult>>();
const mockFrom = jest.fn<(table: string) => unknown>();

// #4490 — the Where step's venue/space link has its own data (react-query);
// these wizard harnesses mount no QueryClient, so it renders nothing here.
jest.mock("../../venue/features/EventVenueSpacePicker", () => ({
  EventVenueSpacePicker: () => null,
}));
jest.mock("../../../services/supabase", () => ({
  supabase: {
    rpc: (name: string, args: Record<string, unknown>) => mockRpc(name, args),
    from: (table: string) => mockFrom(table),
  },
}));
const mockSetEventGuestPrivacy = jest.fn(async () => undefined);
jest.mock("../../../services/businessEvents", () => ({
  setEventGuestPrivacy: (...args: unknown[]) => mockSetEventGuestPrivacy(...(args as [])),
}));
jest.mock("../../../services/postHogService", () => ({
  postHogService: { capture: jest.fn() },
}));
const mockRouter = { push: jest.fn(), back: jest.fn(), replace: jest.fn() };
jest.mock("expo-router", () => ({ useRouter: () => mockRouter }));
jest.mock("../../../wrappers/useKeyboardIsVisible", () => ({
  useKeyboardIsVisible: () => false,
}));
jest.mock("../../../context/AuthContext", () => ({
  useAuth: () => ({ user: { id: "user-3645" } }),
}));
const BASE_BRAND = {
  id: "brand-3645",
  defaultPassTax: false,
  defaultPassMinglaFee: false,
  defaultPassServiceFee: false,
  takeRateBpsOverride: null,
  stripeStatus: "not_connected",
};
const mockBrandBox: { current: Record<string, unknown> } = {
  current: { ...BASE_BRAND },
};
jest.mock("../../../hooks/useCurrentBrand", () => ({
  useCurrentBrand: () => mockBrandBox.current,
}));
// The country field is the brand-creation one; here it is a probe so the test
// can "choose a country" the way a successful pick does.
jest.mock("../../brand/BrandPayoutCountryField", () => ({
  BrandPayoutCountryField: (props: Record<string, unknown>) =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("react").createElement("PayoutCountryFieldProbe", props),
}));
jest.mock("../../../hooks/useExperienceVenueDefault", () => ({
  useExperienceVenueDefault: () => ({ hasPrefill: false, defaultVenue: "" }),
}));
jest.mock("../../../hooks/useBrandTaxRegistration", () => ({
  useBrandTaxRegistration: () => ({ data: { hasActiveRegistration: false } }),
}));
jest.mock("../../../hooks/useExperienceDraftAdapter", () => ({
  useExperienceDraftAdapter: () => ({
    whenState: { whenMode: "single", date: "2030-06-01", doorsOpen: "19:00", endsAt: "22:00" },
    draftEvent: {},
    updateDraft: () => undefined,
    errors: [],
    showErrors: false,
    setShowErrors: () => undefined,
    isValid: true,
    toPayloadWhen: () => ({
      whenMode: "single",
      when: { date: "2030-06-01", doorsOpen: "19:00", endsAt: "22:00" },
      multiDates: null,
      recurrence_rules: null,
      timezone: "Europe/London",
    }),
  }),
}));
jest.mock("../../intel/createDeferredTurnoutIntelProvider", () => ({
  createDeferredTurnoutIntelProvider:
    () =>
    ({ children }: { children: React.ReactNode }) =>
      children,
}));
jest.mock("../../intel/useTurnoutFocusTarget", () => ({
  useTurnoutFocusTarget: () => false,
}));
jest.mock("../../intel/PrePublishIntelligenceSurfaces", () => ({
  PrePublishGateSheet: (): null => null,
}));
jest.mock("../../../utils/turnoutGateAnalytics", () => ({
  shouldTrackGatePublishedAnyway: () => false,
}));
jest.mock("../../ui/Button", () => ({
  Button: (props: Record<string, unknown>) =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("react").createElement("ButtonProbe", props),
}));
jest.mock("../../ui/Toast", () => ({
  Toast: (props: Record<string, unknown>) =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("react").createElement("ToastProbe", props),
}));
jest.mock("../../ui/Icon", () => ({ Icon: (): null => null }));
jest.mock("../../ui/Input", () => ({ Input: (): null => null }));
jest.mock("../../ui/Stepper", () => ({ Stepper: (): null => null }));
jest.mock("../../ui/GlassCard", () => ({
  GlassCard: (props: Record<string, unknown>) =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("react").createElement("GlassCardProbe", props, props.children),
}));
jest.mock("../../event/CreatorStep2When", () => ({ CreatorStep2When: (): null => null }));
jest.mock("../ExperienceCoverStep", () => ({ ExperienceCoverStep: (): null => null }));
jest.mock("../ExperienceStopsStep", () => ({ ExperienceStopsStep: (): null => null }));
jest.mock("../../pricing/LazyWhoCoversCostsSection", () => ({
  WhoCoversCostsSection: () =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("react").createElement("WhoCoversCostsSectionProbe", {}),
}));
jest.mock("../../offering/StripeBlockedCard", () => ({ StripeBlockedCard: (): null => null }));
jest.mock("../EditAfterPublishExperienceBanner", () => ({
  EditAfterPublishExperienceBanner: (props: Record<string, unknown>) =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("react").createElement("LiveEditBannerProbe", props),
}));
// The wizard imports the #1780 invite step, whose
// ConfirmDialog loads react-native-reanimated (unparseable under this ts-jest
// project), plus the invite flag and persisted-plan hooks. Stub them at the
// module boundary like the other steps above. Flag off with a settled, empty
// saved plan keeps the pre-#1780 step list and publish arguments this suite pins.
jest.mock("../../invites/InvitePeopleStep", () => ({
  InvitePeoplePublishConfirmation: (): null => null,
  InvitePeopleStep: (): null => null,
  InvitePlanReviewSummary: (): null => null,
  // #1780 [bundle budget] — the wizard reads the saved selection through this
  // module now. Report the SAME summary this file's useOfferingInvitePlan mock
  // already returns, so the wizard sees exactly what it saw when it called the
  // hook itself and no assertion below changes meaning.
  InvitePlanSummaryBridge: ({ onChange }: { onChange: (summary: unknown) => void }): null => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const ReactActual = require("react") as typeof import("react");
    const { useOfferingInvitePlanSummary } = jest.requireMock(
      "../../../hooks/useOfferingInvitePlan",
    ) as { useOfferingInvitePlanSummary: () => unknown };
    const summary = useOfferingInvitePlanSummary();
    ReactActual.useEffect(() => {
      onChange(summary);
    }, [onChange, summary]);
    return null;
  },
}));
jest.mock("../../../hooks/useFeatureFlag", () => {
  const settledOff = { data: false, isPending: false, isFetching: false, isError: false };
  return { useFeatureFlag: () => settledOff };
});
jest.mock("../../../hooks/useOfferingInvitePlan", () => {
  const settledIdle = { isPending: false, isFetching: false, isError: false };
  const emptyPlan = {
    eventId: "event-1780-empty",
    eventType: "experience",
    selectionRevision: 0,
    selectedCount: 0,
    brandPersonIds: [],
    selectionHash: "0".repeat(64),
    state: "draft",
    publishedSelectionRevision: null,
    updatedAt: null,
  };
  const summary = {
    plan: { ...settledIdle, data: emptyPlan },
    quote: { ...settledIdle, data: undefined },
    refreshAuthoritative: async () => ({ plan: emptyPlan, quote: null }),
  };
  return { useOfferingInvitePlanSummary: () => summary };
});
jest.mock("../../../hooks/useOrganiserTermsPublishGate", () => ({
  useOrganiserTermsPublishGate: () => ({
    blockPaidPublishUntilAccepted: () => false,
    gateElement: null,
  }),
  ORGANISER_TERMS_PUBLISH_RETRY_TOAST:
    "Accept the Organiser Terms, then tap Publish again.",
}));

import {
  ExperienceCreatorWizard,
  type ExperienceWizardInitialDraft,
} from "../ExperienceCreatorWizard";
import { ExperiencePricingStep } from "../ExperiencePricingStep";
import { emptyPriceOption, type ExperiencePriceOptionDraft } from "../experienceWizardTypes";

const host = (tree: Renderer, type: string): TestInstance[] =>
  tree.root.findAll((node) => node.type === type);
const press = async (node: TestInstance | undefined): Promise<void> => {
  expect(node).toBeDefined();
  await act(async () => {
    const result = ((node as TestInstance).props.onPress as () => unknown)();
    if (result instanceof Promise) await result;
  });
};
const pressButton = (tree: Renderer, label: string): Promise<void> =>
  press(host(tree, "ButtonProbe").find((n) => n.props.label === label));
const settle = async (): Promise<void> => {
  for (let i = 0; i < 3; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
  }
};
const toasts = (tree: Renderer): string[] =>
  host(tree, "ToastProbe")
    .filter((n) => n.props.visible !== false)
    .map((n) => String(n.props.message ?? ""));
const PUBLISH_RPC = "issue_1719_publish_experience_with_poster";


const stop = (i: number) => ({
  clientId: `stop-${i}`,
  placeId: `place-${i}`,
  placeName: `Stop ${i}`,
  address: `${i} High Street, Lagos`,
  city: "Lagos",
  region: null,
  countryCode: "NG",
  lat: 6.5 + i / 100,
  lng: 3.4,
  coordinatePrecision: "exact" as const,
  imageUrls: [],
  startTime: null,
  priceMajor: "0",
  description: `Stop ${i} is a lovely place to be.`,
});
// A new paid experience: the one starting price is not named yet (the host
// names prices on the Pricing step), so the up-front draft carries no prices
// and the server makes its placeholder row.
const seed = (): ExperienceWizardInitialDraft => ({
  title: "Live check add-ons",
  description: "Kids and adults, one evening.",
  intents: ["group-fun"] as never,
  locationMode: "single",
  pricingMode: "whole",
  stops: [stop(1)] as never,
  wholePriceMajor: "",
  priceOptions: [emptyPriceOption({ name: "", priceMajor: "", priceBasis: "person" })],
  isFree: false,
  capacity: "20",
  unlimited: false,
  pricingSwitches: { passTax: null, passMinglaFee: null, passServiceFee: null },
});

const themeChain = {
  select: () => themeChain,
  eq: () => themeChain,
  maybeSingle: () => Promise.resolve({ data: null, error: null }),
};

const mountAtPricing = async (): Promise<Renderer> => {
  let tree!: Renderer;
  await act(async () => {
    tree = TestRenderer.create(
      <ExperienceCreatorWizard brandId="brand-3645" onComplete={jest.fn()} initialDraft={seed()} />,
    );
  });
  for (let i = 0; i < 3; i += 1) {
    await pressButton(tree, "Continue");
    await settle();
  }
  return tree;
};

/** What the host types on Pricing: Kids free first, Adult paid second. */
const typeKidsThenAdult = async (tree: Renderer): Promise<void> => {
  const step = tree.root.findAll((n) => n.type === ExperiencePricingStep)[0];
  expect(step).toBeDefined();
  const props = step.props as {
    setPriceOptions: (fn: (prev: ExperiencePriceOptionDraft[]) => ExperiencePriceOptionDraft[]) => void;
    setWholePriceMajor: (v: string) => void;
  };
  await act(async () => {
    props.setPriceOptions((prev) => [
      { ...prev[0], name: "Kids", priceMajor: "0" },
      emptyPriceOption({ name: "Adult", priceMajor: "5000", priceBasis: "person" }),
    ]);
    props.setWholePriceMajor("0");
  });
  await settle();
};

type PriceOptionWire = { id?: string; name: string; price_cents: number };
const publishPayloads = (): Array<{ publish: boolean; payload: Record<string, unknown> }> =>
  mockRpc.mock.calls
    .filter((c) => c[0] === PUBLISH_RPC)
    .map((c) => ({ publish: c[1].p_publish as boolean, payload: c[1].p_payload as Record<string, unknown> }));

beforeEach(() => {
  mockRpc.mockReset();
  mockFrom.mockReset();
  mockFrom.mockImplementation(() => themeChain);
  mockRouter.push.mockReset();
  mockBrandBox.current = { ...BASE_BRAND };
  mockRpc.mockImplementation(async (name, args) => {
    if (name === "biz_create_experience") {
      // The server's placeholder row for a draft made without prices.
      return {
        data: { event: { id: "exp-3281" }, tickets: [{ id: "tt-start", name: "Standard", price_cents: 0 }] },
        error: null,
      };
    }
    if (name === PUBLISH_RPC) {
      const options = ((args.p_payload as { price_options?: PriceOptionWire[] }).price_options ?? []);
      return {
        data: {
          event: { id: "exp-3281" },
          tickets: options.map((o, i) => ({ id: o.id ?? `tt-new-${i}`, name: o.name })),
        },
        error: null,
      };
    }
    return { data: null, error: null };
  });
});

describe("#3281 Pricing: Kids free first, Adult paid second", () => {
  test("Continue passes Pricing, and the save sends exactly the options on screen", async () => {
    const tree = await mountAtPricing();
    const create = mockRpc.mock.calls.find((c) => c[0] === "biz_create_experience");
    expect(create).toBeDefined();
    expect((create as [string, Record<string, unknown>])[1].p_payload).not.toHaveProperty("price_options");

    await typeKidsThenAdult(tree);
    await pressButton(tree, "Continue");
    await settle();
    expect(toasts(tree).some((t) => /valid price/i.test(t))).toBe(false);
    expect(host(tree, "ButtonProbe").some((n) => n.props.label === "Save as draft")).toBe(true);

    await pressButton(tree, "Save as draft");
    await settle();
    const saves = publishPayloads();
    expect(saves).toHaveLength(1);
    const payload = saves[0].payload as { price_options: PriceOptionWire[]; whole_price_cents: number };
    // The draft's starting row IS Kids (renamed in place); Adult is new; no Standard.
    expect(payload.price_options).toEqual([
      expect.objectContaining({ id: "tt-start", name: "Kids", price_cents: 0 }),
      expect.objectContaining({ name: "Adult", price_cents: 500000 }),
    ]);
    expect(payload.price_options[1]).not.toHaveProperty("id");
    expect(payload.price_options.some((o) => o.name === "Standard")).toBe(false);
    // A free first option never makes the experience 0 for the server's gates.
    expect(payload.whole_price_cents).toBe(500000);
    await act(async () => tree.unmount());
  });
});

describe("#3281 Add-ons in the create wizard list the options on screen", () => {
  test("opening Add-ons first writes the options on screen, and later saves keep their rows", async () => {
    const tree = await mountAtPricing();
    await typeKidsThenAdult(tree);
    const card = host(tree, "AddOnsEntryProbe")[0];
    expect(card).toBeDefined();
    expect(card.props.eventId).toBe("exp-3281");
    const beforeOpen = card.props.beforeOpen as () => Promise<boolean>;
    let ready = false;
    await act(async () => {
      ready = await beforeOpen();
    });
    expect(ready).toBe(true);
    const sync = publishPayloads();
    expect(sync).toHaveLength(1);
    expect(sync[0].publish).toBe(false);
    expect((sync[0].payload.price_options as PriceOptionWire[]).map((o) => o.name)).toEqual(["Kids", "Adult"]);

    // The rows the server answered with stay on the options: the next save
    // edits them in place (an add-on linked to Adult keeps its link).
    await pressButton(tree, "Continue");
    await settle();
    await pressButton(tree, "Save as draft");
    await settle();
    const saves = publishPayloads();
    expect(saves).toHaveLength(2);
    expect((saves[1].payload.price_options as PriceOptionWire[]).map((o) => o.id)).toEqual([
      "tt-start",
      "tt-new-1",
    ]);
    await act(async () => tree.unmount());
  });

  test("an unnamed price keeps the editor closed and says why, writing nothing", async () => {
    const tree = await mountAtPricing();
    const card = host(tree, "AddOnsEntryProbe")[0];
    const beforeOpen = card.props.beforeOpen as () => Promise<boolean>;
    let ready = true;
    await act(async () => {
      ready = await beforeOpen();
    });
    expect(ready).toBe(false);
    expect(publishPayloads()).toHaveLength(0);
    expect(toasts(tree)).toContain("Give each price a name on the Pricing step before adding add-ons.");
    await act(async () => tree.unmount());
  });
});
