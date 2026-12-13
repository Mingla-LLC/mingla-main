import type { PhoneContact, PhoneContactsPermission } from "./phoneContactsTypes";

export function getPhoneContactsPermission(): Promise<PhoneContactsPermission>;
export function requestPhoneContactsPermission(): Promise<PhoneContactsPermission>;
export function readPhoneContacts(): Promise<PhoneContact[]>;
export function chooseMorePhoneContacts(): Promise<boolean>;
