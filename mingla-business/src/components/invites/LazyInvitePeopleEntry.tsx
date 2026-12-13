/** #4764 — the guest-list / Blasts invite entry, loaded only on first open. */
import React, { Suspense } from "react";

import type { InviteEvent, InviteSent } from "./ContactImportSheet";

import { loadInvitePeopleStep } from "./LazyInvitePeopleStep";

// Loads with the invite chunk (#1780 owner; see the end of InvitePeopleStep.tsx).
const Impl = React.lazy(() => loadInvitePeopleStep().then((m) => ({ default: m.InvitePeopleController })));

export type LazyInvitePeopleControllerProps = {
  open: boolean;
  brandId: string;
  brandName: string;
  event: InviteEvent;
  onClose: () => void;
  onSent: (r: InviteSent) => void;
};

export function LazyInvitePeopleController(props: LazyInvitePeopleControllerProps): React.ReactElement | null {
  const [opened, setOpened] = React.useState(props.open);
  React.useEffect(() => {
    if (props.open) setOpened(true);
  }, [props.open]);
  if (!opened) return null;
  return (
    <Suspense fallback={null}>
      <Impl {...props} />
    </Suspense>
  );
}
