export { PublicBrandPage } from "./PublicBrandPage";
// META-ORCH-1255(C) — the shared menu section renderer (the venue public page
// §6.6 reuses the brand page's Menu composition verbatim, currency-aware).
// META-ORCH-1255(R2): lives in its own module for the ORCH-1083 bundle budget;
// bundle-sensitive consumers (the venue page) use the DEEP specifier
// "@mingla/brand-rendering/PublicMenuSections" instead of this barrel.
export { PublicMenuSections } from "./PublicMenuSections";
export {
  PublicVenueTabs,
  type PublicVenueTab,
  type PublicVenueTabsProps,
} from "./PublicVenueTabs";
export type {
  PublicBrand,
  PublicBrandCallbacks,
  PublicBrandContact,
  PublicBrandEvent,
  PublicBrandExperience,
  PublicBrandLinks,
  PublicBrandOfferingSection,
  PublicBrandPageProps,
  PublicBrandTab,
  PublicBrandTicket,
  PublicBrandTrip,
  PublicBrandUpcoming,
  PublicBrandVenueSummary,
  PublicMediaType,
  PublicMenuGroup,
  PublicMenuItem,
  PublicVenueDetail,
} from "./types";
// #4737 — the one rules module for a brand's own links, and the public row
// (the Host editor previews it). Pure module + one component.
export {
  CUSTOM_LINK_LABEL_MAX,
  CUSTOM_LINK_MAX,
  CUSTOM_LINK_URL_MAX,
  BRAND_CUSTOM_LINK_TAPPED,
  customLinkHost,
  customLinkTapProps,
  customLinkIconKind,
  isDuplicateCustomLink,
  normalizeCustomLinkUrl,
  readCustomLinks,
  readPublicBrandLinks,
  socialPlatformForUrl,
  validateCustomLinkLabel,
  type CustomLink,
  type CustomLinkIconKind,
  type CustomLinkSocialPlatform,
  type CustomLinkTapProps,
  type CustomLinkUrlError,
  type CustomLinkUrlResult,
} from "./customLinks";
export { CustomLinkRow, CustomLinksBlock } from "./CustomLinksBlock";
