// #4847 M29: a host card is a person. The card's title (name) is the person; the business line is the main
// brand, else the main place, else the typed business (the server sends it as `business`, and leaves it out
// when it is the title itself). A card whose person is not known yet (person_known false) is titled by its
// business and shows "no contact yet".

export const NO_CONTACT_WORDS = "no contact yet";
export const ADD_PERSON_WORDS = "Add the person";
export const UNKNOWN_WORDS = "Contact not known yet";

/** True when the card is a host card with nobody named yet. */
export function personUnknown(row) {
  return !!row && row.person_known === false;
}

/** The parts a list row shows: the title, the business line (or ""), and whether the person is not known yet. */
export function cardNameParts(row) {
  const title = String(row?.name || "").trim();
  const business = String(row?.business || "").trim();
  return { title, business: business && business.toLowerCase() !== title.toLowerCase() ? business : "", unknown: personUnknown(row) };
}

/** "Person · Business" (or the title alone) as one line of text, for labels, toasts and aria. */
export function personBusinessLine(row) {
  const { title, business } = cardNameParts(row);
  return business ? `${title} · ${business}` : title;
}

/** The words a move preview or refusal shows when the person gate stops a move. */
export function personGateWords(stageLabel = "Contacted") {
  return `Add the person you’re talking to before moving past ${stageLabel}.`;
}

/** The intro of the "Log it first" sheet: the person gate says what to do in its own words. */
export function proofIntro(name, preview, { after = "Log it on the card, then move it." } = {}) {
  if (preview?.proof_missing === "person") return personGateWords(preview?.contacted_label || "Contacted");
  return `${name} can move to ${preview?.to_label} once it has ${preview?.proof_words}. ${after}`;
}

/** A typed person or business name, tidied; "" when empty. */
export function tidyName(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

/** The save to send for "Add the person" (or a rename). Returns null when nothing usable was typed. */
export function personChange(typed) {
  const person = tidyName(typed);
  if (!person) return null;
  if (person.length > 160) return { error: "Keep the name to 160 characters or fewer." };
  return { changes: { person } };
}

/**
 * A host card is the person AND the business: the same name at another business is not the same card. Turns an
 * exact name match into a look-alike unless the business matches too (keyFn is crmModel's nameKey).
 */
export function personDuplicates(dupes, { name = "", business = "", unknown = false } = {}, keyFn = (s) => String(s || "").toLowerCase()) {
  const exact = dupes?.exact;
  if (!exact) return dupes || { exact: null, similar: [] };
  const want = keyFn(unknown ? name : business);
  const have = keyFn(exact.business_name || "");
  if (want === have) return dupes;
  return { exact: null, similar: [exact, ...(dupes.similar || [])].slice(0, 5) };
}

/** "Host cards are people now · 3 of 10" (done of total, read live). */
export function peopleBatchButton(s) {
  return `${s?.label || "Host cards are people now"} · ${Number(s?.done) || 0} of ${Number(s?.total) || 0}`;
}

/** The words under a row: what the card was, or what its contact said. */
export function peopleRowWords(r) {
  if (r.kind === "unclear") return `No person found in “${r.contact_was || ""}”. Type who you talk to, or keep it as contact not known yet.`;
  return `Was “${r.old_name}”`;
}
