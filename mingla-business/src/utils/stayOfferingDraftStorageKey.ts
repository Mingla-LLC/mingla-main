/**
 * #4718 — the storage-key prefix of unsaved Room and Place drafts.
 *
 * One key per draft (`<prefix><venueId>:<offeringId|new>`), so two web tabs
 * editing different rooms never overwrite each other's draft. Dependency-free
 * so both the Stay editor (loaded on demand) and the sign-out wipe in the boot
 * bundle (`clearStayOfferingDrafts.ts`) can share it.
 */
export const STAY_OFFERING_DRAFT_KEY_PREFIX = "mingla-business.stayOfferingDraft.v1:";
