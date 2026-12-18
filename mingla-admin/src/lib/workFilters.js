// Issue #4847 S18 — the one filter bar's rules (Next up, Pipeline, Calls).
//
// Pure module: no React, no Supabase. Values in one filter match ANY; different
// filters must ALL match (S18.2). Every filter lives in the address, so Share
// link reproduces the board (S18.10): owner=, stage=, grade=, source=,
// country=, city=, parked=1, lost=1, overdue=1, q=. Several values are comma
// separated.

export const PIPELINE_FIELDS = Object.freeze(["owner", "stage", "grade", "source", "country", "city"]);
export const CALLS_FIELDS = Object.freeze(["owner", "country"]);
const MULTI = new Set(["owner", "stage", "grade", "source", "country", "city"]);
const FLAGS = new Set(["parked", "lost", "overdue"]);
const SAFE = /^[A-Za-z0-9_.@+:-]{1,120}$/;

/** The filters in a query string: { owner: [...], …, parked, lost, overdue, q }. */
export function parseFilters(search) {
  let p;
  try { p = new URLSearchParams(typeof search === "string" ? search : ""); } catch { p = new URLSearchParams(); }
  const out = { q: String(p.get("q") || "").slice(0, 160) };
  for (const k of MULTI) {
    out[k] = String(p.get(k) || "").split(",").map((v) => v.trim()).filter((v) => SAFE.test(v)).slice(0, 30);
  }
  for (const k of FLAGS) out[k] = p.get(k) === "1";
  return out;
}

/** The same query string with these filters (empty ones removed). */
export function withFilters(search, filters) {
  const p = new URLSearchParams(typeof search === "string" ? search : "");
  for (const k of MULTI) {
    const v = Array.isArray(filters?.[k]) ? filters[k].filter(Boolean) : [];
    if (v.length) p.set(k, v.join(",")); else p.delete(k);
  }
  for (const k of FLAGS) { if (filters?.[k]) p.set(k, "1"); else p.delete(k); }
  if (filters?.q) p.set("q", filters.q); else p.delete("q");
  return p.toString();
}

export function activeCount(filters) {
  let n = 0;
  for (const k of MULTI) if (filters?.[k]?.length) n++;
  for (const k of FLAGS) if (filters?.[k]) n++;
  if (filters?.q) n++;
  return n;
}

/** The value(s) a row has for a field ("none" for a missing owner or grade). */
export function rowValues(row, field, me) {
  switch (field) {
    case "owner": {
      const owners = (row.owners || []).map((o) => String(o.email || "").toLowerCase());
      if (!owners.length) return ["none"];
      return me && owners.includes(String(me).toLowerCase()) ? [...owners, "me"] : owners;
    }
    case "stage": return [row.column || row.stage];
    case "grade": return [row.grade || "none"];
    case "source": return [row.source || "none"];
    case "country": return [row.country || "none"];
    case "city": return [row.city || "none"];
    default: return [];
  }
}

function overdue(row, today) {
  const d = row.due_on ? String(row.due_on).slice(0, 10) : "";
  return !!d && !!today && d < today;
}

/**
 * The rows that pass every filter except `skip` (for the live count beside each
 * value in that filter's picker). Parked and Lost cards are hidden unless their
 * switch is on (S3.11, S3.12).
 */
export function filterRows(rows, filters, { me = "", today = "", skip = null, keepParked = null } = {}) {
  const needle = String(filters?.q || "").trim().toLowerCase();
  return (Array.isArray(rows) ? rows : []).filter((r) => {
    if (!r) return false;
    // #4847 final gate 3 P3-F4-8: a parked card waiting on a person's decision (keepParked: "mark Lost?") stays in view.
    if (skip !== "parked" && !filters?.parked && r.parked_until && !(keepParked && keepParked(r))) return false;
    if (skip !== "lost" && !filters?.lost && (r.stage === "lost" || r.stage === "passed")) return false;
    if (skip !== "overdue" && filters?.overdue && !overdue(r, today)) return false;
    if (needle && !`${r.name || ""} ${r.city || ""}`.toLowerCase().includes(needle)) return false;
    for (const k of MULTI) {
      if (k === skip) continue;
      const want = filters?.[k] || [];
      if (!want.length) continue;
      const have = rowValues(r, k, me);
      if (!want.some((w) => have.includes(w))) return false;
    }
    return true;
  });
}

/** Live counts for each value of `field` with every other filter applied. */
export function valueCounts(rows, filters, field, opts = {}) {
  const base = filterRows(rows, filters, { ...opts, skip: field });
  const counts = new Map();
  for (const r of base) for (const v of new Set(rowValues(r, field, opts.me))) counts.set(v, (counts.get(v) || 0) + 1);
  return counts;
}

/** "9 of 14 cards" (S18.11). */
export function resultWords(shown, total, noun = "cards") {
  return `${shown} of ${total} ${noun}`;
}

/** #4847 final gate 3 P3-F4-8: a parked host card whose next action is "mark Lost?" stays on the board until a person decides. */
export function keepDecisionCards(marks) {
  return (r) => marks?.[r?.id]?.action === "suggest_lost";
}
