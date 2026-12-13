/** #4764 — the "Text from my phone" body. Its own file so the guest list can build it without loading the rest of the text-invites copy. */
export const fromMyPhoneText = (brand: string, event: string, dateLabel: string): string =>
  `${brand} invited you to ${event}, ${dateLabel}.`;
