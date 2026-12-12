/** #4764 — lazy entry: the sheet's code loads only when it first opens. */
import React, { Suspense } from "react";

import type { TextInvitesConfirmSheetProps } from "./TextInvitesConfirmSheet";

const Impl = React.lazy(() => import("./TextInvitesConfirmSheet"));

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
