import React from "react";
import { ActivityIndicator } from "react-native";

import type { StepBodyProps } from "./types";

const DeferredCreatorStep3Where = React.lazy(async () => {
  const module = await import("./CreatorStep3Where");
  return { default: module.CreatorStep3Where };
});

/**
 * #3281 bundle movement — the Where step is shared by the Event wizard, the
 * RSVP wizard and the published-event editor (three on-intent surfaces).
 * Keeping its implementation behind one dynamic boundary stops Metro hoisting
 * it into the eager `__common` chunk every public guest downloads. Same
 * pattern as LazyCreatorStep1Basics / LazyCreatorStep2When.
 */
export const CreatorStep3Where: React.FC<StepBodyProps> = (props) => (
  <React.Suspense
    fallback={<ActivityIndicator accessibilityLabel="Loading location" />}
  >
    <DeferredCreatorStep3Where {...props} />
  </React.Suspense>
);
