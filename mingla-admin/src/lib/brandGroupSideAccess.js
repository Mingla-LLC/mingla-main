// #4847 B1: a host's library and a library file are Hosts and Creators too.
const HOSTS_KINDS = new Set(["card", "host", "creator", "content", "event", "expected", "calendar", "library", "file"]);

/** Whether this teammate may open a side panel of this kind. */
export function sideAllowed(side, { canHosts, canBrands }) {
  if (!side) return false;
  if (side.kind === "brand") return !!canBrands;
  return HOSTS_KINDS.has(side.kind) && !!canHosts;
}
