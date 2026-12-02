/**
 * #4718 — device storage for unsaved Room and Place drafts.
 *
 * AsyncStorage is loaded on first use, never at import: keeping a draft is a
 * safety net, so storage that is missing (a test renderer with no native
 * module) or refusing (web private mode, a full disk, a corrupt entry) must
 * switch the net off quietly, never break the editor. Every call resolves.
 */
import { STAY_OFFERING_DRAFT_KEY_PREFIX } from "../../utils/stayOfferingDraftStorageKey";

interface DraftStorage {
  getItem: (key: string) => Promise<string | null>;
  setItem: (key: string, value: string) => Promise<void>;
  removeItem: (key: string) => Promise<void>;
  getAllKeys: () => Promise<readonly string[]>;
  multiRemove: (keys: readonly string[]) => Promise<void>;
}

let storagePromise: Promise<DraftStorage | null> | null = null;

/**
 * The module's default export, or the module itself when a bundler or test
 * runner hands back a CommonJS module without one. Anything without
 * `getItem` is no storage at all.
 */
function asDraftStorage(module: unknown): DraftStorage | null {
  const candidates = [
    (module as { default?: unknown } | null)?.default,
    module,
  ];
  for (const candidate of candidates) {
    if (
      typeof candidate === "object" &&
      candidate !== null &&
      typeof (candidate as { getItem?: unknown }).getItem === "function"
    ) {
      return candidate as DraftStorage;
    }
  }
  return null;
}

function storage(): Promise<DraftStorage | null> {
  if (storagePromise === null) {
    storagePromise = import("@react-native-async-storage/async-storage")
      .then((module) => asDraftStorage(module))
      .catch(() => null);
  }
  return storagePromise;
}

/** The stored draft text, or null when there is none or storage refuses. */
export async function readStayDraft(key: string): Promise<string | null> {
  try {
    return (await (await storage())?.getItem(key)) ?? null;
  } catch {
    return null;
  }
}

export async function writeStayDraft(key: string, value: string): Promise<void> {
  try {
    await (await storage())?.setItem(key, value);
  } catch {
    // A full or refusing store loses the safety net, not the host's form.
  }
}

export async function removeStayDraft(key: string): Promise<void> {
  try {
    await (await storage())?.removeItem(key);
  } catch {
    // Nothing to keep; the next write replaces whatever is there.
  }
}

/** Every stored draft with its save time (null when unreadable). */
export async function listStayDrafts(): Promise<
  { key: string; savedAt: number | null }[]
> {
  try {
    const store = await storage();
    if (store === null) return [];
    const keys = (await store.getAllKeys()).filter((key) =>
      key.startsWith(STAY_OFFERING_DRAFT_KEY_PREFIX),
    );
    const entries: { key: string; savedAt: number | null }[] = [];
    for (const key of keys) {
      let savedAt: number | null = null;
      try {
        const parsed: unknown = JSON.parse((await store.getItem(key)) ?? "null");
        const value =
          typeof parsed === "object" && parsed !== null
            ? (parsed as { savedAt?: unknown }).savedAt
            : null;
        savedAt = typeof value === "number" && Number.isFinite(value) ? value : null;
      } catch {
        savedAt = null;
      }
      entries.push({ key, savedAt });
    }
    return entries;
  } catch {
    return [];
  }
}

export async function removeStayDrafts(keys: readonly string[]): Promise<void> {
  if (keys.length === 0) return;
  try {
    await (await storage())?.multiRemove(keys);
  } catch {
    // Pruning is housekeeping; the next open tries again.
  }
}

// Drafts a deliberate close ended (Discard, a landed save). An editor that
// unmounts flushes its pending write so a resize or reload keeps the last
// keystrokes, but never into a draft the host chose to end.
const endedKeys = new Set<string>();

/** The host closed the editor on purpose: delete the draft; nothing may write it back. */
export function endStayDraft(key: string): Promise<void> {
  endedKeys.add(key);
  return removeStayDraft(key);
}

/** An editor opened on this draft again: it may be written. */
export function reopenStayDraft(key: string): void {
  endedKeys.delete(key);
}

export function stayDraftEnded(key: string): boolean {
  return endedKeys.has(key);
}
