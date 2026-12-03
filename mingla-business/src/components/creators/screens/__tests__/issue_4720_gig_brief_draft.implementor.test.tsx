/**
 * #4720 — the creator brief ("Hire a creator" / "Edit gig") had no draft:
 * the form lived in screen state only, and Close or Back threw the host's
 * writing away without a word.
 *
 * WHAT RUNS: the real brief screen, the real draft helpers
 * (src/components/programs/gigBriefDraft.ts) over AsyncStorage's shipped jest
 * mock, and the real unsaved-changes guard. The kit's controls and showAlert
 * are stand-ins so the leave choices can be pressed.
 *
 * FAILS-ON-REVERT: delete the draft load / save effects from the screen and
 * "writing survives leaving" fails (no draft stored, nothing restored);
 * delete `requestLeave` and "Close asks first" fails (no choice is offered).
 *
 *   cd mingla-business && npx jest --maxWorkers=2 \
 *     src/components/creators/screens/__tests__/issue_4720_gig_brief_draft.implementor.test.tsx
 */
/* eslint-disable @typescript-eslint/no-require-imports, import/first */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import React from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function mockLeaf(name: string) {
  const R = jest.requireActual<typeof React>("react");
  return (props: Record<string, unknown>) => R.createElement(name, props, props.children as React.ReactNode);
}
const mockBack = jest.fn();
const mockReplace = jest.fn();
type AlertButton = { text?: string; style?: string; onPress?: () => void | Promise<void> };
const mockShowAlert = jest.fn<(title: string, message?: string, buttons?: AlertButton[]) => void>();
jest.mock("expo-router", () => ({
  useRouter: () => ({ back: () => mockBack(), replace: (...a: unknown[]) => mockReplace(...a), canGoBack: () => true }),
}));
jest.mock("../../../../context/AuthContext", () => ({ useAuth: () => ({ user: { id: "user-1" } }) }));
jest.mock("../../../ui/showAlert", () => ({
  showAlert: (title: string, message?: string, buttons?: AlertButton[]) => mockShowAlert(title, message, buttons),
}));
jest.mock("../../../../hooks/useResponsiveLayout", () => ({ useResponsiveLayout: () => ({ isWideDesktop: false }) }));
jest.mock("../../../programs/useProgramParams", () => ({
  useProgramParams: () => ({
    brandId: "brand-lantern",
    params: { listingKind: "event", listingId: "event-1" },
    brand: { id: "brand-lantern", displayName: "Lantern Room", slug: "lantern-room" },
    currency: "USD",
  }),
}));
jest.mock("../../../programs/ProgramKit", () => ({
  Chip: mockLeaf("mock-chip"),
  FieldError: mockLeaf("mock-field-error"),
  ListGroup: mockLeaf("mock-list-group"),
  ListRow: mockLeaf("mock-list-row"),
  Muted: mockLeaf("mock-muted"),
  ProgramLoading: mockLeaf("mock-loading"),
  ProgramScreen: mockLeaf("mock-program-screen"),
  SectionLabel: mockLeaf("mock-section-label"),
  Segmented: mockLeaf("mock-segmented"),
  SheetBody: mockLeaf("mock-sheet-body"),
}));
jest.mock("../../../programs/ProgramSheet", () => ({ ProgramSheet: () => null }));
jest.mock("../../../programs/TimeField", () => ({ TimeField: mockLeaf("mock-time") }));
jest.mock("../../../ui/Button", () => ({ Button: mockLeaf("mock-button") }));
jest.mock("../../../ui/Stepper", () => ({ Stepper: mockLeaf("mock-stepper") }));
jest.mock("../../../ui/DateField", () => ({ DateField: mockLeaf("mock-date") }));
jest.mock("../../../ui/NumberStepper", () => ({ NumberStepper: mockLeaf("mock-number") }));
jest.mock("../../../ui/Input", () => ({ Input: mockLeaf("mock-input") }));
jest.mock("../../../marketing/marketingSubNavTabs", () => ({ blastHubHref: () => "/(tabs)/marketing/creators" }));
jest.mock("../../../../services/creatorGigsService", () => ({
  creatorGigsService: { hostHome: async () => ({ gigs: [] }), saveGig: jest.fn() },
  fetchGigCities: async () => [{ id: "city-lagos", name: "Lagos", country: "Nigeria" }],
}));
jest.mock("../../../../services/promoteListingService", () => ({
  fetchPromoteListing: async () => ({ kind: "event", title: "Rooftop night", startDay: "2027-01-10", cityName: "Lagos" }),
  matchCity: (cities: { id: string; name: string }[], name: string | null) => cities.find((c) => c.name === name) ?? null,
}));

