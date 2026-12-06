/**
 * #4718 — the storage-key prefix of unsaved Room and Place drafts.
 *
 * One key per draft (`<prefix><venueId>:<offeringId|new>`), so two web tabs
 * editing different rooms never overwrite each other's draft. Dependency-free
 * so both the Stay editor (loaded on demand) and the sign-out wipe in the boot
 * bundle (`clearStayOfferingDrafts.ts`) can share it.
 */
export const STAY_OFFERING_DRAFT_KEY_PREFIX = "mingla-business.stayOfferingDraft.v1:";

let wipes = 0;

/**
 * How many times sign-out has wiped the drafts in this app run. An editor
 * still on screen while the account signs out must not write its draft back
 * after the wipe (Constitution #6): it compares this count with the one it
 * opened with.
 */
export function stayDraftWipeCount(): number {
  return wipes;
}

/** Called by sign-out before the wipe starts. */
export function noteStayDraftWipe(): void {
  wipes += 1;
}
