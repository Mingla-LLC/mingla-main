/**
 * #4931 — the only way Home, Chats and Notifications show the "Notifications
 * are off" banner. The banner and its push-health hook load through this one
 * `import()` on a phone, and never on web (where the banner is always hidden),
 * so they stay out of the eager web `__common` chunk (bundle-baseline-movement).
 * Do not import PushOffBanner statically from a route or a shared screen.
 */
import React from "react";
import { Platform } from "react-native";

import type { PushOffBannerProps } from "./PushOffBanner";

const PushOffBanner = React.lazy(() =>
  import("./PushOffBanner").then((module) => ({ default: module.PushOffBanner })),
);

export const LazyPushOffBanner: React.FC<PushOffBannerProps> = (props) => {
  // The banner's own state is "web" there, which shows nothing: skip the load.
  if (Platform.OS === "web") return null;
  return (
    <React.Suspense fallback={null}>
      <PushOffBanner {...props} />
    </React.Suspense>
  );
};
