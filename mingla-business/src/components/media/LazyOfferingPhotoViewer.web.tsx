/**
 * issue #4921 — web build of LazyOfferingPhotoViewer: nothing loads or mounts
 * until a photo is tapped (request !== null). The viewer's chunk then loads
 * once and opens at the tapped photo; while it loads, nothing is drawn. A
 * failed chunk load throws to the route's error boundary, never silently, the
 * same as the other on-intent web chunks (OnIntentLazySheet).
 */
import React from "react";

import type { OfferingPhotoViewerProps } from "./OfferingPhotoViewer";

export type { OfferingPhotoViewerProps } from "./OfferingPhotoViewer";

const DeferredOfferingPhotoViewer = React.lazy(async () => {
  const module = await import("./OfferingPhotoViewer");
  return { default: module.OfferingPhotoViewer };
});

export function OfferingPhotoViewer(props: OfferingPhotoViewerProps): React.ReactElement | null {
  // A closed viewer draws nothing (OfferingPhotoViewer returns null too).
  if (props.request === null) return null;
  return (
    <React.Suspense fallback={null}>
      <DeferredOfferingPhotoViewer {...props} />
    </React.Suspense>
  );
}
