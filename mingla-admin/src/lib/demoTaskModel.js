// Issue #4847 M28 — a demo's "Confirm new demo" and "Reconfirm demo" are Work
// cards on the board AND on the booking's host card (Tasks and plans). The
// server sends `demo` with the card (ops_work_get, crm_record_work):
//   { booking_id, step: "confirm" | "reconfirm", call_at, time_zone, time_label,
//     when_label, booking_status, who, record: { id, name } | null, can_link,
//     outcome, phone }
// The words and times come from the server in the team's time zone.

export const DEMO_OUTCOMES = Object.freeze([
  { value: "confirmed", label: "Confirmed" },
  { value: "moved", label: "Moved" },
  { value: "no_answer", label: "No answer" },
]);

export function isDemoTask(card) {
  return !!(card && card.demo && typeof card.demo === "object" && card.demo.booking_id);
}

/**
 * The small tag on a host card row: "Demo · 12:04 pm" (the call time, team time). The day is in
 * the title already, and the host card panel is narrow, so the tag stays one short chip.
 */
export function demoTag(demo) {
  if (!demo || !demo.booking_id) return null;
  const time = demo.time_label || "";
  return { label: time ? `Demo · ${time}` : "Demo", time, help: demo.when_label ? `Demo call ${demo.when_label} (team time). The same card as on the Work board.` : "A task for this host's booked demo. The same card as on the Work board." };
}

/** The line at the top of a demo task: what it is, when the call is, which host card. */
export function demoTaskLine(demo) {
  if (!demo) return "";
  const what = demo.step === "reconfirm" ? "Reconfirm the demo" : "Confirm the new demo";
  const zone = String(demo.time_zone || "").split("/").pop().replace(/_/g, " ");
  const when = demo.when_label ? ` · call ${demo.when_label}${zone ? ` (${zone} time)` : ""}` : "";
  return `${what}${when}`;
}

/** The History line the host card gets (the server writes the same words). */
export function outcomeHistoryWords(step, outcome) {
  const confirm = step !== "reconfirm";
  if (outcome === "confirmed") return confirm ? "Confirmed the new demo: they're still coming." : "Reconfirmed the demo: they're still coming.";
  if (outcome === "moved") return confirm ? "Confirmed the new demo: they asked to move it." : "Reconfirmed the demo: they asked to move it.";
  if (outcome === "no_answer") return confirm ? "Tried to confirm the new demo: no answer." : "Tried to reconfirm the demo: no answer.";
  return "";
}

/** Closing a demo task needs one choice; "" when it may close. */
export function demoCloseProblem(demo, outcome) {
  if (!demo) return "";
  return DEMO_OUTCOMES.some((o) => o.value === outcome) ? "" : "Pick how it went: Confirmed, Moved or No answer.";
}

/** The host card's WhatsApp action (wa.me with the number's digits), or "" with no number. */
export function whatsappHref(phone) {
  const digits = String(phone || "").replace(/[^\d]/g, "");
  return digits.length >= 7 ? `https://wa.me/${digits}` : "";
}
