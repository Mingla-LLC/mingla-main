/**
 * #4736 (S2) — the phone-side answer for an old secure-setup link
 * (/connect-onboarding, /connect-account-management, /connect-tax-registrations
 * and the partner pages) that Android or iOS hands to the app. It never shows
 * a screen and never opens a browser: a valid brand_id goes to that brand's
 * Payments page, anything else to Account. The page's session in the link is
 * ignored (it is never read here).
 */
import React from "react";
import { Redirect, useLocalSearchParams } from "expo-router";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Where an old secure-setup link lands on a phone. */
export const connectLinkRedirectTarget = (brandId: unknown): string => {
  const id = Array.isArray(brandId) ? brandId[0] : brandId;
  return typeof id === "string" && UUID.test(id.trim())
    ? `/brand/${id.trim().toLowerCase()}/payments`
    : "/(tabs)/account";
};

export const ConnectLinkRedirect: React.FC = () => {
  const params = useLocalSearchParams<{ brand_id?: string | string[] }>();
  return <Redirect href={connectLinkRedirectTarget(params.brand_id) as never} />;
};

export default ConnectLinkRedirect;
