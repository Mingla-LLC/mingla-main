/**
 * #4764 — the server switch for the phone-contacts entry.
 *
 * Invariant I-4764-PHONE-CONTACTS-SWITCH | issue #4764 | every "Add from my
 * contacts" entry (People, the empty-Book tiles, a creator's Invite step and
 * the Invite people menu) shows only when the DB-backed feature flag
 * `phone_contacts_invites_v1` (public.feature_flags, seeded OFF) reads true AND
 * the binary carries expo-contacts. Loading, an error, a missing row or no
 * session all read as OFF. Enforced by
 * phoneContactsSwitch.issue_4764_contacts.implementor.test.ts.
 *
 * Not behind this switch: the Guest list only RSVP access rule, the invite link
 * page and the guest-list Resend / Remove actions (they work without contacts).
 */
import { useEffect, useSyncExternalStore } from "react";
import { Platform } from "react-native";

export const PHONE_CONTACTS_FLAG_KEY = "phone_contacts_invites_v1";

let switchOn = false;
let inFlight: Promise<void> | null = null;
const listeners = new Set<() => void>();

const emit = (): void => { listeners.forEach((listener) => listener()); };

export function setPhoneContactsSwitch(on: boolean): void {
  if (switchOn === on) return;
  switchOn = on;
  emit();
}

export function isPhoneContactsSwitchOn(): boolean {
  return switchOn;
}

/** Reads the flag once at a time; any failure keeps the current (default OFF) answer. */
export function refreshPhoneContactsSwitch(
  read: (key: string) => Promise<boolean> = async (key) =>
    (await import("../../services/featureFlagService")).getFeatureFlag(key),
): Promise<void> {
  if (inFlight !== null) return inFlight;
  inFlight = read(PHONE_CONTACTS_FLAG_KEY)
    .then((on) => setPhoneContactsSwitch(on === true))
    .catch(() => undefined)
    .finally(() => { inFlight = null; });
  return inFlight;
}

/** The pure rule: a phone binary with the module, and the server said yes. */
export function phoneContactsEntryAllowed(platformOS: string, moduleAvailable: boolean, serverOn: boolean): boolean {
  return platformOS !== "web" && moduleAvailable && serverOn;
}

/** Hook form of the server answer: re-renders when it arrives. Web never asks. */
export function usePhoneContactsSwitch(): boolean {
  const on = useSyncExternalStore(
    (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    () => switchOn,
    () => false,
  );
  useEffect(() => {
    if (Platform.OS !== "web") void refreshPhoneContactsSwitch();
  }, []);
  return on;
}
