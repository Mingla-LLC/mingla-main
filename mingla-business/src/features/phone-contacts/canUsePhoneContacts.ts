/**
 * #4764 — may this device offer "Add from my contacts"? Phone contacts only on
 * a phone binary that has the native module AND when the server switch
 * phone_contacts_invites_v1 is on. Components use the hook (it re-renders when
 * the switch answer arrives).
 *
 * Kept free of any UI import on purpose: People and the empty-Book tile only
 * need this answer, and must not pull the Sheet (and its native gesture and
 * animation modules) into their import graph just to ask it.
 */
import { Platform } from "react-native";

import { isPhoneContactsAvailable } from "./LazyPhoneContactsFlow";
import {
  isPhoneContactsSwitchOn, phoneContactsEntryAllowed, usePhoneContactsSwitch,
} from "./phoneContactsSwitch";

export const canUsePhoneContacts = (): boolean =>
  phoneContactsEntryAllowed(Platform.OS, Platform.OS !== "web" && isPhoneContactsAvailable(), isPhoneContactsSwitchOn());

export function useCanUsePhoneContacts(): boolean {
  const serverOn = usePhoneContactsSwitch();
  return phoneContactsEntryAllowed(Platform.OS, Platform.OS !== "web" && isPhoneContactsAvailable(), serverOn);
}
