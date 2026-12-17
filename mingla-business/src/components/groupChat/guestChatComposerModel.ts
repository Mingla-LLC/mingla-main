/**
 * #4931 D8 — the Guest chat composer's mention rules (pure, tested).
 *
 * `@` followed by letters at the end of the draft opens the member list; a
 * pick writes "@Name " in its place. Only members still named in the text
 * when it is sent go to the server, which keeps current members only.
 */
export interface GuestMention {
  userId: string;
  name: string;
}

/** The text after a trailing "@", or null when the caret is not in a mention. */
export function activeMentionQuery(draft: string): string | null {
  const match = /(?:^|\s)@([^\s@]{0,30})$/.exec(draft);
  return match ? match[1] ?? "" : null;
}

/** Replaces the trailing "@query" with "@Name ". */
export function insertMention(draft: string, name: string): string {
  return draft.replace(/(^|\s)@[^\s@]{0,30}$/, (_whole, lead: string) => `${lead}@${name} `);
}

/** The picked mentions whose "@Name" is still in the text (at most 10). */
export function mentionsStillInText(mentions: readonly GuestMention[], text: string): GuestMention[] {
  return mentions.filter((m) => text.includes(`@${m.name}`)).slice(0, 10);
}

/**
 * #4931: photos, videos and GIFs ask the same "Broadcast to N guests?" check
 * as text, once per thread open. Open chat never asks for media.
 */
export function guestMediaSendNeedsConfirm(broadcastOnly: boolean, confirmedThisOpen: boolean): boolean {
  return broadcastOnly && !confirmedThisOpen;
}
