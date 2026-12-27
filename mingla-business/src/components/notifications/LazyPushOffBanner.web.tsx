/**
 * #4931 — web has no push to turn on, so the "Notifications are off" banner is
 * never there. Its own file, so the banner and what it uses stay out of the web
 * build (see LazyPushOffBanner.tsx, the phones' one).
 */
import type React from "react";

import type { PushOffBannerProps } from "./PushOffBanner";

export const LazyPushOffBanner: React.FC<PushOffBannerProps> = () => null;
