/**
 * #4962 — what the host typed, held across "Import a file" when the campaign
 * has no draft yet (a draft needs an audience). The composer unmounts while
 * the CSV import is open; on "Back to your campaign" it takes this back.
 * One-shot and per brand. In memory, plus this browser tab's sessionStorage on
 * web so a reload on the import page keeps the text (gone when the tab
 * closes). Never sent anywhere.
 */
import type { BlastChannel as CampaignChannel } from "../marketing/blastSendModel";

export interface ComposeImportStash {
  subject: string;
  body: string;
  /** Only text the host edited; null keeps the auto-fill from the email. */
  smsBody: string | null;
  pushBody: string | null;
  sendChannels: CampaignChannel[];
}

const STORAGE_PREFIX = "mingla.composeImportStash.";
const CHANNELS: readonly CampaignChannel[] = ["email", "sms", "push"];
const stashes = new Map<string, ComposeImportStash>();

function storage(): Storage | null {
  try {
    return (globalThis as { sessionStorage?: Storage }).sessionStorage ?? null;
  } catch {
    return null;
  }
}

function copy(stash: ComposeImportStash): ComposeImportStash {
  return { ...stash, sendChannels: [...stash.sendChannels] };
}

function parse(raw: string): ComposeImportStash | null {
  try {
    const value = JSON.parse(raw) as Partial<ComposeImportStash>;
    const textOrNull = (v: unknown): v is string | null => v === null || typeof v === "string";
    if (
      typeof value.subject !== "string" ||
      typeof value.body !== "string" ||
      !textOrNull(value.smsBody) ||
      !textOrNull(value.pushBody) ||
      !Array.isArray(value.sendChannels) ||
      !value.sendChannels.every((c) => CHANNELS.includes(c as CampaignChannel))
    ) {
      return null;
    }
    return {
      subject: value.subject,
      body: value.body,
      smsBody: value.smsBody,
      pushBody: value.pushBody,
      sendChannels: [...value.sendChannels],
    };
  } catch {
    return null;
  }
}

export function stashComposeForImport(brandId: string, stash: ComposeImportStash): void {
  stashes.set(brandId, copy(stash));
  try {
    storage()?.setItem(STORAGE_PREFIX + brandId, JSON.stringify(stash));
  } catch {
    // Storage blocked or full: the in-memory copy still carries the text.
  }
}

/** Returns and forgets the brand's stash (null when there is none). */
export function takeComposeImportStash(brandId: string): ComposeImportStash | null {
  let stash = stashes.get(brandId) ?? null;
  stashes.delete(brandId);
  const s = storage();
  try {
    const raw = s?.getItem(STORAGE_PREFIX + brandId) ?? null;
    if (stash === null && raw !== null) stash = parse(raw);
    s?.removeItem(STORAGE_PREFIX + brandId);
  } catch {
    // Storage blocked: only the in-memory copy can be returned.
  }
  return stash === null ? null : copy(stash);
}

/** Test-only: forget the in-memory copies, as a page reload would. */
export function __forgetInMemoryComposeStashesForTest(): void {
  stashes.clear();
}
