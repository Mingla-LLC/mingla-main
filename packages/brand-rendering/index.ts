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
// #4737 — types only. The rules and the link row live in the links feature's
// lazy chunk (customLinksLoader.ts); a value re-export here would put them in
// every importer of this barrel (the business-web boot chunk, #4737 P1-1).
export type {
  CustomLink,
  CustomLinkIconKind,
  CustomLinkSocialPlatform,
  CustomLinkTapProps,
  CustomLinkUrlError,
  CustomLinkUrlResult,
} from "./customLinks";
export type { CustomLinksModule } from "./customLinksLoader";
