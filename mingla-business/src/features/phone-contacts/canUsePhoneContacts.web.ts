/**
 * #4764 — web build of canUsePhoneContacts: web never offers phone contacts
 * (phoneContactsEntryAllowed is false for "web"), so the web bundle carries
 * neither the server switch nor the phone-contacts flow. Same exports as
 * canUsePhoneContacts.ts; native resolves that file.
 */
export const canUsePhoneContacts = (): boolean => false;

export function useCanUsePhoneContacts(): boolean {
  return false;
}