import AsyncStorage from "@react-native-async-storage/async-storage";
import { resetToastStoreForTest, useToastStore } from "../../../ui/toastStore";
import { unsavedWork } from "../../../../hooks/useUnsavedChangesGuard";
import { emptyBrief } from "../../../programs/gigBrief";
import {
  BRIEF_DRAFT_RESTORED,
  briefDraftKey,
  loadBriefDraft,
  parseBriefDraft,
  saveBriefDraft,
  serializeBriefDraft,
} from "../../../programs/gigBriefDraft";
const GigBriefEditor = (require("../GigBriefEditorScreen") as typeof import("../GigBriefEditorScreen")).default;

interface Node { type: unknown; props: Record<string, unknown>; findAll(p: (n: Node) => boolean): Node[] }
type Renderer = { root: Node; unmount(): void };
const TestRenderer = require("react-test-renderer") as {
  create(el: React.ReactElement): Renderer;
  act(cb: () => void | Promise<void>): Promise<void>;
};

const KEY = "gig-brief-draft-v1:user-1:brand-lantern:event:event-1:new";

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) {
    await TestRenderer.act(async () => {
      await Promise.resolve();
    });
  }
}
async function mount(): Promise<Renderer> {
  let renderer!: Renderer;
  await TestRenderer.act(async () => {
    renderer = TestRenderer.create(<GigBriefEditor />);
  });
  await settle();
  return renderer;
}
const title = (r: Renderer): Node => r.root.findAll((n) => n.type === "mock-input" && n.props.accessibilityLabel === "Gig title")[0]!;
const screen = (r: Renderer): Node => r.root.findAll((n) => n.type === "mock-program-screen")[0]!;
const typeTitle = async (r: Renderer, text: string): Promise<void> =>
  TestRenderer.act(async () => {
    (title(r).props.onChangeText as (v: string) => void)(text);
  });
const pressClose = async (r: Renderer): Promise<void> =>
  TestRenderer.act(async () => {
    (screen(r).props.onBack as () => void)();
  });
const lastAlertButtons = (): AlertButton[] | undefined =>
  mockShowAlert.mock.calls[mockShowAlert.mock.calls.length - 1]?.[2];
const choose = async (label: string): Promise<void> => {
  const buttons = lastAlertButtons() ?? [];
  const button = buttons.find((b) => b.text === label);
  expect(button).toBeDefined();
  await TestRenderer.act(async () => {
    await button?.onPress?.();
  });
};
const toasts = (): string[] => useToastStore.getState().toasts.map((t) => t.message);

beforeEach(async () => {
  await AsyncStorage.clear();
  mockBack.mockClear();
  mockReplace.mockClear();
  mockShowAlert.mockClear();
  unsavedWork.screens = 0;
  resetToastStoreForTest();
});

