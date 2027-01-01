// #4931: one automatic alert, as the team sees it on Admin's Push page.
export type AlertGroup =
  | "Sales and guests"
  | "Event day"
  | "Money"
  | "Messages"
  | "Growth"
  | "Explorers"
  | "Mingla team";

/** What one outcome of an alert says: its name on the page, its title, its message. A detail is written {event}. */
export type Outcome =
  | readonly [label: string, title: string, message: string]
  /** This outcome's words are written somewhere else, so nobody can change them on the page. */
  | { readonly label: string; readonly fixed: string };
export type Outcomes = { readonly [outcome: string]: Outcome };

/** Alerts that go at a set time: the time they shipped with, and the times the team can pick. */
export interface SendTime {
  zone: "event" | "Africa/Lagos";
  original: string;
  options: readonly string[];
}

export interface Alert {
  id: string;
  /** Every kind this alert covers. The first is its id. */
  kinds: readonly string[];
  name: string;
  group: AlertGroup;
  goes: string;
  opens: string;
  /** Someone could miss money or a ticket: it can be reworded and made quiet, never switched off. */
  always?: boolean;
  /** Why its words cannot be changed on the page. Left out: the words are in the table beside it. */
  fixed?: string;
  time?: SendTime;
  /** Languages its words are kept in elsewhere, beside push-translations.ts. */
  languages?: readonly string[];
  /** The feature that has to be released before this alert can go. */
  moment?: string;
}

type Extra = Pick<Alert, "always" | "fixed" | "time" | "moment" | "languages">;
type Row = readonly [kinds: string, name: string, goes: string, opens: string, extra?: Extra];

/** Several alerts of one group. `kinds` is one kind, or several separated by spaces. */
export function group(name: AlertGroup, rows: readonly Row[], all: Extra = {}): Alert[] {
  return rows.map(([kinds, title, goes, opens, extra]) => {
    const list = kinds.split(" ");
    return { id: list[0], kinds: list, name: title, group: name, goes, opens, ...all, ...extra };
  });
}

export const ALWAYS: Extra = { always: true };
/** Every language, besides English, the ad notices and the new-city alert are written in. */
export const MANY_LANGUAGES = (
  "ar bin bn de el es fr ha he hi id ig it ja ko ms nl pl pt ro ru sv th tr uk vi yo zh"
).split(" ");
/** Why some words stay where they are. Shown on the page as it is written here. */
export const FIXED = {
  person: "These are words a person wrote, so they can’t be changed here.",
  host: "The host writes these words, so they can’t be changed here.",
  refund: "This refund message isn’t one of the sentences above, so it goes out as it was written.",
  nudge: "These words are written for each city on Admin’s New explorer nudge page. Change them there.",
  loyalty: "The loyalty card writes these words, with each card’s own numbers in them, so they can’t be changed here.",
  older: "An app version we can’t match wrote this itself, so it goes out as the app sent it.",
  unsent: "Nothing sends this alert today.",
} as const;
