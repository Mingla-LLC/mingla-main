/**
 * #4718 — kept drafts on the device: one key per draft, never throwing, and
 * wiped on sign-out even when this session never opened Stay. Runs in the
 * REQUIRED host jest suite (AsyncStorage is its shipped jest mock there).
 */
import AsyncStorage from "@react-native-async-storage/async-storage";

import { clearStayOfferingDraftsFromDevice } from "../../../utils/clearStayOfferingDrafts";
import {
  STAY_OFFERING_DRAFT_KEY_PREFIX,
  stayDraftWipeCount,
} from "../../../utils/stayOfferingDraftStorageKey";
import {
  listStayDrafts,
  readStayDraft,
  removeStayDraft,
  removeStayDrafts,
  writeStayDraft,
} from "../stayDraftStorage";
import { stayOfferingDraftKey } from "../stayOfferingDraft";

const roomA = stayOfferingDraftKey("venue-1", "room-a");
const roomB = stayOfferingDraftKey("venue-1", null);

beforeEach(async () => {
  await AsyncStorage.clear();
  jest.restoreAllMocks();
});

describe("#4718 draft storage", () => {
  it("writes, reads and removes one draft by its own key", async () => {
    await writeStayDraft(roomA, '{"savedAt":1}');
    expect(await readStayDraft(roomA)).toBe('{"savedAt":1}');
    await removeStayDraft(roomA);
    expect(await readStayDraft(roomA)).toBeNull();
  });

  it("keeps two drafts apart: writing one never erases the other (two web tabs)", async () => {
    await Promise.all([
      writeStayDraft(roomA, '{"savedAt":1}'),
      writeStayDraft(roomB, '{"savedAt":2}'),
    ]);
    expect(await readStayDraft(roomA)).toBe('{"savedAt":1}');
    expect(await readStayDraft(roomB)).toBe('{"savedAt":2}');
  });

  it("lists only draft keys, with unreadable ones as null", async () => {
    await AsyncStorage.setItem("mingla-business-draft-venue-v3", "{}");
    await writeStayDraft(roomA, '{"savedAt":42}');
    await writeStayDraft(roomB, "not json");
    const entries = await listStayDrafts();
    expect(entries.sort((a, b) => a.key.localeCompare(b.key))).toEqual(
      [
        { key: roomA, savedAt: 42 },
        { key: roomB, savedAt: null },
      ].sort((a, b) => a.key.localeCompare(b.key)),
    );
    await removeStayDrafts([roomB]);
    expect(await readStayDraft(roomB)).toBeNull();
    expect(await readStayDraft(roomA)).not.toBeNull();
  });

  it("never throws when storage refuses: the safety net switches off quietly", async () => {
    jest.spyOn(AsyncStorage, "getItem").mockRejectedValueOnce(new Error("private mode"));
    jest.spyOn(AsyncStorage, "setItem").mockRejectedValueOnce(new Error("disk full"));
    jest.spyOn(AsyncStorage, "removeItem").mockRejectedValueOnce(new Error("nope"));
    jest.spyOn(AsyncStorage, "getAllKeys").mockRejectedValueOnce(new Error("nope"));
    jest.spyOn(AsyncStorage, "multiRemove").mockRejectedValueOnce(new Error("nope"));
    await expect(readStayDraft(roomA)).resolves.toBeNull();
    await expect(writeStayDraft(roomA, "{}")).resolves.toBeUndefined();
    await expect(removeStayDraft(roomA)).resolves.toBeUndefined();
    await expect(listStayDrafts()).resolves.toEqual([]);
    await expect(removeStayDrafts([roomA])).resolves.toBeUndefined();
  });
});

describe("#4718 sign-out wipes every kept draft (Constitution #6)", () => {
  it("removes all draft keys and nothing else", async () => {
    await AsyncStorage.setItem("mingla-business-draft-venue-v3", "{}");
    await writeStayDraft(roomA, "{}");
    await writeStayDraft(stayOfferingDraftKey("venue-2", "room-z"), "{}");
    await clearStayOfferingDraftsFromDevice();
    const keys = await AsyncStorage.getAllKeys();
    expect(keys.filter((key) => key.startsWith(STAY_OFFERING_DRAFT_KEY_PREFIX))).toEqual([]);
    expect(keys).toContain("mingla-business-draft-venue-v3");
  });

  it("clearAllStores (the real sign-out reset) empties every kept draft", async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { clearAllStores } = require("../../../utils/clearAllStores") as typeof import("../../../utils/clearAllStores");
    await writeStayDraft(roomA, "{}");
    await writeStayDraft(stayOfferingDraftKey("venue-9", null), "{}");
    clearAllStores();
    // The wipe is fire-and-forget; let it finish.
    for (let tick = 0; tick < 5; tick += 1) await new Promise((resolve) => setImmediate(resolve));
    const keys = await AsyncStorage.getAllKeys();
    expect(keys.filter((key) => key.startsWith(STAY_OFFERING_DRAFT_KEY_PREFIX))).toEqual([]);
  });

  it("counts the wipe before it starts, so an open editor stops writing", async () => {
    const before = stayDraftWipeCount();
    const wiping = clearStayOfferingDraftsFromDevice();
    expect(stayDraftWipeCount()).toBe(before + 1);
    await wiping;
  });

  it("is wired into clearAllStores without loading the Stay editor", () => {
    // Source-level wiring proof: clearAllStores is the single sign-out reset,
    // and it must reach the drafts through the boot-safe helper, not by
    // importing the on-demand Stay chunk.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fs = require("fs") as typeof import("fs");
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const path = require("path") as typeof import("path");
    const source = fs.readFileSync(
      path.join(__dirname, "../../../utils/clearAllStores.ts"),
      "utf8",
    );
    expect(source).toMatch(/clearStayOfferingDraftsFromDevice\(\)/);
    expect(source).not.toMatch(/components\/stay/);
  });
});

describe("#4718 loading storage", () => {
  it("finds storage whether the module has a default export or is the store itself", async () => {
    // Metro, webpack and babel-jest hand a dynamic import back in different
    // shapes; a CommonJS module with no `default` used to switch the safety
    // net off silently.
    const store = new Map<string, string>();
    const flat = {
      getItem: async (key: string) => store.get(key) ?? null,
      setItem: async (key: string, value: string) => void store.set(key, value),
      removeItem: async (key: string) => void store.delete(key),
      getAllKeys: async () => [...store.keys()],
      multiRemove: async (keys: readonly string[]) => keys.forEach((key) => store.delete(key)),
    };
    // An ES module (default export) and a bare CommonJS store.
    for (const shape of [{ __esModule: true, default: flat }, flat]) {
      store.clear();
      await jest.isolateModulesAsync(async () => {
        jest.doMock("@react-native-async-storage/async-storage", () => shape);
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const isolated = require("../stayDraftStorage") as typeof import("../stayDraftStorage");
        await isolated.writeStayDraft(roomA, "kept");
        expect(await isolated.readStayDraft(roomA)).toBe("kept");
      });
      expect(store.get(roomA)).toBe("kept");
    }
  });

  it("switches the net off quietly when the module holds no storage", async () => {
    await jest.isolateModulesAsync(async () => {
      jest.doMock("@react-native-async-storage/async-storage", () => ({ default: {} }));
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const isolated = require("../stayDraftStorage") as typeof import("../stayDraftStorage");
      await expect(isolated.writeStayDraft(roomA, "x")).resolves.toBeUndefined();
      expect(await isolated.readStayDraft(roomA)).toBeNull();
      expect(await isolated.listStayDrafts()).toEqual([]);
    });
  });
});