describe("#4720 draft helpers", () => {
  test("one key per account, brand, listing and gig; no account or brand, no key", () => {
    expect(briefDraftKey({ userId: "user-1", brandId: "brand-lantern", listingKind: "event", listingId: "event-1", gigId: null })).toBe(KEY);
    expect(briefDraftKey({ userId: "user-1", brandId: "brand-lantern", listingKind: "event", listingId: "event-1", gigId: "gig-9" })).toBe(
      "gig-brief-draft-v1:user-1:brand-lantern:event:event-1:gig-9",
    );
    expect(briefDraftKey({ userId: "user-2", brandId: "brand-lantern", listingKind: "event", listingId: "event-1", gigId: null })).not.toBe(KEY);
    expect(briefDraftKey({ userId: null, brandId: "brand-lantern", listingKind: "event", listingId: "event-1", gigId: null })).toBeNull();
    expect(briefDraftKey({ userId: "user-1", brandId: "", listingKind: "event", listingId: "event-1", gigId: null })).toBeNull();
  });

  test("a stored draft reads back over the opened brief; junk and wrong types are ignored", () => {
    const opened = { ...emptyBrief(), cityId: "city-lagos" };
    const written = { ...opened, title: "Rooftop night out", platforms: ["instagram", "tiktok"] as typeof opened.platforms };
    expect(parseBriefDraft(serializeBriefDraft(written), opened)).toEqual(written);
    expect(parseBriefDraft(null, opened)).toBeNull();
    expect(parseBriefDraft("not json", opened)).toBeNull();
    expect(parseBriefDraft(JSON.stringify({ v: 1 }), opened)).toBeNull();
    const mixed = parseBriefDraft(JSON.stringify({ form: { title: 42, briefPublic: "Golden hour", unknown: "x" } }), opened);
    expect(mixed).toEqual({ ...opened, briefPublic: "Golden hour" });
  });

  test("storage failures are quiet: nothing restored, no throw", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    // AsyncStorage's jest mock is already jest.fn(impl): spyOn returns that same
    // mock and mockRestore would wipe its storage implementation for every later
    // test. A one-shot rejection leaves the base implementation in place.
    jest.mocked(AsyncStorage.getItem).mockRejectedValueOnce(new Error("disk"));
    await expect(loadBriefDraft(KEY, emptyBrief())).resolves.toBeNull();
    jest.mocked(AsyncStorage.setItem).mockRejectedValueOnce(new Error("full"));
    await expect(saveBriefDraft(KEY, emptyBrief())).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });
});

describe("#4720 the brief screen keeps a draft and asks before leaving", () => {
  test("writing survives leaving: stored on leave, restored with a quiet cue on open", async () => {
    const first = await mount();
    await typeTitle(first, "Rooftop night out");
    await TestRenderer.act(async () => first.unmount());
    expect(JSON.parse((await AsyncStorage.getItem(KEY)) ?? "null")?.form?.title).toBe("Rooftop night out");

    const second = await mount();
    expect(title(second).props.value).toBe("Rooftop night out");
    expect(toasts()).toEqual([BRIEF_DRAFT_RESTORED]);
    // A restored draft is still unsaved work: it holds a brand switch.
    expect(unsavedWork.screens).toBe(1);
    await TestRenderer.act(async () => second.unmount());
  });

  test("an untouched brief leaves at once, with no draft and no question", async () => {
    const r = await mount();
    await pressClose(r);
    expect(mockShowAlert).not.toHaveBeenCalled();
    expect(mockBack).toHaveBeenCalledTimes(1);
    await TestRenderer.act(async () => r.unmount());
    expect(await AsyncStorage.getItem(KEY)).toBeNull();
    expect(toasts()).toEqual([]);
  });

  test("Close asks first: Keep editing stays, Discard leaves and drops the draft", async () => {
    const r = await mount();
    await typeTitle(r, "Rooftop night out");
    await pressClose(r);
    const labels = (lastAlertButtons() ?? []).map((b) => b.text);
    expect(labels).toEqual(["Keep editing", "Discard", "Save draft"]);
    expect(mockBack).not.toHaveBeenCalled();
    await choose("Discard");
    expect(mockBack).toHaveBeenCalledTimes(1);
    await TestRenderer.act(async () => r.unmount());
    expect(await AsyncStorage.getItem(KEY)).toBeNull();
  });

  test("Save draft keeps it on the device and leaves", async () => {
    const r = await mount();
    await typeTitle(r, "Rooftop night out");
    await pressClose(r);
    await choose("Save draft");
    expect(mockBack).toHaveBeenCalledTimes(1);
    expect(JSON.parse((await AsyncStorage.getItem(KEY)) ?? "null")?.form?.title).toBe("Rooftop night out");
    await TestRenderer.act(async () => r.unmount());
  });
});
