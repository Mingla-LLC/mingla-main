/**
 * #4718 — RENDERED proof that the Room / Place editor keeps the host's work.
 *
 * The pure rules are proved in the required suite
 * (`stayOfferingDraft.issue4718.test.ts`); this file proves the shipped editor
 * actually wires them: what the host typed survives an unmount, comes back on
 * the next open, can be thrown away with "Start over", is never restored over
 * a room that changed since, is refused locally when too long, and is gone
 * once the save lands or the host discards it.
 *
 * Run: cd mingla-business &&
 *   npx jest --config jest.issue1532.render.cjs --runInBand
 */
import React from "react";

interface RenderTreeNode {
  type: unknown;
  props: Record<string, unknown>;
  findAll: (predicate: (node: RenderTreeNode) => boolean) => RenderTreeNode[];
}
interface RenderTree {
  root: RenderTreeNode;
  unmount: () => void;
}
const TestRenderer = require("react-test-renderer") as {
  create: (element: React.ReactElement) => RenderTree;
  act: (callback: () => Promise<void> | void) => Promise<void>;
};

interface CapturedMutation {
  onMutate?: () => void;
  mutationFn: () => Promise<unknown>;
  onSuccess?: (data: unknown, variables?: unknown) => void;
  onError?: (error: unknown) => void;
}
let mockCaptured: CapturedMutation[] = [];
let mockCachedVersion: number | undefined;
jest.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({
    invalidateQueries: jest.fn(),
    setQueryData: jest.fn(),
    getQueryData: jest.fn(() =>
      mockCachedVersion === undefined
        ? undefined
        : { offerings: [{ id: "off-1", version: mockCachedVersion }] },
    ),
  }),
  useMutation: (options: CapturedMutation) => {
    mockCaptured.push(options);
    return {
      mutate: jest.fn(),
      mutateAsync: jest.fn(),
      isPending: false,
      isError: false,
      error: null,
      reset: jest.fn(),
    };
  },
}));

let mockIsWideDesktop = false;
jest.mock("../../../hooks/useResponsiveLayout", () => ({
  WIDE_DESKTOP_MIN_WIDTH: 1024,
  useResponsiveLayout: () => ({
    isWideDesktop: mockIsWideDesktop,
    isWeb: false,
    width: mockIsWideDesktop ? 1440 : 390,
  }),
}));
jest.mock("react-native-reanimated", () => {
  const RN = jest.requireActual("react-native");
  const ReactLocal = jest.requireActual("react");
  const passthrough =
    (Component: unknown) =>
    (props: Record<string, unknown>): unknown =>
      ReactLocal.createElement(Component, props);
  return {
    __esModule: true,
    default: {
      View: passthrough(RN.View),
      Text: passthrough(RN.Text),
      ScrollView: passthrough(RN.ScrollView),
      createAnimatedComponent: (Component: unknown) => Component,
    },
    Easing: {
      bezier: () => () => 0,
      linear: () => 0,
      out: (fn: unknown) => fn,
      in: (fn: unknown) => fn,
      inOut: (fn: unknown) => fn,
      ease: () => 0,
      cubic: () => 0,
    },
    cancelAnimation: () => undefined,
    runOnJS: (fn: unknown) => fn,
    useAnimatedStyle: (fn: () => unknown) => {
      try {
        return typeof fn === "function" ? fn() : {};
      } catch {
        return {};
      }
    },
    useReducedMotion: () => false,
    useSharedValue: (initial: unknown) => ({ value: initial }),
    withTiming: (value: unknown) => value,
    withSpring: (value: unknown) => value,
  };
});
jest.mock("../../../wrappers/SmartScrollView", () => {
  const RN = jest.requireActual("react-native");
  return { __esModule: true, ScrollView: RN.ScrollView, default: RN.ScrollView };
});
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock("../../venue/VenueReservationsModule", () => ({
  VenueReservationsModule: (): null => null,
}));
jest.mock("../../venue/VenueWaitlistModule", () => ({
  VenueWaitlistModule: (): null => null,
}));
jest.mock("../../venue/VenueMenuModule", () => ({
  VenueMenuModule: (): null => null,
}));

