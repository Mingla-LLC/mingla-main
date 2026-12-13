/** #4764 — web stub: there is no address book on web. */
import type { PhoneContact, PhoneContactsPermission } from "./phoneContactsTypes";

export async function getPhoneContactsPermission(): Promise<PhoneContactsPermission> {
  return "denied";
}
export async function requestPhoneContactsPermission(): Promise<PhoneContactsPermission> {
  return "denied";
}
export async function readPhoneContacts(): Promise<PhoneContact[]> {
  return [];
}
export async function chooseMorePhoneContacts(): Promise<boolean> {
  return false;
}
