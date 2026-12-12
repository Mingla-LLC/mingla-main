/**
 * #1742 / #4856 — the review step's "before you publish" turnout read.
 *
 * #4856 (design v3): the compact card replaces the stacked card. No eyebrow,
 * no host headcount prompt, no "needs a capacity" dead end: an open-ended
 * RSVP or event gets Ari's own read. "Ready" is a "Check" row, never a spinner.
 */
import React from "react";

import { TurnoutCompactCard } from "./TurnoutCompactCard";

export const TurnoutGateSection: React.FC = () => <TurnoutCompactCard />;

export default TurnoutGateSection;
