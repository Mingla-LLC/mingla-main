import { newUuid } from "../../lib/secureId";

/** Issue #3563 — secure, retry-stable UUIDs for unsaved modifier drafts (#4656 owner). */
export function createMenuModifierDraftId(): string {
  return newUuid();
}
