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
  update: (element: React.ReactElement) => void;
}
const TestRenderer = require("react-test-renderer") as {
  create: (element: React.ReactElement) => RenderTree;
  act: (callback: () => Promise<void> | void) => Promise<void>;
};

interface CapturedMutation {
  onMutate?: () => void;
  mutationFn: (variables?: unknown) => Promise<unknown>;
  onSuccess?: (data: unknown, variables?: unknown) => void;
  onError?: (error: unknown) => void;
}
let mockCaptured: CapturedMutation[] = [];
// What each `mutate` call was given (the save passes Save's committed list).
let mockMutateCalls: { options: CapturedMutation; variables: unknown }[] = [];
let mockSaveError: Error | null = null;
// A one-entry query cache: what the list (and the next open) reads.
let mockCache: unknown;
jest.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({
    invalidateQueries: jest.fn(),
    setQueryData: jest.fn((_key: unknown, value: unknown) => {
      mockCache = value;
    }),
    getQueryData: jest.fn(() => mockCache),
  }),
  useMutation: (options: CapturedMutation) => {
    mockCaptured.push(options);
    // The save (the only one with onMutate) can be put in a failed state.
    const error = typeof options.onMutate === "function" ? mockSaveError : null;
    return {
      mutate: jest.fn((variables?: unknown) => {
        mockMutateCalls.push({ options, variables });
      }),
      mutateAsync: jest.fn(),
      isPending: false,
      isError: error !== null,
      error,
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
const mockBulkCreate = jest.fn();
const mockManageInventory = jest.fn();
const mockUpdateOffering = jest.fn();
const mockReplaceFees = jest.fn();
const mockReplaceUnits = jest.fn();
const mockSetPrice = jest.fn();
const mockSetPolicy = jest.fn();
const mockRemoveMedia = jest.fn();
const mockAttachMedia = jest.fn();
jest.mock("../../../services/stayInventoryService", () => ({
  bulkCreateStayOfferings: (...args: unknown[]) => mockBulkCreate(...args),
  changeStayOfferingStatus: jest.fn(),
  createStayOffering: (...args: unknown[]) => mockCreateOffering(...args),
  attachStayOfferingMedia: (...args: unknown[]) => mockAttachMedia(...args),
  manageStayInventory: (...args: unknown[]) => mockManageInventory(...args),
  materializeStayPlaceWindows: jest.fn(),
  replaceStayOfferingFees: (...args: unknown[]) => mockReplaceFees(...args),
  replaceStayUnits: (...args: unknown[]) => mockReplaceUnits(...args),
  removeStayOfferingMedia: (...args: unknown[]) => mockRemoveMedia(...args),
  setStayOfferingPolicy: (...args: unknown[]) => mockSetPolicy(...args),
  setStayOfferingPrice: (...args: unknown[]) => mockSetPrice(...args),
  updateStayOffering: (...args: unknown[]) => mockUpdateOffering(...args),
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
// The brand's currency; null while it is still loading.
let mockCurrencyCode: string | null = "NGN";
jest.mock("../../../hooks/useBrandDiscoveryCurrency", () => ({
  useBrandDiscoveryCurrency: () => ({
    data: {
      authority: "settlement",
      canAcceptPaidReservations: true,
      currencyCode: mockCurrencyCode,
    },
    isLoading: false,
    isError: false,
    refetch: jest.fn(),
  }),
}));

import AsyncStorage from "@react-native-async-storage/async-storage";

import { OfferingEditor, StayInventoryManager } from "../StayInventoryManager";
import { stayOfferingDraftKey } from "../stayOfferingDraft";
import { ChipInput } from "../../ui/ChipInput";
import { NameBuilder } from "../../ui/NameBuilder";
import { clearStayOfferingDraftsFromDevice } from "../../../utils/clearStayOfferingDrafts";
import { noteStayDraftWipe } from "../../../utils/stayOfferingDraftStorageKey";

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
const editor = (
  existing: typeof EXISTING_ROOM | null = null,
  { canManageInventory = true }: { canManageInventory?: boolean } = {},
): React.ReactElement => (
  <OfferingEditor
    brandId="brand-4718"
    venueId={VENUE}
    existing={existing as never}
    canManageInventory={canManageInventory}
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

/** The cache as the server last answered: room "off-1" at `version`. */
function snapshot(version: number, over: Record<string, unknown> = {}): Record<string, unknown> {
  return { settings: null, offerings: [{ ...EXISTING_ROOM, version, ...over }] };
}
const landed = (version: number): { inventory: Record<string, unknown> } => ({
  inventory: snapshot(version),
});
const cachedVersion = (): number | undefined =>
  (mockCache as { offerings?: { version: number }[] } | undefined)?.offerings?.[0]?.version;

/** The photo removal: declared right after the save in the editor. */
function removeMediaMutation(): CapturedMutation {
  const save = latestSave();
  const removal = mockCaptured[mockCaptured.lastIndexOf(save) + 1];
  expect(removal).toBeDefined();
  expect(removal.onMutate).toBeUndefined();
  return removal;
}

beforeEach(async () => {
  await AsyncStorage.clear();
  // The own-writes log lives for the launch; a sign-out wipe empties it.
  noteStayDraftWipe();
  mockCaptured = [];
  mockCache = undefined;
  mockSaveError = null;
  mockBulkCreate.mockReset();
  mockManageInventory.mockReset();
  mockManageInventory.mockImplementation(() => new Promise(() => undefined));
  for (const mock of [
    mockUpdateOffering,
    mockReplaceFees,
    mockReplaceUnits,
    mockSetPrice,
    mockSetPolicy,
    mockRemoveMedia,
    mockAttachMedia,
  ]) {
    mock.mockReset();
  }
  mockCurrencyCode = "NGN";
  mockIsWideDesktop = false;
  onClose.mockReset();
  onDirtyChange.mockReset();
  mockCreateOffering.mockReset();
  mockMutateCalls = [];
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
    mockCache = snapshot(5);
    await seed(ROOM_KEY, { baseVersion: 4, fields: draftFields({ name: "Old edit" }) });
    const tree = await mount(editor(EXISTING_ROOM));
    await settle();
    expect(input(tree, "stay-offering-name").props.value).toBe("Ocean-view double");
    expect(text(tree)).toContain("This changed since you last edited it");
    expect(await stored(ROOM_KEY)).toBeNull();
    await unmount(tree);
  });

  it("a conflict with another device leaves the draft on the host's own version", async () => {
    mockCache = snapshot(5);
    const first = await mount(editor(EXISTING_ROOM));
    await type(first, "stay-offering-name", "A's edit");
    await settle();
    expect((await stored(ROOM_KEY))?.baseVersion).toBe(5);
    // Someone else saved v6; this device learns of it (a refetch, reconnect).
    mockUpdateOffering.mockRejectedValueOnce(new Error("stay_version_conflict"));
    await TestRenderer.act(async () => {
      await expect(latestSave().mutationFn()).rejects.toThrow("stay_version_conflict");
    });
    expect(mockUpdateOffering.mock.calls[0][0]).toMatchObject({ expectedVersion: 5 });
    mockCache = snapshot(6, { name: "Renamed elsewhere", description: "B's text" });
    await type(first, "stay-offering-name", "A's edit!");
    await settle();
    expect((await stored(ROOM_KEY))?.baseVersion).toBe(5);
    await unmount(first);

    // Reopened at v6 within seconds: B's change shows, A is told why.
    const reopened = await mount(
      editor({ ...EXISTING_ROOM, version: 6, name: "Renamed elsewhere", description: "B's text" }),
    );
    await settle();
    expect(input(reopened, "stay-offering-name").props.value).toBe("Renamed elsewhere");
    expect(input(reopened, "stay-offering-description").props.value).toBe("B's text");
    expect(text(reopened)).toContain("This changed since you last edited it");
    expect(await stored(ROOM_KEY)).toBeNull();
    await unmount(reopened);
  });

  it("keeps everything when the network drops after part of the save landed", async () => {
    mockCache = snapshot(5);
    const tree = await mount(editor(EXISTING_ROOM));
    await type(tree, "stay-offering-name", "Half saved");
    await type(tree, "stay-offering-price", "25000");
    await settle();
    // The room's own fields land (v6); the next write never reaches Mingla.
    mockUpdateOffering.mockResolvedValueOnce(landed(6));
    mockSetPrice.mockRejectedValueOnce(new TypeError("Network request failed"));
    await TestRenderer.act(async () => {
      await expect(latestSave().mutationFn()).rejects.toThrow("Network request failed");
    });
    await settle();
    // The landed write is in the cache and under the draft at once.
    expect(cachedVersion()).toBe(6);
    expect((await stored(ROOM_KEY))?.baseVersion).toBe(6);

    // Retrying here sends the version the host's own write made.
    mockUpdateOffering.mockResolvedValueOnce(landed(7));
    mockSetPrice.mockResolvedValueOnce(landed(8));
    mockReplaceFees.mockResolvedValueOnce(landed(9));
    await TestRenderer.act(async () => {
      await latestSave().mutationFn();
    });
    expect(mockUpdateOffering.mock.calls[1][0]).toMatchObject({ expectedVersion: 6 });
    expect(mockSetPrice.mock.calls[1][0]).toMatchObject({ expectedVersion: 7 });
    await unmount(tree);
  });

  it("restores the typed price after a dropped save, on the next open", async () => {
    mockCache = snapshot(5);
    const tree = await mount(editor(EXISTING_ROOM));
    await type(tree, "stay-offering-price", "25000");
    await settle();
    mockUpdateOffering.mockResolvedValueOnce(landed(6));
    mockSetPrice.mockRejectedValueOnce(new TypeError("Network request failed"));
    await TestRenderer.act(async () => {
      await expect(latestSave().mutationFn()).rejects.toThrow();
    });
    await settle();
    await unmount(tree);

    // The list reads the cache, so the next open is at v6, like the draft.
    const reopened = await mount(editor({ ...EXISTING_ROOM, version: cachedVersion() ?? 0 }));
    await settle();
    expect(input(reopened, "stay-offering-price").props.value).toBe("25000");
    expect(text(reopened)).not.toContain("This changed since you last edited it");
    await unmount(reopened);
  });

  it("a newer version learned in the background never moves the draft", async () => {
    mockCache = snapshot(5);
    const tree = await mount(editor(EXISTING_ROOM));
    await type(tree, "stay-offering-name", "Mine");
    await settle();
    mockCache = snapshot(7);
    await type(tree, "stay-offering-name", "Mine!");
    await settle();
    expect((await stored(ROOM_KEY))?.baseVersion).toBe(5);
    await unmount(tree);
  });

  it("a photo the host removed moves the draft with it, and it restores", async () => {
    mockCache = snapshot(5);
    const tree = await mount(editor(EXISTING_ROOM));
    await type(tree, "stay-offering-name", "After photo removal");
    await settle();
    mockRemoveMedia.mockResolvedValueOnce(landed(6));
    const removal = removeMediaMutation();
    let result: unknown;
    await TestRenderer.act(async () => {
      result = await removal.mutationFn("media-1" as never);
      removal.onSuccess?.(result, "media-1");
    });
    expect(mockRemoveMedia.mock.calls[0][0]).toMatchObject({ expectedVersion: 5 });
    await settle();
    expect((await stored(ROOM_KEY))?.baseVersion).toBe(6);
    await unmount(tree);

    const reopened = await mount(editor({ ...EXISTING_ROOM, version: 6 }));
    await settle();
    expect(input(reopened, "stay-offering-name").props.value).toBe("After photo removal");
    await unmount(reopened);
  });

  it("two photo removals in a row each send the host's latest own version", async () => {
    mockCache = snapshot(5);
    const tree = await mount(editor(EXISTING_ROOM));
    await type(tree, "stay-offering-name", "Two photos out");
    await settle();
    for (const [mediaId, version] of [["media-1", 6], ["media-2", 7]] as const) {
      mockRemoveMedia.mockResolvedValueOnce(landed(version));
      const removal = removeMediaMutation();
      await TestRenderer.act(async () => {
        removal.onSuccess?.(await removal.mutationFn(mediaId as never), mediaId);
      });
    }
    expect(mockRemoveMedia.mock.calls.map((call) => call[0].expectedVersion)).toEqual([5, 6]);
    await settle();
    expect((await stored(ROOM_KEY))?.baseVersion).toBe(7);
    await unmount(tree);
  });

  it("rewrites the draft at once when the host's own write lands (no 300 ms gap)", async () => {
    mockCache = snapshot(5);
    const tree = await mount(editor(EXISTING_ROOM));
    await type(tree, "stay-offering-name", "Killed right after");
    await settle();
    mockRemoveMedia.mockResolvedValueOnce(landed(6));
    const removal = removeMediaMutation();
    await TestRenderer.act(async () => {
      removal.onSuccess?.(await removal.mutationFn("media-1" as never), "media-1");
    });
    // Well inside the 300 ms debounce.
    await settle(30);
    expect((await stored(ROOM_KEY))?.baseVersion).toBe(6);
    await unmount(tree);
  });

  it("a finance-only editor's first write checks the host's own version", async () => {
    mockCache = snapshot(5);
    const tree = await mount(editor(EXISTING_ROOM, { canManageInventory: false }));
    await type(tree, "stay-offering-price", "25000");
    await settle();
    // Another device moved the room on; this device learned of it.
    mockCache = snapshot(8);
    mockSetPrice.mockRejectedValueOnce(new Error("stay_version_conflict"));
    await TestRenderer.act(async () => {
      await expect(latestSave().mutationFn()).rejects.toThrow("stay_version_conflict");
    });
    expect(mockSetPrice.mock.calls[0][0]).toMatchObject({ expectedVersion: 5 });
    expect(mockUpdateOffering).not.toHaveBeenCalled();
    await unmount(tree);
  });

  it("an edit undone before the write fires stores nothing", async () => {
    const tree = await mount(editor());
    await type(tree, "stay-offering-name", "Typo");
    // Back to what the editor opened with, inside the 300 ms debounce.
    await type(tree, "stay-offering-name", "");
    await settle();
    expect(await stored(NEW_KEY)).toBeNull();
    await unmount(tree);
  });

  it("restored money keeps its own currency while the brand's loads, and clears if it resolves to another", async () => {
    mockCurrencyCode = null;
    await seed(NEW_KEY, {
      currencyCode: "GBP",
      fields: draftFields({ price: "120", feeLabel: "Cleaning", feeAmount: "15" }),
    });
    const tree = await mount(editor());
    await settle();
    expect(input(tree, "stay-offering-price").props.value).toBe("120");
    // The draft never relabels the amounts while the currency is unknown.
    expect((await stored(NEW_KEY))?.currencyCode).toBe("GBP");

    mockCurrencyCode = "NGN";
    await TestRenderer.act(() => tree.update(editor()));
    await settle();
    expect(input(tree, "stay-offering-price").props.value).toBe("");
    expect(input(tree, "stay-offering-fee-amount").props.value).toBe("");
    expect(text(tree)).toContain("The brand’s currency changed since");
    const kept = await stored(NEW_KEY);
    expect(kept?.currencyCode).toBe("NGN");
    expect((kept?.fields as Record<string, unknown>).price).toBe("");
    await unmount(tree);
  });

  it("restored money stays when the loading currency resolves to its own", async () => {
    mockCurrencyCode = null;
    await seed(NEW_KEY, { currencyCode: "GBP", fields: draftFields({ price: "120" }) });
    const tree = await mount(editor());
    await settle();
    mockCurrencyCode = "GBP";
    await TestRenderer.act(() => tree.update(editor()));
    await settle();
    expect(input(tree, "stay-offering-price").props.value).toBe("120");
    expect(text(tree)).not.toContain("The brand’s currency changed since");
    await unmount(tree);
  });

  it("a remount behind the host's own write continues from the draft's version", async () => {
    mockCache = snapshot(5);
    const tree = await mount(editor(EXISTING_ROOM));
    await type(tree, "stay-offering-name", "Half saved");
    await type(tree, "stay-offering-price", "25000");
    await settle();
    mockUpdateOffering.mockResolvedValueOnce(landed(6));
    mockSetPrice.mockRejectedValueOnce(new TypeError("Network request failed"));
    await TestRenderer.act(async () => {
      await expect(latestSave().mutationFn()).rejects.toThrow();
    });
    await settle();
    await unmount(tree);

    // A resize remounts it with the parent's record from when it opened (v5).
    const remounted = await mount(editor(EXISTING_ROOM));
    await settle();
    expect(input(remounted, "stay-offering-name").props.value).toBe("Half saved");
    expect((await stored(ROOM_KEY))?.baseVersion).toBe(6);
    mockUpdateOffering.mockResolvedValueOnce(landed(7));
    mockSetPrice.mockResolvedValueOnce(landed(8));
    mockReplaceFees.mockResolvedValueOnce(landed(9));
    await TestRenderer.act(async () => {
      await latestSave().mutationFn();
    });
    expect(mockUpdateOffering.mock.calls[1][0]).toMatchObject({ expectedVersion: 6 });
    await unmount(remounted);
  });

  it("a retry after a half-landed switch to pooled rooms plans from what landed", async () => {
    const named = {
      ...EXISTING_ROOM,
      unit_naming_mode: "named" as const,
      inventory_basis: "exclusive_units" as const,
      units: [
        { id: "u-1", name: "101", status: "active" },
        { id: "u-2", name: "102", status: "active" },
      ],
    };
    mockCache = { settings: null, offerings: [named] };
    const tree = await mount(editor(named as never));
    await press(tree, "stay-units-pooled");
    await type(tree, "stay-offering-price", "25000");
    await settle();
    // Units removed (v6) and the shape switched to pooled (v7); the price
    // never reaches Mingla.
    mockReplaceUnits.mockResolvedValueOnce({
      inventory: snapshot(6, { ...named, version: 6, units: [] }),
    });
    mockUpdateOffering.mockResolvedValueOnce(landed(7));
    mockSetPrice.mockRejectedValueOnce(new TypeError("Network request failed"));
    await TestRenderer.act(async () => {
      await expect(latestSave().mutationFn()).rejects.toThrow();
    });
    expect(mockReplaceUnits).toHaveBeenCalledTimes(1);

    mockUpdateOffering.mockResolvedValueOnce(landed(8));
    mockSetPrice.mockResolvedValueOnce(landed(9));
    mockReplaceFees.mockResolvedValueOnce(landed(10));
    await TestRenderer.act(async () => {
      await latestSave().mutationFn();
    });
    // The room is pooled now: no unit write, and no shape change to resend.
    expect(mockReplaceUnits).toHaveBeenCalledTimes(1);
    expect(mockUpdateOffering.mock.calls[1][0]).toMatchObject({ expectedVersion: 7 });
    expect(mockUpdateOffering.mock.calls[1][0].patch).not.toHaveProperty("unitNamingMode");
    await unmount(tree);
  });

  it("a retry never attaches a photo that already landed", async () => {
    mockCache = snapshot(5);
    await seed(ROOM_KEY, {
      baseVersion: 5,
      fields: draftFields({
        media: [
          { storageObjectId: "obj-1", isCover: true },
          { storageObjectId: "obj-2", isCover: false },
        ],
      }),
    });
    const tree = await mount(editor(EXISTING_ROOM));
    await settle();
    const attachedOne = [
      { id: "m-1", storage_object_id: "obj-1", storage_object_name: "a.jpg", sort_order: 0, is_cover: true, status: "ready" },
    ];
    mockUpdateOffering.mockResolvedValueOnce(landed(6));
    mockReplaceFees.mockResolvedValueOnce(landed(7));
    mockAttachMedia.mockResolvedValueOnce({ inventory: snapshot(8, { media: attachedOne }) });
    mockAttachMedia.mockRejectedValueOnce(new TypeError("Network request failed"));
    await TestRenderer.act(async () => {
      await expect(latestSave().mutationFn()).rejects.toThrow();
    });
    await settle();
    // Only the photo that did not land is still pending, in the draft too.
    const kept = await stored(ROOM_KEY);
    expect(kept?.baseVersion).toBe(8);
    expect((kept?.fields as { media: { storageObjectId: string }[] }).media.map((m) => m.storageObjectId)).toEqual(["obj-2"]);

    mockUpdateOffering.mockResolvedValueOnce({ inventory: snapshot(9, { media: attachedOne }) });
    mockReplaceFees.mockResolvedValueOnce({ inventory: snapshot(10, { media: attachedOne }) });
    mockAttachMedia.mockResolvedValueOnce({ inventory: snapshot(11, { media: attachedOne }) });
    await TestRenderer.act(async () => {
      await latestSave().mutationFn();
    });
    expect(mockAttachMedia.mock.calls.map((call) => call[0].media.storageObjectId)).toEqual([
      "obj-1",
      "obj-2",
      "obj-2",
    ]);
    await unmount(tree);
  });

  it("a restored draft drops photos its own write already attached", async () => {
    // Killed after photo 1 landed (v8) but before the draft was rewritten.
    const attachedOne = [
      { id: "m-1", storage_object_id: "obj-1", storage_object_name: "a.jpg", sort_order: 0, is_cover: true, status: "ready" },
    ];
    mockCache = snapshot(8, { media: attachedOne });
    await seed(ROOM_KEY, {
      baseVersion: 8,
      fields: draftFields({
        media: [
          { storageObjectId: "obj-1", isCover: true },
          { storageObjectId: "obj-2", isCover: false },
        ],
      }),
    });
    // The parent still holds the record from when the editor opened.
    const tree = await mount(editor(EXISTING_ROOM));
    await settle();
    // One photo on the room and one still to send: never the landed one twice.
    expect(text(tree)).toContain("2 photos");
    expect(text(tree)).not.toContain("3 photos");
    mockUpdateOffering.mockResolvedValueOnce({ inventory: snapshot(9, { media: attachedOne }) });
    mockReplaceFees.mockResolvedValueOnce({ inventory: snapshot(10, { media: attachedOne }) });
    mockAttachMedia.mockResolvedValueOnce({ inventory: snapshot(11, { media: attachedOne }) });
    await TestRenderer.act(async () => {
      await latestSave().mutationFn();
    });
    expect(mockUpdateOffering.mock.calls[0][0]).toMatchObject({ expectedVersion: 8 });
    expect(mockAttachMedia.mock.calls.map((call) => call[0].media.storageObjectId)).toEqual(["obj-2"]);
    await unmount(tree);
  });

  it("a save still landing after a resize remount: the new editor keeps the draft and the version", async () => {
    mockCache = snapshot(5);
    const first = await mount(editor(EXISTING_ROOM));
    await type(first, "stay-offering-name", "Mid-save");
    await type(first, "stay-offering-price", "25000");
    await type(first, "stay-offering-fee-label", "Cleaning");
    await type(first, "stay-offering-fee-amount", "5000");
    await settle();
    let landPrice: (value: unknown) => void = () => undefined;
    mockUpdateOffering.mockResolvedValueOnce(landed(6));
    mockSetPrice.mockImplementationOnce(() => new Promise((resolve) => (landPrice = resolve)));
    mockReplaceFees.mockRejectedValueOnce(new TypeError("Network request failed"));
    let running: Promise<unknown> = Promise.resolve();
    await TestRenderer.act(async () => {
      running = latestSave().mutationFn();
      running.catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    await settle();
    expect((await stored(ROOM_KEY))?.baseVersion).toBe(6);
    // The window crosses the breakpoint; react-query keeps the save running.
    await unmount(first);
    // It lands v7 before the new editor reads the draft, then fails.
    await TestRenderer.act(async () => {
      landPrice(landed(7));
      await expect(running).rejects.toThrow("Network request failed");
    });
    expect(cachedVersion()).toBe(7);

    const second = await mount(editor(EXISTING_ROOM));
    await settle();
    expect(text(second)).not.toContain("This changed since you last edited it");
    expect(input(second, "stay-offering-name").props.value).toBe("Mid-save");
    expect(input(second, "stay-offering-fee-amount").props.value).toBe("5000");
    expect((await stored(ROOM_KEY))?.baseVersion).toBe(7);
    mockUpdateOffering.mockResolvedValueOnce(landed(8));
    mockSetPrice.mockResolvedValueOnce(landed(9));
    mockReplaceFees.mockResolvedValueOnce(landed(10));
    await TestRenderer.act(async () => {
      await latestSave().mutationFn();
    });
    expect(mockUpdateOffering.mock.calls[1][0]).toMatchObject({ expectedVersion: 7 });
    await unmount(second);
  });

  it("a write the earlier editor lands after the remount moves the new editor with it", async () => {
    mockCache = snapshot(5);
    const first = await mount(editor(EXISTING_ROOM));
    await type(first, "stay-offering-name", "Mid-save");
    await type(first, "stay-offering-price", "25000");
    await settle();
    let landPrice: (value: unknown) => void = () => undefined;
    mockUpdateOffering.mockResolvedValueOnce(landed(6));
    mockSetPrice.mockImplementationOnce(() => new Promise((resolve) => (landPrice = resolve)));
    mockReplaceFees.mockRejectedValueOnce(new TypeError("Network request failed"));
    let running: Promise<unknown> = Promise.resolve();
    await TestRenderer.act(async () => {
      running = latestSave().mutationFn();
      running.catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    await settle();
    await unmount(first);
    const second = await mount(editor(EXISTING_ROOM));
    await settle();
    expect(input(second, "stay-offering-name").props.value).toBe("Mid-save");
    // Now the earlier editor's save lands v7, then fails.
    await TestRenderer.act(async () => {
      landPrice(landed(7));
      await expect(running).rejects.toThrow("Network request failed");
    });
    await settle(30);
    expect((await stored(ROOM_KEY))?.baseVersion).toBe(7);
    mockUpdateOffering.mockResolvedValueOnce(landed(8));
    mockSetPrice.mockResolvedValueOnce(landed(9));
    mockReplaceFees.mockResolvedValueOnce(landed(10));
    await TestRenderer.act(async () => {
      await latestSave().mutationFn();
    });
    expect(mockUpdateOffering.mock.calls[1][0]).toMatchObject({ expectedVersion: 7 });
    await unmount(second);
  });

  it("a remount with nothing to restore still saves on the host's own version", async () => {
    mockCache = snapshot(5);
    const first = await mount(editor(EXISTING_ROOM));
    // Save pressed with no edits: the room's fields land, the fees do not.
    mockUpdateOffering.mockResolvedValueOnce(landed(6));
    mockReplaceFees.mockRejectedValueOnce(new TypeError("Network request failed"));
    await TestRenderer.act(async () => {
      await expect(latestSave().mutationFn()).rejects.toThrow();
    });
    await settle();
    expect(await stored(ROOM_KEY)).toBeNull();
    await unmount(first);
    const second = await mount(editor(EXISTING_ROOM));
    await settle();
    mockUpdateOffering.mockResolvedValueOnce(landed(7));
    mockReplaceFees.mockResolvedValueOnce(landed(8));
    await TestRenderer.act(async () => {
      await latestSave().mutationFn();
    });
    expect(mockUpdateOffering.mock.calls[1][0]).toMatchObject({ expectedVersion: 6 });
    await unmount(second);
  });

  it("a version another device made between the host's own writes is still a conflict", async () => {
    mockCache = snapshot(5);
    const first = await mount(editor(EXISTING_ROOM));
    await type(first, "stay-offering-name", "Mine");
    await type(first, "stay-offering-price", "25000");
    await settle();
    mockUpdateOffering.mockResolvedValueOnce(landed(6));
    mockSetPrice.mockRejectedValueOnce(new TypeError("Network request failed"));
    await TestRenderer.act(async () => {
      await expect(latestSave().mutationFn()).rejects.toThrow();
    });
    await settle();
    await unmount(first);
    // Another device saved v7 on top of the host's v6.
    mockCache = snapshot(7);
    const second = await mount(editor(EXISTING_ROOM));
    await settle();
    expect(text(second)).toContain("This changed since you last edited it");
    expect(input(second, "stay-offering-name").props.value).toBe("Ocean-view double");
    await unmount(second);
  });

  it("a currency change mid-edit never clears money typed or loaded in this session", async () => {
    const tree = await mount(editor());
    await type(tree, "stay-offering-price", "120");
    await settle();
    mockCurrencyCode = "GBP";
    await TestRenderer.act(() => tree.update(editor()));
    await settle();
    expect(input(tree, "stay-offering-price").props.value).toBe("120");
    expect(text(tree)).not.toContain("The brand’s currency changed since");
    await unmount(tree);
  });

  it("Start over lets go of a restored draft's pending currency", async () => {
    mockCurrencyCode = null;
    await seed(NEW_KEY, { currencyCode: "GBP", fields: draftFields({ price: "120" }) });
    const tree = await mount(editor());
    await settle();
    await press(tree, "stay-offering-draft-start-over");
    await type(tree, "stay-offering-price", "90");
    await settle();
    expect((await stored(NEW_KEY))?.currencyCode).toBeNull();
    mockCurrencyCode = "NGN";
    await TestRenderer.act(() => tree.update(editor()));
    await settle();
    expect(input(tree, "stay-offering-price").props.value).toBe("90");
    expect(text(tree)).not.toContain("The brand’s currency changed since");
    await unmount(tree);
  });

  it("a resize inside the debounce keeps the last keystrokes", async () => {
    mockIsWideDesktop = true;
    const wide = await mount(editor());
    await type(wide, "stay-offering-name", "Typed and resized at once");
    // No settle: the editor moves to a sheet before the write would fire.
    await unmount(wide);
    mockIsWideDesktop = false;
    const narrow = await mount(editor());
    await settle();
    expect(input(narrow, "stay-offering-name").props.value).toBe("Typed and resized at once");
    await unmount(narrow);
  });

  it("typing that never pauses is still written within two seconds", async () => {
    const tree = await mount(editor());
    let typed = "";
    for (let i = 0; i < 12; i += 1) {
      typed += "a";
      await type(tree, "stay-offering-name", typed);
      await settle(200);
    }
    // 2.4 s of keystrokes 200 ms apart: the 300 ms debounce alone never fires.
    const kept = await stored(NEW_KEY);
    expect(kept).not.toBeNull();
    expect(((kept?.fields as { name: string }).name).length).toBeGreaterThan(0);
    await unmount(tree);
  });

  it("Start over returns to what the host's own writes saved, not the opening record", async () => {
    mockCache = snapshot(5);
    const first = await mount(editor(EXISTING_ROOM));
    await type(first, "stay-offering-name", "Saved name");
    await type(first, "stay-offering-price", "25000");
    await settle();
    // The name lands (v6); the price does not.
    mockUpdateOffering.mockResolvedValueOnce({ inventory: snapshot(6, { name: "Saved name" }) });
    mockSetPrice.mockRejectedValueOnce(new TypeError("Network request failed"));
    await TestRenderer.act(async () => {
      await expect(latestSave().mutationFn()).rejects.toThrow();
    });
    await settle();
    await unmount(first);
    // A later open with the parent's opening record still in hand.
    await TestRenderer.act(async () => {
      const kept = await stored(ROOM_KEY);
      await AsyncStorage.setItem(ROOM_KEY, JSON.stringify({ ...kept, savedAt: Date.now() - 60_000 }));
    });
    const second = await mount(editor(EXISTING_ROOM));
    await settle();
    await press(second, "stay-offering-draft-start-over");
    await settle();
    expect(input(second, "stay-offering-name").props.value).toBe("Saved name");
    expect(input(second, "stay-offering-price").props.value).toBe("");
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
    expect(await stored(ROOM_KEY)).toBeNull();
    await unmount(second);
  });

  it("a resize before the first write answers still follows that write", async () => {
    mockCache = snapshot(5);
    const first = await mount(editor(EXISTING_ROOM));
    await type(first, "stay-offering-name", "Slow network");
    await type(first, "stay-offering-price", "25000");
    await settle();
    let landUpdate: (value: unknown) => void = () => undefined;
    mockUpdateOffering.mockImplementationOnce(() => new Promise((resolve) => (landUpdate = resolve)));
    mockSetPrice.mockRejectedValueOnce(new TypeError("Network request failed"));
    let running: Promise<unknown> = Promise.resolve();
    await TestRenderer.act(async () => {
      running = latestSave().mutationFn();
      running.catch(() => undefined);
    });
    await unmount(first);
    const second = await mount(editor(EXISTING_ROOM));
    await settle();
    expect(input(second, "stay-offering-name").props.value).toBe("Slow network");
    await TestRenderer.act(async () => {
      landUpdate(landed(6));
      await expect(running).rejects.toThrow("Network request failed");
    });
    await settle(30);
    expect((await stored(ROOM_KEY))?.baseVersion).toBe(6);
    mockUpdateOffering.mockResolvedValueOnce(landed(7));
    mockSetPrice.mockResolvedValueOnce(landed(8));
    mockReplaceFees.mockResolvedValueOnce(landed(9));
    await TestRenderer.act(async () => {
      await latestSave().mutationFn();
    });
    expect(mockUpdateOffering.mock.calls[1][0]).toMatchObject({ expectedVersion: 6 });
    await unmount(second);
  });

  it("refuses an over-long room name before sending it", async () => {
    const tree = await mount(editor());
    await type(tree, "stay-offering-name", "Suite");
    await press(tree, "stay-units-named");
    await type(tree, "stay-unit-names", "r".repeat(121));
    const field = nodes(tree).find(
      (node) =>
        node.props?.testID === "stay-unit-names" &&
        typeof node.props?.onSubmitEditing === "function",
    );
    expect(field).toBeDefined();
    await TestRenderer.act(() => {
      ((field as RenderTreeNode).props.onSubmitEditing as () => void)();
    });
    await expect(latestSave().mutationFn()).rejects.toThrow(
      /^The room name “r+…?” is 1 character too long\. Keep each to 120 characters\.$/,
    );
    expect(mockCreateOffering).not.toHaveBeenCalled();
    await unmount(tree);
  });

  it("writes nothing back after sign-out wiped the drafts", async () => {
    const tree = await mount(editor());
    await type(tree, "stay-offering-name", "Before sign-out");
    await settle();
    await type(tree, "stay-offering-name", "Typed as sign-out starts");
    // The write is pending (300 ms) when sign-out wipes.
    await TestRenderer.act(async () => {
      await clearStayOfferingDraftsFromDevice();
    });
    await settle();
    expect(await stored(NEW_KEY)).toBeNull();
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

  it("shows the exact too-long sentence on screen, never 'check your connection'", async () => {
    const tooLong = new Error(
      "The description is 1 character too long. Keep it to 5,000 characters.",
    );
    tooLong.name = "StayTextTooLong";
    mockSaveError = tooLong;
    const tree = await mount(editor());
    expect(text(tree)).toContain(
      "The description is 1 character too long. Keep it to 5,000 characters.",
    );
    expect(text(tree)).not.toContain("couldn’t be reached");
    await unmount(tree);
  });

  it("a server refusal on the editor's save says the work is kept", async () => {
    mockSaveError = new Error("internal_error");
    const tree = await mount(editor());
    expect(text(tree)).toContain(
      "That change didn’t save on our side. What you typed is kept on this device. Try again in a moment.",
    );
    await unmount(tree);
  });

  it("refuses an over-long fee name before sending it", async () => {
    const tree = await mount(editor());
    await type(tree, "stay-offering-name", "Suite");
    await type(tree, "stay-offering-fee-amount", "500");
    await type(tree, "stay-offering-fee-label", "f".repeat(81));
    await expect(latestSave().mutationFn()).rejects.toThrow(
      "The fee name is 1 character too long. Keep it to 80 characters.",
    );
    expect(mockCreateOffering).not.toHaveBeenCalled();
    await unmount(tree);
  });

  it("brings typed money back empty when the brand's currency changed since", async () => {
    await seed(NEW_KEY, {
      currencyCode: "GBP",
      fields: draftFields({ price: "120", feeLabel: "Cleaning", feeAmount: "15" }),
    });
    const tree = await mount(editor());
    await settle();
    expect(input(tree, "stay-offering-name").props.value).toBe("Kept suite");
    expect(input(tree, "stay-offering-price").props.value).toBe("");
    expect(input(tree, "stay-offering-fee-amount").props.value).toBe("");
    expect(text(tree)).toContain("The brand’s currency changed since");
    await unmount(tree);
  });

  it("keeps only the names that failed after a partial bulk create, in the form and on disk", async () => {
    const tree = await mount(editor());
    await press(tree, "stay-add-bulk");
    await type(tree, "stay-bulk-names-from", "1");
    await type(tree, "stay-bulk-names-to", "3");
    await press(tree, "stay-bulk-names-add-pattern");
    await settle();
    const typed = (await stored(NEW_KEY))?.fields as { bulkNames: string[] } | undefined;
    expect(typed?.bulkNames).toHaveLength(3);
    mockManageInventory.mockResolvedValue({ settings: null, offerings: [] });
    mockBulkCreate.mockResolvedValueOnce({
      job: { succeeded_count: 2, failed_count: 1 },
      items: [
        { item_index: 0, status: "succeeded" },
        { item_index: 1, status: "failed" },
        { item_index: 2, status: "succeeded" },
      ],
    });
    await TestRenderer.act(async () => {
      const save = latestSave();
      save.onMutate?.();
      save.onSuccess?.(await save.mutationFn());
    });
    await settle();
    expect(onClose).not.toHaveBeenCalled();
    expect(((await stored(NEW_KEY))?.fields as { bulkNames: string[] }).bulkNames).toEqual([
      typed?.bulkNames[1],
    ]);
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
  it("Discard right after typing (inside the debounce) still leaves nothing behind", async () => {
    const tree = await mount(
      <StayInventoryManager brandId="brand-4718" venueId={VENUE} mode="inventory" />,
    );
    await press(tree, "stay-inventory-empty-add");
    await type(tree, "stay-offering-name", "Gone");
    await settle();
    await type(tree, "stay-offering-name", "Gone at once");
    // No pause: the pending write is still waiting when the editor closes.
    await press(tree, "stay-offering-cancel");
    await press(tree, "stay-offering-discard-confirm");
    await settle();
    expect(await stored(NEW_KEY)).toBeNull();
    await unmount(tree);
  });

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

describe("#4718 half-typed text the host has not added yet", () => {
  async function keyPress(tree: RenderTree, testID: string, key: string): Promise<void> {
    const node = nodes(tree).find(
      (candidate) =>
        candidate.props?.testID === testID && typeof candidate.props?.onKeyPress === "function",
    );
    expect(node).toBeDefined();
    await TestRenderer.act(() => {
      ((node as RenderTreeNode).props.onKeyPress as (e: unknown) => void)({
        nativeEvent: { key },
      });
    });
  }
  async function submit(tree: RenderTree, testID: string): Promise<void> {
    const node = nodes(tree).find(
      (candidate) =>
        candidate.props?.testID === testID &&
        typeof candidate.props?.onSubmitEditing === "function",
    );
    expect(node).toBeDefined();
    await TestRenderer.act(() => {
      ((node as RenderTreeNode).props.onSubmitEditing as () => void)();
    });
  }
  const pendingOf = async (key: string): Promise<Record<string, unknown>> =>
    ((await stored(key))?.fields as Record<string, unknown>).pending as Record<string, unknown>;

  it("an amenity typed but not added survives a resize remount, as text, not a chip", async () => {
    mockIsWideDesktop = true;
    const wide = await mount(editor());
    await type(wide, "stay-offering-name", "Spa room");
    await type(wide, "stay-offering-amenities", "Sau");
    await settle();
    expect(await pendingOf(NEW_KEY)).toMatchObject({ amenity: "Sau" });
    await unmount(wide);
    mockIsWideDesktop = false;
    const narrow = await mount(editor());
    await settle();
    expect(input(narrow, "stay-offering-amenities").props.value).toBe("Sau");
    expect(byTestId(narrow, "stay-offering-amenities-chip-Sau")).toBeUndefined();
    await unmount(narrow);
  });

  it("room names typed in the builder (one name and the pattern) survive a remount", async () => {
    const first = await mount(editor());
    await type(first, "stay-offering-name", "Suite");
    await press(first, "stay-units-named");
    await type(first, "stay-unit-names", "Room 7");
    await type(first, "stay-unit-names-prefix", "Suite");
    await type(first, "stay-unit-names-from", "1");
    await type(first, "stay-unit-names-to", "9");
    await settle();
    await unmount(first);
    const second = await mount(editor());
    await settle();
    expect(input(second, "stay-unit-names").props.value).toBe("Room 7");
    expect(input(second, "stay-unit-names-prefix").props.value).toBe("Suite");
    expect(input(second, "stay-unit-names-from").props.value).toBe("1");
    expect(input(second, "stay-unit-names-to").props.value).toBe("9");
    expect(text(second)).toContain("Suite 1");
    // Typed, not added: no name was created from it.
    expect(byTestId(second, "stay-unit-names-chip-Room 7")).toBeUndefined();
    await unmount(second);
  });

  it("the untouched prefix shows its default, and the host can clear it", async () => {
    const tree = await mount(editor());
    await press(tree, "stay-units-named");
    expect(input(tree, "stay-unit-names-prefix").props.value).toBe("Room");
    await type(tree, "stay-unit-names-from", "101");
    await type(tree, "stay-unit-names-to", "102");
    expect(text(tree)).toContain("Room 101");
    await type(tree, "stay-unit-names-prefix", "");
    // Cleared stays cleared: it never snaps back to "Room".
    expect(input(tree, "stay-unit-names-prefix").props.value).toBe("");
    await unmount(tree);
  });

  it("Backspace pulls a saved amenity back into the box; a remount keeps it there, never twice", async () => {
    const first = await mount(editor(EXISTING_ROOM));
    await settle();
    expect(byTestId(first, "stay-offering-amenities-chip-Wi-Fi")).toBeDefined();
    await keyPress(first, "stay-offering-amenities", "Backspace");
    await settle();
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
    expect((await stored(ROOM_KEY))?.fields).toMatchObject({
      amenities: [],
      pending: expect.objectContaining({ amenity: "Wi-Fi" }),
    });
    await unmount(first);
    const second = await mount(editor(EXISTING_ROOM));
    await settle();
    expect(input(second, "stay-offering-amenities").props.value).toBe("Wi-Fi");
    expect(byTestId(second, "stay-offering-amenities-chip-Wi-Fi")).toBeUndefined();
    await unmount(second);
  });

  it("Save adds a half-typed amenity, so a pulled-back one is never deleted", async () => {
    mockUpdateOffering.mockResolvedValue(landed(6));
    mockCache = snapshot(5);
    const tree = await mount(editor(EXISTING_ROOM));
    await settle();
    await keyPress(tree, "stay-offering-amenities", "Backspace");
    await type(tree, "stay-offering-amenities", "Wi-Fi 6");
    await press(tree, "stay-offering-save");
    const call = mockMutateCalls[mockMutateCalls.length - 1];
    expect(call.variables).toEqual({ amenities: ["Wi-Fi 6"], amenityLeftOver: "" });
    expect(byTestId(tree, "stay-offering-amenities-chip-Wi-Fi 6")).toBeDefined();
    expect(input(tree, "stay-offering-amenities").props.value).toBe("");
    // The request carries it. Run the save from the render Save was pressed
    // in (as React Query does): its state does not have the new chip yet, so
    // only the variables can carry it. Later writes of this save are not
    // under test.
    await TestRenderer.act(async () => {
      await call.options.mutationFn(call.variables).catch(() => undefined);
    });
    expect(mockUpdateOffering).toHaveBeenCalledWith(
      expect.objectContaining({
        patch: expect.objectContaining({ amenities: ["Wi-Fi 6"] }),
      }),
    );
    await unmount(tree);
  });

  it("Save with no half-typed amenity sends the list as it is", async () => {
    const tree = await mount(editor(EXISTING_ROOM));
    await settle();
    await type(tree, "stay-offering-amenities", "   ");
    await press(tree, "stay-offering-save");
    expect(mockMutateCalls[mockMutateCalls.length - 1].variables).toBeUndefined();
    expect(byTestId(tree, "stay-offering-amenities-chip-Wi-Fi")).toBeDefined();
    await unmount(tree);
  });

  it("a half-typed room name is never added on Save (that would create a room)", async () => {
    const tree = await mount(editor());
    await type(tree, "stay-offering-name", "Suite");
    await press(tree, "stay-units-named");
    await type(tree, "stay-unit-names", "Room 7");
    await press(tree, "stay-offering-save");
    expect(mockMutateCalls[mockMutateCalls.length - 1].variables).toBeUndefined();
    expect(byTestId(tree, "stay-unit-names-chip-Room 7")).toBeUndefined();
    await unmount(tree);
  });

  it("Enter adds the amenity and the draft stops holding it as pending", async () => {
    const tree = await mount(editor());
    await type(tree, "stay-offering-name", "Spa room");
    await type(tree, "stay-offering-amenities", "Sauna");
    await submit(tree, "stay-offering-amenities");
    await settle();
    expect((await stored(NEW_KEY))?.fields).toMatchObject({
      amenities: ["Sauna"],
      pending: expect.objectContaining({ amenity: "" }),
    });
    await unmount(tree);
  });

  it("a comma adds what came before it and keeps the rest pending, across a remount", async () => {
    const first = await mount(editor());
    await type(first, "stay-offering-amenities", "Pool,Gym,Sa");
    await settle();
    await unmount(first);
    const second = await mount(editor());
    await settle();
    expect(byTestId(second, "stay-offering-amenities-chip-Pool")).toBeDefined();
    expect(byTestId(second, "stay-offering-amenities-chip-Gym")).toBeDefined();
    expect(input(second, "stay-offering-amenities").props.value).toBe("Sa");
    await unmount(second);
  });

  it("only half-typed text is unsaved work: it is kept, and closing asks first", async () => {
    const tree = await mount(editor());
    onDirtyChange.mockReset();
    await type(tree, "stay-offering-amenities", "Sau");
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
    await settle();
    expect(await pendingOf(NEW_KEY)).toMatchObject({ amenity: "Sau" });
    // Clearing it again is clean, and the draft goes.
    await type(tree, "stay-offering-amenities", "");
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
    await settle();
    expect(await stored(NEW_KEY)).toBeNull();
    await unmount(tree);
  });

  it("Discard after typing only half an amenity leaves nothing behind", async () => {
    const tree = await mount(
      <StayInventoryManager brandId="brand-4718" venueId={VENUE} mode="inventory" />,
    );
    await press(tree, "stay-inventory-empty-add");
    await type(tree, "stay-offering-amenities", "Sau");
    await settle();
    expect(await stored(NEW_KEY)).not.toBeNull();
    await press(tree, "stay-offering-cancel");
    await press(tree, "stay-offering-discard-confirm");
    await settle();
    expect(await stored(NEW_KEY)).toBeNull();
    await unmount(tree);
  });

  it("Start over clears the half-typed text and puts the prefix back", async () => {
    await seed(NEW_KEY, {
      fields: draftFields({
        namedUnits: true,
        pending: {
          bulkNames: { prefix: null, from: "", to: "", draft: "" },
          unitNames: { prefix: "Suite", from: "1", to: "9", draft: "Room 7" },
          amenity: "Sau",
        },
      }),
    });
    const tree = await mount(editor());
    await settle();
    expect(input(tree, "stay-offering-amenities").props.value).toBe("Sau");
    expect(input(tree, "stay-unit-names").props.value).toBe("Room 7");
    await press(tree, "stay-offering-draft-start-over");
    await settle();
    expect(input(tree, "stay-offering-amenities").props.value).toBe("");
    expect(byTestId(tree, "stay-unit-names")).toBeUndefined();
    // Clean again, and nothing is written back.
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
    await settle();
    expect(await stored(NEW_KEY)).toBeNull();
    // Showing the builder again: nothing pending, the default prefix.
    await press(tree, "stay-units-named");
    expect(input(tree, "stay-unit-names").props.value).toBe("");
    expect(input(tree, "stay-unit-names-prefix").props.value).toBe("Room");
    await unmount(tree);
  });

  it("a stored draft with a corrupt pending part still restores everything else", async () => {
    await seed(NEW_KEY, { fields: draftFields({ pending: "garbage" }) });
    const tree = await mount(editor());
    await settle();
    expect(input(tree, "stay-offering-name").props.value).toBe("Kept suite");
    expect(input(tree, "stay-offering-amenities").props.value).toBe("");
    await unmount(tree);
  });
});

describe("#4718 half-typed text: review follow-ups", () => {
  const LONG = "Complimentary airport shuttle service daily";
  async function keyPress(tree: RenderTree, testID: string, key: string): Promise<void> {
    const node = nodes(tree).find(
      (candidate) =>
        candidate.props?.testID === testID && typeof candidate.props?.onKeyPress === "function",
    );
    expect(node).toBeDefined();
    await TestRenderer.act(() => {
      ((node as RenderTreeNode).props.onKeyPress as (e: unknown) => void)({
        nativeEvent: { key },
      });
    });
  }
  async function submit(tree: RenderTree, testID: string): Promise<void> {
    const node = nodes(tree).find(
      (candidate) =>
        candidate.props?.testID === testID &&
        typeof candidate.props?.onSubmitEditing === "function",
    );
    expect(node).toBeDefined();
    await TestRenderer.act(() => {
      ((node as RenderTreeNode).props.onSubmitEditing as () => void)();
    });
  }

  it("ChipInput without the new props still keeps its own typed text (other editors)", async () => {
    const changes: string[][] = [];
    function Host(): React.ReactElement {
      const [values, setValues] = React.useState<string[]>([]);
      return (
        <ChipInput
          label="Includes"
          helper="Add what is included"
          values={values}
          onChange={(next) => {
            changes.push(next);
            setValues(next);
          }}
          suggestions={["Parking"]}
          placeholder="Type and press enter"
          testID="plain-chips"
        />
      );
    }
    const tree = await mount(<Host />);
    await type(tree, "plain-chips", "Sau");
    expect(input(tree, "plain-chips").props.value).toBe("Sau");
    await press(tree, "plain-chips-suggest-Parking");
    // A suggestion tap adds only the suggestion; the typed text stays.
    expect(input(tree, "plain-chips").props.value).toBe("Sau");
    await submit(tree, "plain-chips");
    expect(changes[changes.length - 1]).toEqual(["Parking", "Sau"]);
    expect(input(tree, "plain-chips").props.value).toBe("");
    await keyPress(tree, "plain-chips", "Backspace");
    expect(input(tree, "plain-chips").props.value).toBe("Sau");
    expect(changes[changes.length - 1]).toEqual(["Parking"]);
    await unmount(tree);
  });

  it("NameBuilder without the new props still keeps its own typed text and adds the pattern", async () => {
    const changes: string[][] = [];
    function Host(): React.ReactElement {
      const [values, setValues] = React.useState<string[]>([]);
      return (
        <NameBuilder
          label="Room names"
          helper="One per room"
          values={values}
          onChange={(next) => {
            changes.push(next);
            setValues(next);
          }}
          placeholder="Room 101"
          patternPlaceholder="Cabana"
          testID="plain-names"
        />
      );
    }
    const tree = await mount(<Host />);
    expect(input(tree, "plain-names-prefix").props.value).toBe("Cabana");
    await type(tree, "plain-names-prefix", "Hut");
    await type(tree, "plain-names-from", "1");
    await type(tree, "plain-names-to", "2");
    expect(input(tree, "plain-names-prefix").props.value).toBe("Hut");
    expect(input(tree, "plain-names-from").props.value).toBe("1");
    expect(input(tree, "plain-names-to").props.value).toBe("2");
    await press(tree, "plain-names-add-pattern");
    expect(changes[changes.length - 1]).toEqual(["Hut 1", "Hut 2"]);
    await type(tree, "plain-names", "Hut 9");
    expect(input(tree, "plain-names").props.value).toBe("Hut 9");
    await submit(tree, "plain-names");
    expect(changes[changes.length - 1]).toEqual(["Hut 1", "Hut 2", "Hut 9"]);
    expect(input(tree, "plain-names").props.value).toBe("");
    await unmount(tree);
  });

  it("the bulk room-name builder keeps its typed text across a remount", async () => {
    const first = await mount(editor());
    await press(first, "stay-add-bulk");
    await type(first, "stay-bulk-names", "Garden room");
    await type(first, "stay-bulk-names-from", "3");
    await settle();
    await unmount(first);
    const second = await mount(editor());
    await settle();
    expect(input(second, "stay-bulk-names").props.value).toBe("Garden room");
    expect(input(second, "stay-bulk-names-from").props.value).toBe("3");
    await unmount(second);
  });

  it("a place's builder starts from 'Cabana'", async () => {
    const tree = await mount(editor());
    await press(tree, "stay-add-place");
    await press(tree, "stay-units-named");
    expect(input(tree, "stay-unit-names-prefix").props.value).toBe("Cabana");
    await unmount(tree);
  });

  it("Save keeps a long saved amenity whole after Backspace pulled it back", async () => {
    const room = { ...EXISTING_ROOM, amenities: [LONG] };
    const tree = await mount(editor(room));
    await settle();
    await keyPress(tree, "stay-offering-amenities", "Backspace");
    expect(input(tree, "stay-offering-amenities").props.value).toBe(LONG);
    await press(tree, "stay-offering-save");
    const call = mockMutateCalls[mockMutateCalls.length - 1];
    expect(call.variables).toEqual({ amenities: [LONG], amenityLeftOver: "" });
    mockUpdateOffering.mockResolvedValue(landed(6));
    mockCache = snapshot(5);
    await TestRenderer.act(async () => {
      await call.options.mutationFn(call.variables).catch(() => undefined);
    });
    expect(mockUpdateOffering).toHaveBeenCalledWith(
      expect.objectContaining({ patch: expect.objectContaining({ amenities: [LONG] }) }),
    );
    await unmount(tree);
  });

  it("a Save that does not land keeps the added amenity, in the form and the draft", async () => {
    const tree = await mount(editor(EXISTING_ROOM));
    await settle();
    await type(tree, "stay-offering-amenities", "Sauna");
    await press(tree, "stay-offering-save");
    // The mocked save never answers: as if the network dropped.
    await settle();
    expect(byTestId(tree, "stay-offering-amenities-chip-Sauna")).toBeDefined();
    expect((await stored(ROOM_KEY))?.fields).toMatchObject({
      amenities: ["Wi-Fi", "Sauna"],
      pending: expect.objectContaining({ amenity: "" }),
    });
    await unmount(tree);
  });

  it("a full list refuses Save instead of dropping a typed amenity (Copilot on #4744)", async () => {
    // 29 saved, one typed, then a suggestion tap fills the list to 30.
    const saved = Array.from({ length: 29 }, (_, i) => `Extra ${i + 1}`);
    const room = { ...EXISTING_ROOM, amenities: saved };
    mockCache = snapshot(5, { offerings: [room] });
    const tree = await mount(editor(room));
    await settle();
    await type(tree, "stay-offering-amenities", "Rooftop pool");
    const suggestion = nodes(tree).find(
      (node) =>
        typeof node.props?.testID === "string" &&
        (node.props.testID as string).startsWith("stay-offering-amenities-suggest-") &&
        typeof node.props?.onPress === "function",
    );
    expect(suggestion).toBeDefined();
    await TestRenderer.act(() => {
      ((suggestion as RenderTreeNode).props.onPress as () => void)();
    });
    await press(tree, "stay-offering-save");
    const call = mockMutateCalls[mockMutateCalls.length - 1];
    expect(call.variables).toMatchObject({ amenityLeftOver: "Rooftop pool" });
    expect((call.variables as { amenities: string[] }).amenities).toHaveLength(30);
    let refusal: unknown;
    await TestRenderer.act(async () => {
      refusal = await call.options.mutationFn(call.variables).catch((error: unknown) => error);
    });
    expect(refusal).toBeInstanceOf(Error);
    expect((refusal as Error).name).toBe("StayAmenityCap");
    // Refused here: nothing was sent, and the typed text stays in the box.
    expect(mockUpdateOffering).not.toHaveBeenCalled();
    expect(input(tree, "stay-offering-amenities").props.value).toBe("Rooftop pool");
    await settle();
    expect((await stored(ROOM_KEY))?.fields).toMatchObject({
      pending: expect.objectContaining({ amenity: "Rooftop pool" }),
    });
    await unmount(tree);
    // The host is told why, on screen, not "check your connection".
    mockSaveError = refusal as Error;
    const shown = await mount(editor(room));
    expect(text(shown)).toContain(
      "“Rooftop pool” isn’t in your amenities: 30 is the most you can add. Remove one, then Save again.",
    );
    expect(text(shown)).not.toContain("couldn’t be reached");
    await unmount(shown);
  });

  it("a suggestion tap keeps an amenity pulled back into the box", async () => {
    const tree = await mount(editor(EXISTING_ROOM));
    await settle();
    await keyPress(tree, "stay-offering-amenities", "Backspace");
    const suggestion = nodes(tree).find(
      (node) =>
        typeof node.props?.testID === "string" &&
        (node.props.testID as string).startsWith("stay-offering-amenities-suggest-") &&
        typeof node.props?.onPress === "function",
    );
    expect(suggestion).toBeDefined();
    await TestRenderer.act(() => {
      ((suggestion as RenderTreeNode).props.onPress as () => void)();
    });
    expect(input(tree, "stay-offering-amenities").props.value).toBe("Wi-Fi");
    await unmount(tree);
  });
});