const mockCreateOffering = jest.fn();
jest.mock("../../../services/stayInventoryService", () => ({
  bulkCreateStayOfferings: jest.fn(),
  changeStayOfferingStatus: jest.fn(),
  createStayOffering: (...args: unknown[]) => mockCreateOffering(...args),
  attachStayOfferingMedia: jest.fn(),
  manageStayInventory: jest.fn(() => new Promise(() => undefined)),
  materializeStayPlaceWindows: jest.fn(),
  replaceStayOfferingFees: jest.fn(),
  replaceStayUnits: jest.fn(),
  removeStayOfferingMedia: jest.fn(),
  setStayOfferingPolicy: jest.fn(),
  setStayOfferingPrice: jest.fn(),
  updateStayOffering: jest.fn(),
  upsertStayPlaceSchedule: jest.fn(),
  upsertStayPlaceWindows: jest.fn(),
  upsertStayRoomNights: jest.fn(),
}));
jest.mock("../../../services/stayMediaService", () => ({
  pickStayOfferingPhotos: jest.fn(),
  stayOfferingMediaUrl: jest.fn(() => null),
  uploadStayOfferingPhoto: jest.fn(),
}));
jest.mock("../../../hooks/useStayInventory", () => ({
  stayInventoryKeys: {
    all: ["stay-inventory"],
    detail: (venueId: string) => ["stay-inventory", venueId],
  },
  useStayInventory: () => ({
    data: {
      settings: null,
      offerings: [],
      permissions: { canManageInventory: true, canManageFinance: true },
    },
    isLoading: false,
    isPending: false,
    isError: false,
    refetch: jest.fn(),
  }),
}));
jest.mock("../../../hooks/useBrandDiscoveryCurrency", () => ({
  useBrandDiscoveryCurrency: () => ({
    data: { authority: "settlement", canAcceptPaidReservations: true, currencyCode: "NGN" },
    isLoading: false,
    isError: false,
    refetch: jest.fn(),
  }),
}));

import AsyncStorage from "@react-native-async-storage/async-storage";

import { OfferingEditor, StayInventoryManager } from "../StayInventoryManager";
import { stayOfferingDraftKey } from "../stayOfferingDraft";

const VENUE = "venue-4718";
const NEW_KEY = stayOfferingDraftKey(VENUE, null);
const ROOM_KEY = stayOfferingDraftKey(VENUE, "off-1");

const EXISTING_ROOM = {
  id: "off-1",
  kind: "room" as const,
  name: "Ocean-view double",
  description: "A room",
  status: "draft" as const,
  version: 5,
  quantity: 2,
  capacity: null,
  max_guests: 2,
  confirmation_mode: "instant" as const,
  unit_naming_mode: "interchangeable" as const,
  inventory_basis: "pooled_units" as const,
  access_scope: "public" as const,
  amenities: ["Wi-Fi"],
  units: [],
  media: [],
  currentPrice: null,
  currentFees: [],
  currentPolicy: null,
};

const onClose = jest.fn();
const onDirtyChange = jest.fn();
const editor = (existing: typeof EXISTING_ROOM | null = null): React.ReactElement => (
  <OfferingEditor
    brandId="brand-4718"
    venueId={VENUE}
    existing={existing as never}
    canManageInventory
    canManageFinance
    onClose={onClose}
    onDirtyChange={onDirtyChange}
  />
);

const draftFields = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  kind: "room",
  bulk: false,
  name: "Kept suite",
  bulkNames: [],
  description: "Typed before the app was killed",
  quantity: "4",
  capacity: "10",
  maxGuests: "3",
  price: "",
  feeLabel: "",
  feeAmount: "",
  policy: "",
  noShowPercent: "0",
  amenities: ["Wi-Fi"],
  unitNames: [],
  confirmationMode: "request",
  namedUnits: false,
  sharedCapacity: false,
  overnightOnly: false,
  media: [{ storageObjectId: "uploaded-1", isCover: true }],
  ...over,
});

async function seed(key: string, over: Record<string, unknown> = {}): Promise<void> {
  await AsyncStorage.setItem(
    key,
    JSON.stringify({
      savedAt: Date.now() - 5 * 60_000,
      baseVersion: null,
      currencyCode: "NGN",
      fields: draftFields(),
      ...over,
    }),
  );
}

