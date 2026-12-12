/**
 * #4764 — the existing file import (ContactImportFlow) in a sheet, plus the
 * shared invite-entry words. Small on purpose: the creator step and the
 * guest-list / Blasts entry both import it.
 */
import React, { useState } from "react";
import { Platform } from "react-native";

import { isPhoneContactsAvailable } from "../../features/phone-contacts/LazyPhoneContactsFlow";
import {
  isPhoneContactsSwitchOn, phoneContactsEntryAllowed, usePhoneContactsSwitch,
} from "../../features/phone-contacts/phoneContactsSwitch";
import type { ContactImportResult } from "../../services/contactImportService";
import type { WizardInviteChannel } from "../../features/invites/inviteSelectionModel";
import { RetryableLazyErrorBoundary } from "../ui/RetryableLazyBoundary";
import { Sheet } from "../ui/Sheet";

export const INVITE_MENU_TITLE = "Invite people";
export const inviteMenuBody = (event: string): string =>
  `They're invited to ${event} and show on its guest list.`;
export const ADD_FROM_MY_CONTACTS = "Add from my contacts";
export const IMPORT_A_FILE = "Import a file";
export const CHOOSE_FROM_YOUR_BOOK = "Choose from Your Book";

export type InviteEvent = { id: string; name: string; dateLabel: string; isDraft: boolean };
export type InviteSent = { clientRequestId: string; textCount: number; otherCount: number };

/**
 * Phone contacts only on a phone binary that has the native module AND when
 * the server switch phone_contacts_invites_v1 is on. Components use the hook
 * (it re-renders when the switch answer arrives).
 */
export const canUsePhoneContacts = (): boolean =>
  phoneContactsEntryAllowed(Platform.OS, Platform.OS !== "web" && isPhoneContactsAvailable(), isPhoneContactsSwitchOn());
export function useCanUsePhoneContacts(): boolean {
  const serverOn = usePhoneContactsSwitch();
  return phoneContactsEntryAllowed(Platform.OS, Platform.OS !== "web" && isPhoneContactsAvailable(), serverOn);
}

export const textsLeftLine = (left: number): string =>
  `${left} ${left === 1 ? "text" : "texts"} left this month`;
export const canTextMoreLine = (left: number): string => `You can text ${left} more this month.`;

/**
 * #4764 — a creator's Invite step over the text limit splits like Text
 * everyone: texts go to as many as the limit allows, everyone else is reached
 * by Email and Push (added to the plan here), and can be texted from the
 * host's phone on the guest list once it's live. Never just a warning.
 */
export const splitChannelsForTextLimit = (
  channels: readonly WizardInviteChannel[],
): WizardInviteChannel[] | null => {
  const missing = (["email", "push"] as const).filter((c) => !channels.includes(c));
  return missing.length === 0 ? null : [...channels, ...missing];
};
/** [TRANSITIONAL] Seth approves the words. */
export const creatorSplitLines = (left: number, reachable: number): { text: string; rest: string } => {
  const rest = Math.max(0, reachable - Math.max(0, left));
  return {
    text: `Mingla texts ${Math.max(0, left)} when it's published.`,
    rest: `The other ${rest} get Email and Push. You can text them from your phone on the guest list.`,
  };
};
/** #4764 — the over-limit line shows only when Text is on and more people can get a text than are left. */
export const overTextLimit = (
  channels: readonly WizardInviteChannel[],
  smsReachable: number | null | undefined,
  remaining: number | null | undefined,
): boolean =>
  channels.includes("sms") && typeof smsReachable === "number" && typeof remaining === "number" &&
  smsReachable > remaining;

const loadContactImportFlow = async () => {
  const module = await import("../../features/contact-import/ContactImportFlow");
  return { default: module.ContactImportFlow };
};

/** The existing file import, in a sheet. onDone gets the saved people's ids. */
export function ContactImportSheet(props: {
  visible: boolean;
  brandId: string;
  onClose: () => void;
  onDone?: (personIds: string[]) => void;
}): React.ReactElement {
  const [result, setResult] = useState<ContactImportResult | null>(null);
  const finish = () => {
    const ids = (result?.resultRows ?? [])
      .map((row) => row.personId)
      .filter((id): id is string => typeof id === "string" && id.length > 0);
    setResult(null);
    if (ids.length > 0) props.onDone?.([...new Set(ids)]);
    props.onClose();
  };
  return (
    <Sheet visible={props.visible} onClose={finish} snapPoint="full" testID="invite-contact-import-sheet">
      {props.visible ? (
        <RetryableLazyErrorBoundary loader={loadContactImportFlow} accessibilityLiveRegion="polite"
          loadingLabel="Opening contact import…"
          componentProps={{ brandId: props.brandId, onViewBook: finish, onCompleted: setResult, bottomInsetMode: "sheet" }} />
      ) : null}
    </Sheet>
  );
}

