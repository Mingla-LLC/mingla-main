// orch-strict-grep-allow safearea-on-fullscreen-routes — renders the shared not-found screen, which handles its own safe area.
/**
 * /setup/{token} on a phone (#4847 S10). The upload page is web only (host.usemingla.com); Expo
 * Router needs this native sibling so the route tree stays the same. It renders not-found. It
 * ships only in a future Host app build, never as an OTA without Seth's approval (Standing hold).
 */
import React from "react";

import NotFoundScreen from "../+not-found";

export default function HostSetupNativeRoute(): React.ReactElement {
  return <NotFoundScreen />;
}