async function stored(key: string): Promise<Record<string, unknown> | null> {
  const text = await AsyncStorage.getItem(key);
  return text === null ? null : (JSON.parse(text) as Record<string, unknown>);
}

/** Let storage answer and the debounced write (300 ms) land. */
async function settle(ms = 400): Promise<void> {
  await TestRenderer.act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

async function mount(element: React.ReactElement): Promise<RenderTree> {
  let tree: RenderTree | null = null;
  await TestRenderer.act(async () => {
    tree = TestRenderer.create(element);
  });
  await settle(50);
  return tree as unknown as RenderTree;
}

async function unmount(tree: RenderTree): Promise<void> {
  await TestRenderer.act(() => {
    tree.unmount();
  });
}

const nodes = (tree: RenderTree): RenderTreeNode[] => tree.root.findAll(() => true);
const byTestId = (tree: RenderTree, testID: string): RenderTreeNode | undefined =>
  nodes(tree).find((node) => node.props?.testID === testID);

function input(tree: RenderTree, testID: string): RenderTreeNode {
  const node = nodes(tree).find(
    (candidate) =>
      candidate.props?.testID === testID && typeof candidate.props?.onChangeText === "function",
  );
  expect(node).toBeDefined();
  return node as RenderTreeNode;
}

async function type(tree: RenderTree, testID: string, value: string): Promise<void> {
  const node = input(tree, testID);
  await TestRenderer.act(() => {
    (node.props.onChangeText as (v: string) => void)(value);
  });
}

async function press(tree: RenderTree, testID: string): Promise<void> {
  const node = nodes(tree).find(
    (candidate) =>
      candidate.props?.testID === testID && typeof candidate.props?.onPress === "function",
  );
  expect(node).toBeDefined();
  await TestRenderer.act(() => {
    ((node as RenderTreeNode).props.onPress as () => void)();
  });
}

function latestSave(): CapturedMutation {
  const saves = mockCaptured.filter((entry) => typeof entry.onMutate === "function");
  expect(saves.length).toBeGreaterThan(0);
  return saves[saves.length - 1];
}

function text(tree: RenderTree): string {
  const chunks: string[] = [];
  for (const node of nodes(tree)) {
    const children = node.props?.children;
    if (typeof children === "string") chunks.push(children);
    if (Array.isArray(children)) {
      children.forEach((child) => typeof child === "string" && chunks.push(child));
    }
  }
  return chunks.join("\n");
}

beforeEach(async () => {
  await AsyncStorage.clear();
  mockCaptured = [];
  mockCachedVersion = undefined;
  mockIsWideDesktop = false;
  onClose.mockReset();
  onDirtyChange.mockReset();
  mockCreateOffering.mockReset();
});

describe("#4718 the editor keeps what the host typed", () => {
  it("survives an unmount the host never chose (the app killed, a reload)", async () => {
    const first = await mount(editor());
    await type(first, "stay-offering-name", "Garden suite");
    await type(first, "stay-offering-description", "Long text pasted from notes");
    await settle();
    // Positive control: the write happened before the "crash".
    expect((await stored(NEW_KEY))?.fields).toMatchObject({
      name: "Garden suite",
      description: "Long text pasted from notes",
    });
    await unmount(first);
    expect(await stored(NEW_KEY)).not.toBeNull();

    onDirtyChange.mockReset();
    const second = await mount(editor());
    await settle();
    expect(input(second, "stay-offering-name").props.value).toBe("Garden suite");
    expect(input(second, "stay-offering-description").props.value).toBe(
      "Long text pasted from notes",
    );
    // Restored work is unsaved work: the discard guard must still protect it.
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
    // Back within seconds (a resize moved the editor): restored quietly.
    expect(byTestId(second, "stay-offering-draft-note")).toBeUndefined();
    await unmount(second);
  });

  it("survives the editor moving between the page and a sheet on resize", async () => {
    mockIsWideDesktop = true;
    const wide = await mount(editor());
    await type(wide, "stay-offering-name", "Resize suite");
    await settle();
    await unmount(wide);
    mockIsWideDesktop = false;
    const narrow = await mount(editor());
    await settle();
    expect(input(narrow, "stay-offering-name").props.value).toBe("Resize suite");
    await unmount(narrow);
  });

  it("says so after a longer gap, restores photos, and Start over throws it away", async () => {
    await seed(NEW_KEY);
    const tree = await mount(editor());
    await settle();
    expect(byTestId(tree, "stay-offering-draft-note")).toBeDefined();
    expect(text(tree)).toContain("We kept what you typed on this device.");
    expect(input(tree, "stay-offering-name").props.value).toBe("Kept suite");
    expect(text(tree)).toContain("1 photo");

    await press(tree, "stay-offering-draft-start-over");
    await settle();
    expect(input(tree, "stay-offering-name").props.value).toBe("");
    expect(text(tree)).toContain("0 photos");
    expect(byTestId(tree, "stay-offering-draft-note")).toBeUndefined();
    expect(await stored(NEW_KEY)).toBeNull();
    // Nothing typed since: nothing is written back.
    await settle();
    expect(await stored(NEW_KEY)).toBeNull();
    await unmount(tree);
  });

  it("never restores over a saved room that changed since, and says why", async () => {
    mockCachedVersion = 5;
    await seed(ROOM_KEY, { baseVersion: 4, fields: draftFields({ name: "Old edit" }) });
    const tree = await mount(editor(EXISTING_ROOM));
    await settle();
    expect(input(tree, "stay-offering-name").props.value).toBe("Ocean-view double");
    expect(text(tree)).toContain("This changed since you last edited it");
    expect(await stored(ROOM_KEY)).toBeNull();
    await unmount(tree);
  });

  it("restores a saved room's draft at the version the cache holds (a removed photo moved it)", async () => {
    // The editor was opened with version 5, but a photo removal moved the
    // cached room to 6 and the draft was written against 6.
    mockCachedVersion = 6;
    await seed(ROOM_KEY, { baseVersion: 6, fields: draftFields({ name: "After photo removal" }) });
    const tree = await mount(editor(EXISTING_ROOM));
    await settle();
    expect(input(tree, "stay-offering-name").props.value).toBe("After photo removal");
    await unmount(tree);
  });

  it("refuses an over-long description locally, keeps all of it, and sends nothing", async () => {
    const tree = await mount(editor());
    await type(tree, "stay-offering-name", "Suite");
    const pasted = "a".repeat(5001);
    await type(tree, "stay-offering-description", pasted);
    // Not cut: a hard maxLength would have dropped the end of the paste.
    expect(input(tree, "stay-offering-description").props.value).toBe(pasted);
    expect(input(tree, "stay-offering-description").props.maxLength).toBeUndefined();
    const counter = byTestId(tree, "stay-offering-description-counter");
    expect(counter?.props.children).toBe("5,001 / 5,000");

    await expect(latestSave().mutationFn()).rejects.toThrow(
      "The description is 1 character too long. Keep it to 5,000 characters.",
    );
    expect(mockCreateOffering).not.toHaveBeenCalled();
    await unmount(tree);
  });

  it("deletes the draft for good once the save lands", async () => {
    const tree = await mount(editor());
    await type(tree, "stay-offering-name", "Saved suite");
    await settle();
    expect(await stored(NEW_KEY)).not.toBeNull();
    await type(tree, "stay-offering-name", "Saved suite!");
    // A write is now pending; the save lands before it fires.
    await TestRenderer.act(() => {
      latestSave().onSuccess?.({ offerings: [] });
    });
    await settle();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(await stored(NEW_KEY)).toBeNull();
    await unmount(tree);
  });
});

describe("#4718 a deliberate close ends the draft", () => {
  it("Discard draft removes it; nothing writes it back", async () => {
    const tree = await mount(
      <StayInventoryManager brandId="brand-4718" venueId={VENUE} mode="inventory" />,
    );
    await press(tree, "stay-inventory-empty-add");
    await type(tree, "stay-offering-name", "Discard me");
    await settle();
    expect(await stored(NEW_KEY)).not.toBeNull();

    await press(tree, "stay-offering-cancel");
    await press(tree, "stay-offering-discard-confirm");
    await settle();
    expect(byTestId(tree, "stay-offering-name")).toBeUndefined();
    expect(await stored(NEW_KEY)).toBeNull();
    await unmount(tree);
  });
});
