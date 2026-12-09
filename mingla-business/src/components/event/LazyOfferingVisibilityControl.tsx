/**
 * #4557 — the "who can see it" row and sheet load on demand. The event and RSVP
 * screens both render it, so a static import would hoist the whole control into
 * the eager web __common chunk. While the chunk loads, a blank band of the
 * row's height holds its place so the card does not jump.
 */
import React, { Suspense } from "react";
import { StyleSheet, View } from "react-native";

import type { OfferingVisibilityControlProps } from "./OfferingVisibilityControl";

const Control = React.lazy(() => import("./OfferingVisibilityControl"));
const styles = StyleSheet.create({ placeholder: { minHeight: 52 } });
const placeholder = <View style={styles.placeholder} />;

export function LazyOfferingVisibilityControl(
  props: OfferingVisibilityControlProps,
): React.ReactElement {
  return (
    <Suspense fallback={placeholder}>
      <Control {...props} />
    </Suspense>
  );
}
