// #4847 B1: the words of a host card's Contacts (components/crm/HostContacts.jsx). Team rows are a name and a role,
// never an email or a phone (Seth, 12 Dec). Pure module; a plain node test pins it.
import { BRAND_ROLE_WORDS } from "./opsModel.js";

/** "Admin · Lantern Room" (the brand only when the host is on more than one brand); a card row: "Host card · Onboarding". */
export function teamLine(row, multiBrand = false) {
  if (row?.source === "card") return ["Host card", stageWords(row.card_stage), multiBrand ? row.brand_name : ""].filter(Boolean).join(" · ");
  const role = BRAND_ROLE_WORDS[row?.role] || "Team member";
  return [role, multiBrand ? row?.brand_name : "", row?.card_id ? `Has a card${row.card_stage ? ` · ${stageWords(row.card_stage)}` : ""}` : ""]
    .filter(Boolean).join(" · ").replace(/\S+@\S+/g, "");
}

export function stageWords(stage) {
  const s = String(stage || "").replace(/_/g, " ");
  return s ? s[0].toUpperCase() + s.slice(1) : "";
}

/** The host's own line under their name: "Owner · Lantern Room, Harmattan Club" (role on Mingla, then their brands). */
export function hostRoleLine(host, record) {
  const role = BRAND_ROLE_WORDS[host?.role] || "";
  const brands = Array.isArray(host?.brands) ? host.brands.filter(Boolean) : [];
  const business = brands.length ? brands.join(", ") : String(record?.business || record?.business_name || "");
  return [role, business].filter(Boolean).join(" · ") || "No brand on Mingla yet";
}

/** The count chip: "1 host · 3 team", "1 host", "None yet". */
export function contactsCountWords(data, unknown = false) {
  const team = (Array.isArray(data?.team) ? data.team.length : 0) + (Number(data?.more) || 0);
  if (unknown && !team) return "None yet";
  return team ? `1 host · ${team} team` : "1 host";
}
