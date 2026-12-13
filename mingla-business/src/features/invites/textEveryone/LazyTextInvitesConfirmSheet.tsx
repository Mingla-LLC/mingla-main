/** #4764 — lazy entry: the sheet's code loads only when it first opens. */
import React, { Suspense } from "react";

import type { TextInvitesConfirmSheetProps } from "./TextInvitesConfirmSheet";

import { loadInvitePeopleStep } from "../../../components/invites/LazyInvitePeopleStep";

// Loads with the invite chunk so the sheet shares one chunk with the rest of
// the invite UI (#4764; see the end of InvitePeopleStep.tsx).
const Impl = React.lazy(() => loadInvitePeopleStep().then((m) => ({ default: m.TextInvitesConfirmSheet })));

export function LazyTextInvitesConfirmSheet(props: TextInvitesConfirmSheetProps): React.ReactElement | null {
  const [opened, setOpened] = React.useState(props.visible);
  React.useEffect(() => {
    if (props.visible) setOpened(true);
  }, [props.visible]);
  if (!opened) return null;
  return (
    <Suspense fallback={null}>
      <Impl {...props} />
    </Suspense>
  );
}
