// Seth 12 Dec (#4847): the brands and offerings a host card lists (components/crm/HostBrandsOfferings.jsx).
import { brandLinks } from "./cardLinksModel.js";

/** The brands to show: each brand once, main first. */
export function hostBrands(links, record) {
  const seen = new Map();
  for (const l of brandLinks(links)) {
    if (!l.target_id || seen.has(l.target_id)) continue;
    seen.set(l.target_id, { id: l.target_id, name: l.name || "Brand", main: !!l.is_main, live: !!l.is_live, role: l.team_role || "" });
  }
  if (seen.size === 0 && record?.brand_id) seen.set(record.brand_id, { id: record.brand_id, name: record.brand_name || "Brand", main: true, live: false, role: "" });
  return [...seen.values()].sort((a, b) => Number(b.main) - Number(a.main) || a.name.localeCompare(b.name));
}

/** Offerings from several brands, newest start first, each tagged with its brand. */
export function mergeOfferings(perBrand) {
  const out = [];
  for (const { brand, rows } of perBrand) for (const o of rows || []) out.push({ ...o, brand_name: brand.name });
  return out.sort((a, b) => String(b.start_at || "").localeCompare(String(a.start_at || "")));
}


/**
 * Venues: the brands' own venues (venue listings) and places linked to the card by hand, each once.
 * A brand venue carries brand_name; a hand-linked place has source "place".
 */
export function mergeVenues(perBrand, links) {
  const out = [];
  const seen = new Set();
  for (const { brand, rows } of perBrand) {
    for (const v of rows || []) {
      if (!v?.id || seen.has(v.id)) continue;
      seen.add(v.id);
      out.push({ id: v.id, name: v.name || "Unnamed venue", city: v.city || "", brand_name: brand.name, source: "brand" });
    }
  }
  for (const l of Array.isArray(links) ? links : []) {
    if (l?.kind !== "place" || !l.target_id || seen.has(l.target_id)) continue;
    seen.add(l.target_id);
    out.push({ id: l.target_id, name: l.name || "Place", city: l.city || "", brand_name: "", source: "place" });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}
