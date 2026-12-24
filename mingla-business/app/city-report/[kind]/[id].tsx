/**
 * /city-report/[kind]/[id] — #5023. One report for an event, RSVP, experience or venue, opened from
 * its City report tile. `brand` travels in the link (the server checks membership); a link without
 * it falls back to the brand the host is in.
 */
import React, { useCallback } from "react";
import { StyleSheet, Text, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useOfferingPromote } from "../../../src/components/offering/OfferingHome";
import { Spinner } from "../../../src/components/ui/Spinner";
import { useCurrentBrandRole } from "../../../src/hooks/useCurrentBrandRole";
import { useHostShellTheme } from "../../../src/hooks/useHostTheme";
import { useCurrentBrandStore } from "../../../src/store/currentBrandStore";
import { BRAND_ROLE_RANK } from "../../../src/utils/brandRole";
import {
  cityReportAddLocationHref,
  cityReportEditTimeHref,
  cityReportHomeHref,
  parseCityReportKind,
} from "../../../src/utils/cityReportRoute";
import { ScrollView } from "../../../src/wrappers/SmartScrollView";

const LazyCityReportScreen = React.lazy(() =>
  import("../../../src/components/cityReport/CityReportScreen").then((m) => ({ default: m.CityReportScreen })),
);

const one = (value: string | string[] | undefined): string | null =>
  (Array.isArray(value) ? value[0] : value) ?? null;

export default function CityReportRoute(): React.ReactElement {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const theme = useHostShellTheme();
  const params = useLocalSearchParams<{
    kind: string | string[];
    id: string | string[];
    brand?: string | string[];
    view?: string | string[];
  }>();
  const kind = parseCityReportKind(one(params.kind));
  const id = one(params.id);
  const currentBrandId = useCurrentBrandStore((s) => s.currentBrandId);
  const brandId = one(params.brand) ?? currentBrandId;
  const role = useCurrentBrandRole(brandId);
  const canEdit = !role.isLoading && !role.isError && role.rank >= BRAND_ROLE_RANK.event_manager;
  const promote = useOfferingPromote(kind === "venue" ? null : brandId, id, role.rank);

  const handleBack = useCallback((): void => {
    if (router.canGoBack()) router.back();
    else if (kind !== null && id !== null) router.replace(cityReportHomeHref(kind, id) as never);
    else router.replace("/home" as never);
  }, [id, kind, router]);

  const loading = (
    <View style={styles.center}>
      <Spinner size={36} color={theme.spinner} />
    </View>
  );

  return (
    <View style={[styles.host, { paddingTop: insets.top, backgroundColor: theme.canvas }]}>
      {kind === null || id === null ? (
        <ScrollView contentContainerStyle={styles.missing} testID="city-report-missing">
          <Text style={[styles.missingText, { color: theme.text2 }]}>This report could not be found.</Text>
        </ScrollView>
      ) : brandId === null ? (
        loading
      ) : (
        <React.Suspense fallback={loading}>
          <LazyCityReportScreen
            key={`${kind}-${id}`}
            kind={kind}
            id={id}
            brandId={brandId}
            initialView={one(params.view) === "dates" ? "dates" : "night"}
            onBack={handleBack}
            onEditTime={canEdit ? () => router.push(cityReportEditTimeHref(kind, id) as never) : undefined}
            onAddLocation={canEdit ? () => router.push(cityReportAddLocationHref(kind, id) as never) : undefined}
            onPromote={promote.enabled ? promote.open : undefined}
          />
        </React.Suspense>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  host: { flex: 1 },
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24 },
  missing: { flexGrow: 1, alignItems: "center", justifyContent: "center", padding: 24 },
  missingText: { fontSize: 15, lineHeight: 22, textAlign: "center" },
});
