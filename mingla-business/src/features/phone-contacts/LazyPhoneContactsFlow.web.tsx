/**
 * #4764 — web build of LazyPhoneContactsFlow: web never has phone contacts
 * (isPhoneContactsAvailable is false there), so this renders nothing and does
 * not reference the flow's code, keeping it out of every web chunk. Same
 * exports as LazyPhoneContactsFlow.tsx; native resolves that file.
 */
import type React from "react";

import { isPhoneContactsAvailable } from "./phoneContactsAvailability";
import type { PhoneContactsFlowProps } from "./PhoneContactsFlow";

export type { PhoneContactsFlowProps };
export { isPhoneContactsAvailable };

export function LazyPhoneContactsFlow(_props: PhoneContactsFlowProps): React.ReactElement | null {
  return null;
}
