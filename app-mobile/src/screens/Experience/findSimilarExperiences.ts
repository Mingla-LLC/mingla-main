/**
 * #4969 (D3) — "Find similar" on an ended experience opens Discover on the
 * Experiences category. The experience page sits above the tab shell (an
 * expo-router route or an overlay sheet), so it closes itself first and the
 * shell's own destination sink switches the page once the page's window has
 * gone (I-4832-NO-NAVIGATE-UNDER-CLOSING-WINDOW). "More from <brand>" is the
 * page's existing brand route and needs nothing here.
 */
import { router } from "expo-router";

import { openShellDestination } from "../../services/deepLinkService";
import { useAppStore } from "../../store/appStore";
import { runAfterClosingWindowsGone } from "../../store/nativeSurfaceStore";

export function openFindSimilarExperiences(options: { close: () => void }): void {
  useAppStore.getState().setDiscoverSelectedKind("experiences");
  options.close();
  runAfterClosingWindowsGone(() => {
    if (!openShellDestination({ kind: "page", page: "discover" })) {
      router.replace("/" as never);
    }
  });
}
