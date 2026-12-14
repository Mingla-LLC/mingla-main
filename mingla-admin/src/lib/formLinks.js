// Issue #4847 U10 (S20.8, S20.9) — a form's own-page link, and the tagged link
// for an ad or a post: utm_source (where it is used), utm_medium (the kind of
// place) and utm_campaign (a slug of the campaign name), so the lead's card
// keeps its source and ad.
export const SITE = "https://usemingla.com";

export const LINK_PLACES = Object.freeze([
  { id: "instagram", label: "Instagram", medium: "social" },
  { id: "tiktok", label: "TikTok", medium: "social" },
  { id: "facebook", label: "Facebook", medium: "social" },
  { id: "whatsapp", label: "WhatsApp", medium: "message" },
  { id: "email", label: "Email", medium: "email" },
  { id: "meta_ads", label: "Meta ad", medium: "paid_social" },
  { id: "google_ads", label: "Google ad", medium: "cpc" },
  { id: "flyer", label: "Flyer or table card", medium: "offline" },
]);

export function formLink(slug) {
  return slug ? `${SITE}/apply/${slug}` : "";
}

export function campaignSlug(name) {
  return String(name || "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
}

/** The link with utm tags; "" when there is no link or no place. */
export function taggedLink(slug, placeId, campaign) {
  const base = formLink(slug);
  const place = LINK_PLACES.find((p) => p.id === placeId);
  if (!base || !place) return "";
  const q = new URLSearchParams({ utm_source: place.id, utm_medium: place.medium });
  const c = campaignSlug(campaign);
  if (c) q.set("utm_campaign", c);
  return `${base}?${q.toString()}`;
}
