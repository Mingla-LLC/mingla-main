import { newUuid } from "../../lib/secureId";

/** #1774 / #4656 — people request ids come from the one secure ID owner. */
export function createPeopleRequestId(): string {
  return newUuid();
}
