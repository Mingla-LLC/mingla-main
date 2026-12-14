// Issue #4847 M27 — many brands and places on one host card, and its possible duplicates.
//
// `links` is crm_record_get's list: [{ id, kind, target_id, name, city, is_live, is_main, source, sources,
// team_role, removable, also_on }]. A brand with source "team" is read from Mingla (the card's account is on
// that brand's team): it shows, but has no Remove. Older answers sent { brand, place }; they are read too.
import { BRAND_ROLE_WORDS } from "./opsModel.js";

/** The card's links as a list, whatever shape the server sent. */
export function linkList(links) {
  if (Array.isArray(links)) return links.filter(Boolean);
  if (links && typeof links === "object") {
    const out = [];
    if (links.brand) out.push({ id: null, kind: "brand", target_id: links.brand.id, name: links.brand.name, is_live: !!links.brand.is_live, is_main: true, source: "hand", sources: ["hand"], removable: false, also_on: [] });
    if (links.place) out.push({ id: null, kind: "place", target_id: links.place.id, name: links.place.name, city: links.place.city, is_main: true, source: "hand", sources: ["hand"], removable: false, also_on: [] });
    return out;
  }
  return [];
}

export function brandLinks(links) {
  return linkList(links).filter((l) => l.kind === "brand");
}

/** Brands (linked and on the team), each once. */
export function brandCount(links, record = null) {
  const ids = new Set(brandLinks(links).map((l) => l.target_id).filter(Boolean));
  if (ids.size === 0 && record?.brand_id) return 1;
  return ids.size;
}

/** The header pill: "Not signed up", "On Mingla" or "On Mingla · 3 brands". */
export function onMinglaLabel(links, record = null) {
  const n = brandCount(links, record);
  if (n === 0) return "Not signed up";
  return n === 1 ? "On Mingla" : `On Mingla · ${n} brands`;
}

/** Hover help for the pill. */
export function onMinglaHelp(links, record = null) {
  const n = brandCount(links, record);
  const places = linkList(links).filter((l) => l.kind === "place");
  if (n === 0) {
    const place = places[0]?.name;
    return place
      ? `They haven't signed up on Mingla yet. Linked to the place ${place}${places.length > 1 ? ` and ${places.length - 1} more` : ""}. When they sign up with this card's email, phone or handle, their brand links here by itself. Open to link a brand by hand.`
      : "They haven't signed up on Mingla yet. When they sign up with this card's email, phone or handle, their brand links here by itself. Open to link a brand by hand.";
  }
  return n === 1
    ? "This host is on one Mingla brand. Open to see it, add another brand or place, or change the main one."
    : `This host is on ${n} Mingla brands. The main brand decides Live. Open to see them all, add one or change the main one.`;
}

export function sourceWords(link) {
  const s = Array.isArray(link?.sources) ? link.sources : [link?.source].filter(Boolean);
  const bits = [];
  if (s.includes("team")) bits.push(`On the team${link?.team_role ? ` · ${BRAND_ROLE_WORDS[link.team_role] || "Team"}` : ""}`);
  if (s.includes("auto")) bits.push("Linked by itself");
  if (s.includes("merge")) bits.push("From a merge");
  return bits.join(" · ");
}

export const TEAM_HELP = "They're on this brand's team in Mingla.";

const REASON_WORDS = {
  shared_email: "Same email",
  shared_phone: "Same phone",
  shared_handle: "Same handle",
  same_account: "Same Mingla account",
  similar_name: "Similar name",
};

/** A duplicate's reason in plain words. */
export function duplicateReasonWords(dup) {
  const r = dup?.reason || "";
  if (REASON_WORDS[r]) return REASON_WORDS[r];
  if (r.startsWith("shared_")) return `Same ${r.slice(7).replace(/_/g, " ")}`;
  return "Looks alike";
}

/** The header flag: "" when there is none. */
export function duplicateFlagLabel(dups) {
  const n = Array.isArray(dups) ? dups.length : 0;
  if (n === 0) return "";
  return n === 1 ? "Possible duplicate" : `${n} possible duplicates`;
}

/** The toast after a link change that moved the card. */
export function linkMovedWords(answer, before) {
  const name = answer?.record?.name || before?.name || "The card";
  if (answer?.moved_to === "live") return { variant: "success", title: `${name} moved to Live` };
  if (answer?.moved_to === "setup" && before?.stage === "live") return { variant: "warning", title: `${name} moved back to Setting up`, description: "Its main brand has no public listing yet. Live sets itself again once it has." };
  if (answer?.moved_to === "setup") return { variant: "success", title: `${name} moved to Setting up` };
  return null;
}
