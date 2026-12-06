/**
 * #4720 — the creator brief keeps a draft on this device.
 *
 * "Hire a creator" / "Edit gig" held the brief in screen state only, so Close,
 * Back or a lost app took the host's writing with it. The screen now saves a
 * device draft a moment after each change, restores it on open, and clears it
 * once the gig is posted or the host chooses Discard.
 *
 * One draft per signed-in account, brand, listing and gig ("new" for a brief
 * not posted yet), so another account on the same phone never sees it.
 * AsyncStorage loads on use, never at module scope (a module-scope import
 * breaks the render suites). Storage failures are quiet: a draft is a
 * convenience, and the brief itself still posts.
 */
import { emptyBrief, type BriefForm } from "./gigBrief";

const KEY_PREFIX = "gig-brief-draft-v1:";
/** How long after the last change the draft is written. */
export const BRIEF_DRAFT_SAVE_DELAY_MS = 600;
export const BRIEF_DRAFT_RESTORED = "Draft restored";

type DraftStorage = Pick<
  typeof import("@react-native-async-storage/async-storage").default,
  "getItem" | "setItem" | "removeItem"
>;

const draftStorage = (): DraftStorage => {
  const storageModule =
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("@react-native-async-storage/async-storage") as
      | typeof import("@react-native-async-storage/async-storage")
      | typeof import("@react-native-async-storage/async-storage").default;
  return "default" in storageModule ? storageModule.default : storageModule;
};

export function briefDraftKey(input: {
  userId: string | null | undefined;
  brandId: string;
  listingKind: string;
  listingId: string;
  gigId: string | null;
}): string | null {
  if (!input.userId || !input.brandId) return null;
  return `${KEY_PREFIX}${input.userId}:${input.brandId}:${input.listingKind}:${
    input.listingId || "none"
  }:${input.gigId ?? "new"}`;
}

/**
 * A stored draft read back over the brief as it opened. Only fields the brief
 * still has, with the type the brief expects, are taken; anything else keeps
 * the opened value. Not a draft at all: null.
 */
export function parseBriefDraft(raw: string | null, opened: BriefForm): BriefForm | null {
  if (raw === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const form = (value as { form?: unknown }).form;
  if (typeof form !== "object" || form === null) return null;
  const stored = form as Record<string, unknown>;
  const shape = emptyBrief() as unknown as Record<string, unknown>;
  const next: Record<string, unknown> = { ...opened };
  for (const key of Object.keys(shape)) {
    if (!(key in stored)) continue;
    const field = stored[key];
    const sample = key in opened ? (opened as unknown as Record<string, unknown>)[key] : shape[key];
    const ok =
      key === "cityId"
        ? field === null || typeof field === "string"
        : Array.isArray(sample)
          ? Array.isArray(field) && field.every((item) => typeof item === "string")
          : typeof field === typeof sample;
    if (ok) next[key] = field;
  }
  return next as unknown as BriefForm;
}

export function serializeBriefDraft(form: BriefForm): string {
  return JSON.stringify({ v: 1, form });
}

const quiet = (action: string, error: unknown): void => {
  // A draft is a convenience: the brief still works without it.
  console.warn(`[gigBriefDraft] could not ${action} the draft:`, error);
};

export async function loadBriefDraft(key: string, opened: BriefForm): Promise<BriefForm | null> {
  try {
    return parseBriefDraft(await draftStorage().getItem(key), opened);
  } catch (error) {
    quiet("read", error);
    return null;
  }
}

export async function saveBriefDraft(key: string, form: BriefForm): Promise<void> {
  try {
    await draftStorage().setItem(key, serializeBriefDraft(form));
  } catch (error) {
    quiet("save", error);
  }
}

export async function clearBriefDraft(key: string): Promise<void> {
  try {
    await draftStorage().removeItem(key);
  } catch (error) {
    quiet("clear", error);
  }
}
