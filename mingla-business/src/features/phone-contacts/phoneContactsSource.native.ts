/**
 * #4764 N2 — the phone's address book. expo-contacts is loaded lazily and
 * guarded: on a binary without the native module every call fails soft
 * (isPhoneContactsAvailable() already hides the entry there).
 *
 * Contacts are read only after the host opens the picker; nothing is read or
 * uploaded in the background.
 */
import { toPhoneContact, toPhoneContactsPermission, type PhoneContact, type PhoneContactsPermission } from "./phoneContactsTypes";

type ContactsModule = typeof import("expo-contacts");

const PAGE_SIZE = 500;

function load(): ContactsModule | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require("expo-contacts") as ContactsModule;
  } catch {
    return null;
  }
}

export async function getPhoneContactsPermission(): Promise<PhoneContactsPermission> {
  const c = load();
  if (!c) return "denied";
  try {
    return toPhoneContactsPermission(await c.getPermissionsAsync());
  } catch {
    return "denied";
  }
}

export async function requestPhoneContactsPermission(): Promise<PhoneContactsPermission> {
  const c = load();
  if (!c) return "denied";
  try {
    return toPhoneContactsPermission(await c.requestPermissionsAsync());
  } catch {
    return "denied";
  }
}

export async function readPhoneContacts(): Promise<PhoneContact[]> {
  const c = load();
  if (!c) return [];
  const out: PhoneContact[] = [];
  let pageOffset = 0;
  // Paginate so a large book never lands in one bridge call.
  for (;;) {
    const res = await c.getContactsAsync({
      fields: ["name", "firstName", "lastName", "phoneNumbers", "emails"] as never,
      pageSize: PAGE_SIZE,
      pageOffset,
    });
    res.data.forEach((raw, i) => out.push(toPhoneContact(raw as never, pageOffset + i)));
    if (!res.hasNextPage || res.data.length === 0) break;
    pageOffset += res.data.length;
  }
  return out;
}

/** iOS 18 limited access: the system "choose more contacts" sheet. */
export async function chooseMorePhoneContacts(): Promise<boolean> {
  const c = load();
  if (!c || typeof c.presentAccessPickerAsync !== "function") return false;
  try {
    await c.presentAccessPickerAsync();
    return true;
  } catch {
    return false;
  }
}
