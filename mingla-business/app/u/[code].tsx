// orch-strict-grep-allow safearea-on-fullscreen-routes — renders the shared not-found screen, which handles its own safe area.
/**
 * /u/{code} on a phone (#4847 B3). The upload page is web only (host.usemingla.com/u/<code>); Expo Router needs this
 * native sibling so the route tree stays the same. It renders not-found. It ships only in a future Host app build,
 * never as an OTA without Seth's approval (Standing hold).
 */
import React from "react";

import NotFoundScreen from "../+not-found";

export default function HostUploadLinkNativeRoute(): React.ReactElement {
  return <NotFoundScreen />;
}
