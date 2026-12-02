/**
 * #4490 — the venue page's workspace, loaded from the ONE Host venue owner
 * (venueHostScreens.ts). Every module it opens lives in that owner too, so the
 * classic modules and the #4490 feature modules share their models, services
 * and sheets inside one chunk instead of the venue route's chunk plus the
 * owner's (which hoisted them into the eager web `__common` chunk).
 *
 * #4691 — hotels open in this same workspace (the Stay workspace is retired).
 *
 * Same name and props as the shell, so `app/venue/[venueId]/index.tsx` still
 * mounts `<VenueSuiteShell`. Import-light: the venue route imports this file.
 */
import { createRetryableLazyErrorBoundary } from "../../ui/RetryableLazyBoundary";
import type { VenueSuiteShellProps } from "../VenueSuiteShell";
import { loadVenueHostScreens } from "./venueHostOwner";

export const VenueSuiteShell = createRetryableLazyErrorBoundary<VenueSuiteShellProps>(
  async () => ({ default: (await loadVenueHostScreens()).VenueSuiteShell }),
  { loadingLabel: "Loading your venue" },
);
