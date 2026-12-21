// Issue #4959 (D5, retest item 3) — the client key of one reviewed text send, kept in this tab's sessionStorage so a
// reload and resubmit of the same message sends the same key (the server then returns the first campaign instead of
// making a second). The slot is per draft and per message: the draft id (or "unsaved") plus a fingerprint of what
// is being sent, so a different message never reuses an old key. Cleared after a successful create.
//
// Pure module: storage is passed in (tests use a plain object).

export const TEXT_SEND_KEY_PREFIX = "mingla_admin_text_send_key:";
const KEY_SHAPE = /^[A-Za-z0-9-]{8,100}$/;

/** A short stable fingerprint (FNV-1a) of the message being sent. */
export function messageFingerprint(value) {
  const text = typeof value === "string" ? value : JSON.stringify(value ?? null);
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

export function sendKeySlot(draftId, message) {
  return `${TEXT_SEND_KEY_PREFIX}${draftId || "unsaved"}:${messageFingerprint(message)}`;
}

/** The key for this draft and message: the stored one if there is one, else a new one, stored. */
export function sendKeyFor(storage, draftId, message, make) {
  const slot = sendKeySlot(draftId, message);
  let existing = null;
  try { existing = storage?.getItem?.(slot) ?? null; } catch { existing = null; }
  if (typeof existing === "string" && KEY_SHAPE.test(existing)) return existing;
  const fresh = make();
  try { storage?.setItem?.(slot, fresh); } catch { /* private window: the key still protects this page's clicks */ }
  return fresh;
}

/** After a successful create the slot is cleared, so the next message gets its own key. */
export function clearSendKey(storage, draftId, message) {
  try { storage?.removeItem?.(sendKeySlot(draftId, message)); } catch { /* nothing to clear */ }
}
