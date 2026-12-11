// Issue #4847 S36 — a token's value for places CSS cannot reach (Leaflet and
// SVG attributes do not read var()). Pages still name only tokens; the value
// comes from globals.css at run time, so light and dark both follow.
export function tokenColor(name) {
  if (typeof document === "undefined" || typeof name !== "string") return "";
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

/** "var(--x)" -> the token's value; anything else is returned as it is. */
export function resolveColor(value) {
  const m = /^var\((--[a-z0-9-]+)\)$/i.exec(String(value || ""));
  return m ? tokenColor(m[1]) : value;
}
