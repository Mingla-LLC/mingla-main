/**
 * #4736 (OD-1 b) — the payment partner's NATIVE payouts component
 * (`ConnectPayouts`, @stripe/stripe-react-native 0.65.1): add or change the
 * bank and manage payouts inside the Host app. Same lazy SDK load, provider
 * and appearance as ConnectOnboardingNative, and the same injection guard
 * (I-4736-CONNECT-INJECTION-SAFE). Unlike onboarding, the SDK's payouts
 * component is inline (no modal of its own); NativePayoutsFlow puts it in our
 * own full-screen modal, and this view draws the Graphite top bar with Close.
 *
 * Copy never names the payment partner and never says "business".
 */
import React, { useEffect, useMemo, useRef } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { color, space } from "../../constants/designSystem";
import { Icon } from "../ui/Icon";
import { MINGLA_CONNECT_APPEARANCE } from "./connectAppearance";
import {
  NATIVE_CONNECT_LOAD_TIMEOUT_MS,
  loadStripeConnectModule,
  readPublishableKey,
} from "./ConnectOnboardingNative.native";
import { buildNativePayoutsInjectedObject, findWebViewInjectionHazards } from "./nativeConnectOnboarding";
import { secureSetupT } from "./secureSetupCopy";

export interface ConnectPayoutsNativeProps {
  title: string;
  /** Minted for the "payouts" surface right before opening. */
  clientSecret: string;
  /** Mints a fresh "payouts" session when the SDK asks again. */
  fetchFreshClientSecret: () => Promise<string>;
  onClose: () => void;
  onLoadError: (event: unknown) => void;
}

const APPEARANCE = MINGLA_CONNECT_APPEARANCE;

export const nativePayoutsInjectionHazards = (): string[] =>
  findWebViewInjectionHazards(buildNativePayoutsInjectedObject(APPEARANCE));

export const ConnectPayoutsNative: React.FC<ConnectPayoutsNativeProps> = ({
  title,
  clientSecret,
  fetchFreshClientSecret,
  onClose,
  onLoadError,
}) => {
  const injectionUnsafe = useMemo(() => nativePayoutsInjectionHazards().length > 0, []);
  const sdk = injectionUnsafe ? null : loadStripeConnectModule();
  const publishableKey = readPublishableKey();
  const firstSecretUsedRef = useRef(false);
  const fetchFreshRef = useRef(fetchFreshClientSecret);
  fetchFreshRef.current = fetchFreshClientSecret;
  const onLoadErrorRef = useRef(onLoadError);
  onLoadErrorRef.current = onLoadError;
  const loadedRef = useRef(false);
  const erroredRef = useRef(false);
  const reportError = (event: unknown): void => {
    if (erroredRef.current) return;
    erroredRef.current = true;
    onLoadErrorRef.current(event);
  };
  const reportErrorRef = useRef(reportError);
  reportErrorRef.current = reportError;

  const connectInstance = useMemo(() => {
    if (sdk === null || publishableKey === null) return null;
    return sdk.loadConnectAndInitialize({
      publishableKey,
      fetchClientSecret: async (): Promise<string> => {
        if (!firstSecretUsedRef.current) {
          firstSecretUsedRef.current = true;
          return clientSecret;
        }
        return fetchFreshRef.current();
      },
      appearance: APPEARANCE,
    });
  }, [sdk, publishableKey, clientSecret]);

  const unavailable = sdk === null || connectInstance === null;
  useEffect(() => {
    if (!unavailable) return;
    reportErrorRef.current(
      injectionUnsafe
        ? { error: { type: "injection_unsafe", message: "injection_unsafe" } }
        : {
          error: {
            type: "native_unavailable",
            message: publishableKey === null ? "publishable_key_missing" : "native_module_missing",
          },
        },
    );
  }, [unavailable, injectionUnsafe, publishableKey]);

  useEffect(() => {
    if (unavailable) return;
    const timer = setTimeout(() => {
      // #4736 rework 3 (review finding 4) — onLoaderStart is the LATEST public
      // signal @stripe/stripe-react-native 0.65.1 exposes: the page calls
      // pageDidLoad as soon as its bridge is up (before the component exists), and
      // the component's "componentLoaded" message is consumed inside
      // EmbeddedComponent for analytics only (no prop). After onLoaderStart the
      // component draws its own loading and error UI (the partner's documented
      // contract), and any later failure still arrives through onLoadError.
      // A later "content shown" timer needs an SDK patch (out of scope).
      if (loadedRef.current) return;
      reportErrorRef.current({ error: { type: "load_timeout", message: "native_load_timeout" } });
    }, NATIVE_CONNECT_LOAD_TIMEOUT_MS);
    return (): void => clearTimeout(timer);
  }, [unavailable]);

  if (sdk === null || connectInstance === null) return null;
  const { ConnectComponentsProvider, ConnectPayouts } = sdk;

  return (
      <View style={styles.root} testID="native-payouts">
        <View style={styles.bar}>
          <Pressable
            onPress={onClose}
            accessibilityRole="button"
            accessibilityLabel={secureSetupT("secureSetup.close")}
            hitSlop={8}
            style={styles.close}
          >
            <Icon name="close" size={20} color={color.text1} />
          </Pressable>
          <Text style={styles.title} accessibilityRole="header" numberOfLines={1}>
            {title}
          </Text>
          <View style={styles.close} />
        </View>
        <ConnectComponentsProvider connectInstance={connectInstance}>
          <ConnectPayouts
            style={styles.component}
            onLoaderStart={(): void => {
              loadedRef.current = true;
            }}
            onLoadError={(event: unknown): void => reportErrorRef.current(event)}
          />
        </ConnectComponentsProvider>
      </View>
  );
};

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.canvas },
  bar: {
    height: 52,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: space[2],
  },
  close: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  title: {
    flex: 1,
    textAlign: "center",
    fontSize: 17,
    fontWeight: "700",
    color: color.text1,
  },
  component: { flex: 1 },
});

export default ConnectPayoutsNative;
