/**
 * #4931 — hands the event's roster answers (who answered the live form) to a
 * screen outside the forms chunk. The RSVP guests console loads it through
 * formsOwner's `import()`, so useBrandForms and the forms service stay in the
 * one lazy forms chunk instead of the eager web `__common` chunk. Renders nothing.
 */
import { useEffect } from "react";

import { useRosterAnswers } from "../../hooks/useBrandForms";
import type { RosterAnswerIndex } from "../../utils/guestRosterAnswers";

export interface RosterAnswersProbeProps {
  eventId: string | null;
  /** null: no live form (or not loaded yet), so the console shows no answer dot. */
  onAnswers: (answers: RosterAnswerIndex | null) => void;
}

export function RosterAnswersProbe({ eventId, onAnswers }: RosterAnswersProbeProps): null {
  const answers = useRosterAnswers(eventId).data ?? null;
  useEffect(() => {
    onAnswers(answers);
  }, [answers, onAnswers]);
  return null;
}
