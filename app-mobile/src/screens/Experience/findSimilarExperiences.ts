/**
 * #4969 (D3) — "Find similar" on an ended experience opens Discover on the
 * Experiences kind filtered to the same category: the experience's intents,
 * which are Discover's "Good for" ids (adventurous, first-date, romantic,
 * group-fun). No matching intent → the unfiltered Experiences list.
 *
 * The experience page sits above the tab shell (an expo-router route or an
 * overlay sheet), so it closes itself first and the shell's destination sink
 * switches the page once the page's window has gone
 * (I-4832-NO-NAVIGATE-UNDER-CLOSING-WINDOW). DiscoverScreen applies the
 * one-shot `discoverPendingFilters` request (also when already mounted).
 */
import { router } from "expo-router";

import { openShellDestination } from "../../services/deepLinkService";
import { useAppStore } from "../../store/appStore";
import { runAfterClosingWindowsGone } from "../../store/nativeSurfaceStore";
import { similarExperienceFilters } from "./similarExperienceFilters";

export function openFindSimilarExperiences(options: {
  intents: ReadonlyArray<string> | null | undefined;
  close: () => void;
}): void {
  const store = useAppStore.getState();
  store.setDiscoverSelectedKind("experiences");
  store.setDiscoverPendingFilters(similarExperienceFilters(options.intents));
  options.close();
  runAfterClosingWindowsGone(() => {
    if (!openShellDestination({ kind: "page", page: "discover" })) {
      router.replace("/" as never);
    }
  });
}
