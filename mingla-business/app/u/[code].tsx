// orch-strict-grep-allow safearea-on-fullscreen-routes — renders the shared not-found screen, which handles its own safe area.
/**
 * /u/{code} on a phone (#4847 B3). The upload page is web only (host.usemingla.com/u/<code>); Expo Router needs this
 * native sibling so the route tree stays the same. It renders not-found. It ships only in a future Host app build,
 * never as an OTA without Seth's approval (Standing hold).
 */
import React, { Suspense } from "react";

// Lazy on purpose: the web export bundles this sibling too, and a static import of +not-found from
// several route files hoists the whole not-found screen into the eager __common chunk (#4847).
const LazyNotFound = React.lazy(() => import("../+not-found"));

function NotFoundScreen(): React.ReactElement {
  return (
    <Suspense fallback={null}>
      <LazyNotFound />
    </Suspense>
  );
}

export default function HostUploadLinkNativeRoute(): React.ReactElement {
  return <NotFoundScreen />;
}
