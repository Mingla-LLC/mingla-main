/** #4764 — pure picker rules (search, Select all, skipped, primary label). */
import { addContactsLabel, selectAllLabel, textInvitesLabel } from "./phoneContactsCopy";
import type { PhoneContact } from "./phoneContactsTypes";

export type PickerMode = "book" | "creator" | "event";

export const isReachable = (c: PhoneContact): boolean => c.phones.length > 0 || c.emails.length > 0;

const digits = (s: string): string => s.replace(/\D+/g, "");

export function filterContacts(contacts: readonly PhoneContact[], query: string): PhoneContact[] {
  const q = query.trim().toLowerCase();
  if (q.length === 0) return contacts.slice();
  const qDigits = digits(q);
  return contacts.filter(
    (c) =>
      c.name.toLowerCase().includes(q) ||
      c.emails.some((e) => e.toLowerCase().includes(q)) ||
      (qDigits.length >= 3 && c.phones.some((p) => digits(p).includes(qDigits))),
  );
}

export const skippedCount = (contacts: readonly PhoneContact[]): number =>
  contacts.filter((c) => !isReachable(c)).length;

/** Ticks every reachable visible row (only the search results when searching). */
export function selectAllVisible(selected: ReadonlySet<string>, visible: readonly PhoneContact[]): Set<string> {
  const next = new Set(selected);
  visible.forEach((c) => {
    if (isReachable(c)) next.add(c.id);
  });
  return next;
}

export const allVisibleSelected = (selected: ReadonlySet<string>, visible: readonly PhoneContact[]): boolean => {
  const reachable = visible.filter(isReachable);
  return reachable.length > 0 && reachable.every((c) => selected.has(c.id));
};

export function toggleContact(selected: ReadonlySet<string>, c: PhoneContact): Set<string> {
  const next = new Set(selected);
  if (!isReachable(c)) return next;
  if (next.has(c.id)) next.delete(c.id);
  else next.add(c.id);
  return next;
}

export function selectAllRowLabel(visible: readonly PhoneContact[], query: string): string {
  return selectAllLabel(visible.filter(isReachable).length, query.trim().length > 0);
}

export function primaryLabel(mode: PickerMode, hasEvent: boolean, count: number): string {
  if (mode === "book" && !hasEvent) return addContactsLabel(count);
  return textInvitesLabel(count);
}

export const primaryDisabled = (count: number, online: boolean): boolean => count === 0 || !online;

/** "Add to my contacts only" shows under the primary once someone is ticked (never in book mode: the primary already does it). */
export const showContactsOnlyLink = (mode: PickerMode, hasEvent: boolean, count: number): boolean =>
  count >= 1 && !(mode === "book" && !hasEvent);
