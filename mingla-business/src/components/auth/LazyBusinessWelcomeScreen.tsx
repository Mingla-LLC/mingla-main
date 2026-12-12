/**
 * #4764 — the one lazy owner of the sign-in screen.
 *
 * Both `/` and `/auth` render the sign-in screen. A module that two route
 * chunks share is hoisted by Metro into the eager `__common` chunk, so every
 * visitor (signed-in Hosts, public buyer pages) downloaded the whole sign-in
 * screen at boot. Behind this one dynamic import it is its own chunk, fetched
 * only when someone is signed out. Do not import BusinessWelcomeScreen
 * statically outside tests (the brand setup flow follows the same rule, #3493).
 *
 * While the chunk loads it shows the same canvas and spinner as the boot
 * screen in app/index.tsx; if the chunk fails to load (offline), the shared
 * error view offers a retry that loads it again.
 */
import React, { Suspense, useCallback, useMemo, useState } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";

import { color } from "../../constants/designSystem";
import { ErrorBoundary } from "../ui/ErrorBoundary";
import type { BusinessWelcomeScreenProps } from "./BusinessWelcomeScreen";

export const loadBusinessWelcomeScreen = (): Promise<{
  default: React.ComponentType<BusinessWelcomeScreenProps>;
}> => import("./BusinessWelcomeScreen");

export default function LazyBusinessWelcomeScreen(props: BusinessWelcomeScreenProps): React.ReactElement {
  // A new generation re-runs the import after a failed load.
  const [generation, setGeneration] = useState(0);
  const Screen = useMemo(() => {
    void generation;
    return React.lazy(loadBusinessWelcomeScreen);
  }, [generation]);
  const retry = useCallback(() => setGeneration((current) => current + 1), []);
  return (
    <ErrorBoundary onReset={retry} style={styles.fill}>
      <Suspense
        fallback={
          <View style={styles.boot} testID="welcome-loading">
            <ActivityIndicator size="large" color={color.accentText} />
          </View>
        }
      >
        <Screen {...props} />
      </Suspense>
    </ErrorBoundary>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  boot: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    backgroundColor: color.canvas,
  },
});
