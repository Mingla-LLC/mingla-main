/**
 * #4737 — a tap on one of a brand's own links (About tab), for the business
 * adapter (buyer web, Host in-app brand page, web preview).
 *
 *   Web:    records `brand_custom_link_tapped` (consent-gated captureWeb). The
 *           renderer's row is an <a target="_blank" rel="noopener noreferrer">,
 *           so the browser opens it; opening here too would open it twice.
 *   Native: opens the in-app browser (expo-web-browser, loaded on tap so it
 *           never joins a boot chunk); on failure falls back to
 *           Linking.openURL, and a second failure is logged, never swallowed.
 *           Host-native viewing of a brand page is not counted (the same rule
 *           as captureOfferingPageView).
 *
 * It deliberately records NOTHING against the brand's website CTA
 * (captureOfferingCta "website" / recordShareDestination "website"): those
 * counts stay the brand's own website only, so Insights stays truthful.
 */
// #4737 rework (P1-1) — types only: the rules arrive through the links
// feature's lazy chunk (`loadRules`), never a static import on business web.
import type { CustomLinksModule } from "@mingla/brand-rendering/customLinksLoader";

export const BRAND_CUSTOM_LINK_TAPPED = "brand_custom_link_tapped";

export interface BrandCustomLinkTapDeps {
  platform: string;
  capture: (event: string, props: Record<string, unknown>) => void;
  /** The links feature's chunk (already loaded when a row was tapped). */
  loadRules: () => Promise<Pick<CustomLinksModule, "customLinkTapProps">>;
  openBrowser: (url: string) => Promise<unknown>;
  openUrl: (url: string) => Promise<unknown>;
  warn: (message: string, detail: string) => void;
}

export interface BrandCustomLinkTap {
  brand: { id: string; slug: string };
  link: { label: string; url: string };
  /** 1-based. */
  position: number;
  linkCount: number;
}

const message = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export const handleBrandCustomLinkTap = async (
  tap: BrandCustomLinkTap,
  deps: BrandCustomLinkTapDeps,
): Promise<void> => {
  if (deps.platform === "web") {
    let rules: Pick<CustomLinksModule, "customLinkTapProps">;
    try {
      rules = await deps.loadRules();
    } catch (error: unknown) {
      deps.warn("[public-brand] could not record custom link tap", message(error));
      return;
    }
    const { customLinkTapProps } = rules;
    deps.capture(
      BRAND_CUSTOM_LINK_TAPPED,
      { ...customLinkTapProps({
        brand: tap.brand,
        url: tap.link.url,
        position: tap.position,
        linkCount: tap.linkCount,
        surface: "buyer_web",
      }) },
    );
    return;
  }
  try {
    await deps.openBrowser(tap.link.url);
  } catch (browserError: unknown) {
    try {
      await deps.openUrl(tap.link.url);
    } catch (linkError: unknown) {
      deps.warn(
        "[public-brand] could not open custom link",
        `${message(browserError)}; ${message(linkError)}`,
      );
    }
  }
};
