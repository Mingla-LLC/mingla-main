/**
 * #4931: the "a of n answered" key, `brandFormKeys.rosterAnswers`. In its own
 * file because both guest lists read the answers again after a decision:
 * importing the whole key factory there would hoist it into the web boot chunk.
 */
export const rosterAnswersKey = (eventId: string) => ["brand-forms", "roster-answers", eventId] as const;
