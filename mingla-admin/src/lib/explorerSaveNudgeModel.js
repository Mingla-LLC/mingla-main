// #4912 bundle C — Admin › Explorer app › New explorer nudge. Pure helpers
// for the page: the rows it draws, the copy checks it makes before saving and
// the words it shows. The server (admin_explorer_save_nudge and its two write
// functions) is the judge; the checks here only save a round trip.

export const STEPS = [
  { value: 24, label: "First message", when: "about 24 hours after sign-up" },
  { value: 72, label: "Second message", when: "about 72 hours after sign-up" },
];

/** The four boxes, in page order, with the server's limits. */
export const FIELDS = [
  { key: "pushTitle", label: "Push title", max: 65, multiline: false },
  { key: "pushBody", label: "Push text", max: 180, multiline: true },
  { key: "emailSubject", label: "Email subject", max: 120, multiline: false },
  { key: "emailBody", label: "Email text", max: 2000, multiline: true },
];

export const EVERYONE_ELSE = "Everyone else";

export const PAGE_COPY = {
  title: "New explorer nudge",
  description:
    "Two messages for new explorers who have saved nothing: one about 24 hours after sign-up, one at about 72 hours. A push, or an email when push is off. They stop as soon as the person saves.",
  on: "Switched on. Every new explorer with copy for their city gets these messages.",
  noCopy: "No copy yet, so nothing is sent to anyone.",
  noDefault: "There is no copy for everyone else, so explorers outside the cities with copy get nothing.",
  countsTitle: "Last 30 days",
  copyTitle: "Copy",
  copyHint: "A city with no copy of its own uses the copy for everyone else. Clear all four boxes to remove a message.",
  testTitle: "Test accounts",
  testHint:
    "These accounts get the messages even while it is switched off. Use a new account: only one that signed up in the last four days and has saved nothing gets them, about 24 and 72 hours after it signed up. Up to 20.",
  testEmpty: "No test accounts.",
  notes: [
    "Sent between 09:00 and 19:00 where the person is. A message due later goes out the next morning.",
    "Email is used only when push is switched off in the app, the phone has no push subscription, or Mingla does not know where the person is.",
    "A save, an \"I'm going\", a ticket or a booking stops both messages.",
    "The second message goes out even if the first could not be sent, so it should not refer to the first.",
    "Staff and test accounts are left out unless they are listed as test accounts.",
  ],
};

/** Characters as the database counts them (an emoji is one or two, never four). */
export function charCount(value) {
  return [...String(value ?? "")].length;
}

const blank = () => ({ pushTitle: "", pushBody: "", emailSubject: "", emailBody: "" });

/** The four boxes for a saved copy row, or four empty boxes. */
export function draftFor(copyRow) {
  const d = blank();
  if (copyRow && typeof copyRow === "object") {
    for (const f of FIELDS) d[f.key] = typeof copyRow[f.key] === "string" ? copyRow[f.key] : "";
  }
  return d;
}

/**
 * The boxes to show when the page is read again, box by box: a box changed
 * since the copy it was based on is kept as typed; an untouched box takes the
 * newly read copy (so a teammate's fix to another box is not written over).
 * Answers { draft, base }: `base` is the copy to compare with next time.
 */
export function reconcileDraft(draft, baseCopy, newCopy) {
  const base = draftFor(baseCopy);
  const fresh = draftFor(newCopy);
  const next = {};
  let kept = true;
  for (const f of FIELDS) {
    const typed = String(draft?.[f.key] ?? "");
    const touched = typed.trim() !== base[f.key].trim();
    next[f.key] = touched ? typed : fresh[f.key];
    if (next[f.key] !== draft?.[f.key]) kept = false;
  }
  return { draft: kept ? draft : next, base: newCopy ?? null };
}

/** The boxes after typing `value` into one of them; the other three are untouched. */
export function changeField(draft, key, value) {
  return { ...draftFor(draft), [key]: String(value ?? "") };
}

export function isDirty(draft, copyRow) {
  const saved = draftFor(copyRow);
  return FIELDS.some((f) => String(draft?.[f.key] ?? "").trim() !== saved[f.key].trim());
}

/**
 * What Save would do: { ok, clear } or { ok: false, error }. Four empty boxes
 * clear the message; some empty or too long is refused, as the server refuses.
 */
export function checkDraft(draft) {
  const values = FIELDS.map((f) => String(draft?.[f.key] ?? "").trim());
  if (values.every((v) => v === "")) return { ok: true, clear: true };
  if (values.some((v) => v === "")) {
    return { ok: false, error: "Fill in all four boxes, or clear all four to remove this message." };
  }
  for (let i = 0; i < FIELDS.length; i += 1) {
    const over = charCount(values[i]) - FIELDS[i].max;
    if (over > 0) {
      return { ok: false, error: `${FIELDS[i].label} is ${over} ${over === 1 ? "character" : "characters"} over ${FIELDS[i].max}.` };
    }
  }
  return { ok: true, clear: false };
}

