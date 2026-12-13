/**
 * #4764 — lazy entry for E. Renders nothing on web or on a binary without
 * expo-contacts; the flow's code loads only on first open.
 */
import React, { Suspense } from "react";

import { isPhoneContactsAvailable } from "./phoneContactsAvailability";
import type { PhoneContactsFlowProps } from "./PhoneContactsFlow";

export type { PhoneContactsFlowProps };
export { isPhoneContactsAvailable };

const Impl = React.lazy(() => import("./PhoneContactsFlow"));

export function LazyPhoneContactsFlow(props: PhoneContactsFlowProps): React.ReactElement | null {
  const [opened, setOpened] = React.useState(props.visible);
  React.useEffect(() => {
    if (props.visible) setOpened(true);
  }, [props.visible]);
  if (!opened || !isPhoneContactsAvailable()) return null;
  return (
    <Suspense fallback={null}>
      <Impl {...props} />
    </Suspense>
  );
}
