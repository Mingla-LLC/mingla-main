// Nigerian texts go at once, at any hour (#4931, Seth, 24 Dec 2026). This file held them from 20:00 to
// 08:00 WAT (#2218), because operators may drop `generic` texts then (https://developers.termii.com/campaign).
// Termii still answers "accepted" for a text the network drops, so what is left here tells the reconciler
// which accepted texts can ever be confirmed.

// ===========================================================================
// #2218 — TERMII ACCEPT-ID RECONCILABILITY.
// ===========================================================================
// Termii identifies a message by a long NUMERIC id — every documented example
// on the send endpoint, the History endpoint (`/api/sms/inbox?message_id=`) and
// the delivery-report webhook uses that one form, and every Nigerian send this
// account has ever made returned it (`3017858407816658717238173`, 2026-08-04;
// `30178310418…`, 2026-07-03/04).
//
// The failing send returned `sig_7678b296aa6240b4864a6dcb294124b4`, and a
// controlled re-send returned `sig_d39356e5a21e477d82194175970f0552`. That
// shape appears NOWHERE in Termii's published API. Whatever it denotes upstream,
// the operational fact is decisive and does not depend on knowing: BOTH of our
// reconciliation routes key on the numeric message id, so an id of this shape
// can never be matched by a delivery report and can never be looked up in
// History. It is an acceptance we are structurally unable to confirm.
//
// So we do not silently treat it as one. `isReconcilableTermiiMessageId` is the
// predicate the reconciler uses to decide whether a positive confirmation is
// even OBTAINABLE; when it is not, the row is surfaced to a human instead of
// resting on `sent` forever.
// ===========================================================================
export function isReconcilableTermiiMessageId(
  providerMessageId: string | null | undefined,
): boolean {
  const trimmed = providerMessageId?.trim() ?? "";
  if (trimmed.length === 0) return false;
  return /^[0-9]+$/.test(trimmed);
}
