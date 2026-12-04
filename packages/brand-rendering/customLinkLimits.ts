// #4737 — the numbers behind a brand's own links, alone in a tiny module so
// an eager screen (Edit brand's section) can read them without pulling the
// whole rules module (customLinks.ts) into the business-web boot chunk.
// customLinks.ts re-exports these; this is their one home. Only the two editor
// caps live here (every export is boot bytes once the module is shared).

/** Editor cap on the number of links (Seth, 3 Dec 2026). */
export const CUSTOM_LINK_MAX = 8;
/** Editor cap on a label's length. */
export const CUSTOM_LINK_LABEL_MAX = 40;
