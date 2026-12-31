/**
 * #4764 — every word of the phone-contacts flow and the text-everyone kit.
 *
 * [TRANSITIONAL] Exit condition: Seth approves the words on #4764. These are placeholders from the
 * #4764 design handoff, except the lines marked approved.
 */

/** [TRANSITIONAL] Exit condition: Seth approves the words on #4764. Mirrors NSContactsUsageDescription in app.json. */
export const CONTACTS_USAGE_DESCRIPTION =
  "Mingla Host uses your contacts only when you choose people to invite.";

/** [TRANSITIONAL] Exit condition: Seth approves the words on #4764. */
export const PRE_PERMISSION_TITLE = "Pick who to invite from your contacts.";
/** Approved 2026-12-31 (#4764). The list is read on the phone to show it; only picked people are uploaded. */
export const PRE_PERMISSION_BODY =
  "Your contacts stay on your phone. Only the people you pick are added to Mingla.";
export const ALLOW_CONTACTS = "Allow contacts";
export const NOT_NOW = "Not now";

export const DENIED_TITLE = "Contacts are off for Mingla Host.";
export const DENIED_BODY = "Turn on Contacts in Settings, or import a file instead.";
export const OPEN_SETTINGS = "Open Settings";
export const IMPORT_A_FILE = "Import a file";

export const PICKER_TITLE = "Choose people";
export const PICKER_SEARCH_PLACEHOLDER = "Search by name, email, or phone";
export const CLEAR_ALL = "Clear all";
export const PICK_AT_LEAST_ONE = "Pick at least one person.";
export const NO_CONTACTS = "No contacts on this phone.";
export const ADD_PERSON = "Add person";
export const OFFLINE_LINE = "You're offline. Reconnect to continue.";
export const ADD_TO_CONTACTS_ONLY = "Add to my contacts only";
export const CHOOSE_MORE_CONTACTS = "Choose more contacts";
export const LIMITED_BANNER = "Mingla Host can see only the contacts you shared.";
export const CANCEL = "Cancel";
export const TRY_AGAIN = "Try again";
export const IMPORT_FAILED = "Some contacts weren't added.";

export const selectAllLabel = (visibleCount: number, searching: boolean): string =>
  searching ? `Select all ${visibleCount}` : "Select all";

export const skippedNote = (n: number): string =>
  `${n} have no phone number or email. They are skipped.`;

export const textInvitesLabel = (n: number): string =>
  n === 0 ? "Text invites" : `Text ${n} ${n === 1 ? "invite" : "invites"}`;

export const addContactsLabel = (n: number): string =>
  n === 0 ? "Add contacts" : `Add ${n} ${n === 1 ? "contact" : "contacts"}`;

export const importProgressLabel = (done: number, total: number): string =>
  `Adding ${done.toLocaleString("en-US")} of ${total.toLocaleString("en-US")}…`;

/**
 * Approved 2026-12-31 (#4764). The same words as PHONE_CONTACTS_ATTESTATION_TEMPLATE
 * on the server; shown only when the server's preview did not return its own text.
 */
export const CONSENT_V2_FALLBACK =
  "I know these people, and they're OK with {brand} contacting them by email and text, including invites and Blasts. I'm responsible for adding them. Mingla records this with my name, today's date and this wording.";

export const consentFallback = (brand: string): string =>
  CONSENT_V2_FALLBACK.replaceAll("{brand}", brand);

export const CONSENT_CONFIRM = "Add people";
