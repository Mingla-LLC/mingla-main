/**
 * #4962 — what the host typed, held in memory across "Import a file" when the
 * campaign has no draft yet (a draft needs an audience). The composer unmounts
 * while the CSV import is open; on "Back to your campaign" it takes this back.
 * One-shot, per brand, never persisted and never sent anywhere.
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

const stashes = new Map<string, ComposeImportStash>();

export function stashComposeForImport(brandId: string, stash: ComposeImportStash): void {
  stashes.set(brandId, { ...stash, sendChannels: [...stash.sendChannels] });
}

/** Returns and forgets the brand's stash (null when there is none). */
export function takeComposeImportStash(brandId: string): ComposeImportStash | null {
  const stash = stashes.get(brandId) ?? null;
  stashes.delete(brandId);
  return stash;
}