/** "Lagos", or "Lagos, Nigeria" when two live cities share the name. */
function cityLabels(cities) {
  const seen = new Map();
  for (const c of cities) seen.set(c.name, (seen.get(c.name) || 0) + 1);
  return (c) => (seen.get(c.name) > 1 && c.country ? `${c.name}, ${c.country}` : c.name);
}

/**
 * The copy sections in page order: everyone else first, then each live city.
 * Each has { key, cityId, name, steps: [{ step, label, when, copy }] }.
 */
export function copyGroups(data) {
  const cities = Array.isArray(data?.cities) ? data.cities.filter((c) => c && c.id && c.name) : [];
  const copy = Array.isArray(data?.copy) ? data.copy : [];
  const label = cityLabels(cities);
  const find = (cityId, step) => copy.find((k) => (k.cityId ?? null) === cityId && Number(k.step) === step) || null;
  const group = (cityId, name) => ({
    key: cityId || "everyone-else",
    cityId,
    name,
    steps: STEPS.map((s) => ({ step: s.value, label: s.label, when: s.when, copy: find(cityId, s.value) })),
  });
  return [group(null, EVERYONE_ELSE), ...cities.map((c) => group(c.id, label(c)))];
}

/** One line per step: how many went by push, by email, were skipped, failed or are still open. */
export function countRows(data) {
  const counts = Array.isArray(data?.counts) ? data.counts : [];
  return STEPS.map((s) => {
    const row = { step: s.value, label: s.label, push: 0, email: 0, skipped: 0, failed: 0, open: 0 };
    for (const c of counts) {
      if (Number(c.step) !== s.value) continue;
      const n = Number(c.n) || 0;
      if (c.state === "sent" && c.channel === "push") row.push += n;
      else if (c.state === "sent" && c.channel === "email") row.email += n;
      else if (c.state === "skipped") row.skipped += n;
      else if (c.state === "failed") row.failed += n;
      else if (c.state === "claimed" || c.state === "retry") row.open += n;
    }
    return row;
  });
}

export const COUNT_COLUMNS = [
  { key: "push", label: "Sent by push" },
  { key: "email", label: "Sent by email" },
  { key: "skipped", label: "Not sent (saved first, or no way to reach them)" },
  { key: "failed", label: "Failed" },
  { key: "open", label: "Still trying" },
];

/** The warnings above the copy: nothing can be sent, or some people get nothing. */
export function warnings(data) {
  const copy = Array.isArray(data?.copy) ? data.copy : [];
  if (copy.length === 0) return [PAGE_COPY.noCopy];
  const missing = STEPS.filter((s) => !copy.some((k) => (k.cityId ?? null) === null && Number(k.step) === s.value));
  return missing.length > 0 ? [PAGE_COPY.noDefault] : [];
}

export function testAccounts(data) {
  return Array.isArray(data?.testAccounts) ? data.testAccounts.filter((t) => t && t.userId) : [];
}

/** "21 Dec 2026, 14:05 UTC": when a message's copy was last saved. */
export function savedWords(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC" })} UTC`;
}

/**
 * What Save does: checks the boxes, saves, and answers the line to show under
 * the form, { kind: "saved" | "error", words }. A refused draft never reaches
 * `onSave`; a failed save shows the server's reason, never "Saved.".
 */
export async function submitDraft(draft, onSave, errorWords) {
  const check = checkDraft(draft);
  if (!check.ok) return { kind: "error", words: check.error };
  try {
    await onSave(draft);
    return { kind: "saved", words: check.clear ? "Removed." : "Saved." };
  } catch (error) {
    return { kind: "error", words: errorWords(error) };
  }
}

/** Adds (on) or removes a test account by its email; answers the line to show. */
export async function changeTestAccount(email, on, onSet, errorWords) {
  const address = String(email ?? "").trim();
  if (!address) return { kind: "error", words: "Type the account's email first." };
  try {
    await onSet(address, Boolean(on));
    return { kind: "saved", words: on ? "Added." : "Removed." };
  } catch (error) {
    return { kind: "error", words: errorWords(error) };
  }
}

/**
 * The page's two writes. Each reads the page again once the server has taken
 * it, and not when it refused.
 */
export function pageActions({ saveCopy, setTestAccount, retry }) {
  return {
    onSaveCopy: async (cityId, step, draft) => {
      await saveCopy(cityId, step, draft);
      retry();
    },
    onSetTestAccount: async (email, on) => {
      await setTestAccount(email, on);
      retry();
    },
  };
}

/**
 * What typing does to the line under a form: it clears "Saved." or an error,
 * and leaves "saving" alone, so a save in flight keeps Save switched off until
 * it settles (two saves at once could land in the wrong order).
 */
export function statusAfterTyping(status) {
  return status?.kind === "saving" ? status : { kind: "idle", words: "" };
}
