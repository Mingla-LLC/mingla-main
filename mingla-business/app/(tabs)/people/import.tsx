import React from "react";
import { Text, StyleSheet } from "react-native";
import { useLocalSearchParams, useNavigation, useRouter } from "expo-router";
import { SafeScreen } from "../../../src/components/ui/SafeScreen";
import { TopBar } from "../../../src/components/ui/TopBar";
import { RetryableLazyErrorBoundary } from "../../../src/components/ui/RetryableLazyBoundary";
import { useCurrentBrand } from "../../../src/hooks/useCurrentBrand";
import { color, type, space } from "../../../src/constants/designSystem";
import { composeReturnHref } from "../../../src/features/contact-import/composeReturn";

const loadContactImportFlow = async () => {
  const module = await import("../../../src/features/contact-import/ContactImportFlow");
  return { default: module.ContactImportFlow };
};

export default function ContactImportRoute(): React.ReactElement {
  const brand = useCurrentBrand();
  const router = useRouter();
  const navigation = useNavigation();
  const replacingRef = React.useRef(false);
  const params = useLocalSearchParams<{
    returnTo?: string | string[];
    brandId?: string | string[];
    draft?: string | string[];
    bookBefore?: string | string[];
  }>();
  const first = (value: string | string[] | undefined): string | undefined => (Array.isArray(value) ? value[0] : value);
  const routeBrandId = first(params.brandId);
  const returnTo = first(params.returnTo);
  // #4962 — opened from the campaign composer's "Who gets this?" sheet.
  const fromCompose = returnTo === "compose";
  const validRoute = (returnTo === "marketingPeople" || fromCompose) &&
    typeof routeBrandId === "string" && brand?.id === routeBrandId;
  const composeHref = composeReturnHref(first(params.draft), first(params.bookBefore));
  const returnToPeople = React.useCallback((): void => {
    replacingRef.current = true;
    router.replace("/(tabs)/marketing/people" as never);
  }, [router]);
  // #4962 — opened from the composer, every way out goes back to the campaign.
  const returnToCompose = React.useCallback((): void => {
    replacingRef.current = true;
    router.replace(composeHref as never);
  }, [composeHref, router]);
  const goBack = fromCompose ? returnToCompose : returnToPeople;
  React.useEffect(() => {
    const unsubscribe = navigation.addListener(
      "beforeRemove" as never,
      ((event: { preventDefault: () => void }) => {
        if (replacingRef.current) return;
        event.preventDefault();
        goBack();
      }) as never,
    );
    return unsubscribe;
  }, [navigation, goBack]);
  return (
    <SafeScreen edges={["top"]} style={s.host}>
      {/* #4764: the only way out on iOS. The flow's own importing guard still
          intercepts this while an import is running. */}
      <TopBar leftKind="back" onBack={goBack} rightSlot={null} />
      {brand && validRoute ? (
        <RetryableLazyErrorBoundary
          loader={loadContactImportFlow}
          accessibilityLiveRegion="polite"
          loadingLabel="Opening contact import…"
          componentProps={{
            brandId: brand.id,
            onViewBook: goBack,
            ...(fromCompose ? { viewBookLabel: "Back to your campaign" } : {}),
          }}
        />
      ) : (
        <Text style={s.empty} onPress={goBack} accessibilityRole="button">{fromCompose ? "This import belongs to another brand. Go back to your campaign and try again." : "This import belongs to another brand. Return to People and try again."}</Text>
      )}
    </SafeScreen>
  );
}
const s = StyleSheet.create({
  host: { backgroundColor: color.canvas },
  empty: { ...type.body, color: color.text2, padding: space[6] },
});
