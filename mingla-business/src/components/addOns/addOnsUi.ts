/**
 * issue #3281 — every add-on view, in ONE on-use chunk.
 *
 * The public "Add at checkout:" list, the public page's add-on picker and the
 * checkout's Extras share their pieces (TicketExtrasPicker, the add-on list,
 * the chips). Metro hoists a module that two on-use chunks share into the
 * Host web boot payload (`__common`), so each consumer loads these views
 * through this one module (React.lazy from publicAddOnsSlot and from the
 * three checkout routes) and the shared pieces stay out of the boot payload.
 * Nothing imports this module statically.
 */

export { default as PublicAddOnsBlock } from "./PublicAddOnsBlock";
export { default as PublicAddOnsPicker } from "./PublicAddOnsPicker";
export { CartTicketExtras } from "../checkout/CartTicketExtras";
export { default as PublicAddOnsPick } from "./PublicAddOnsPick";
