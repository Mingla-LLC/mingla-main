// Issue #4959 §7 — reading a pasted list or a CSV file into rows for an exact list. Pure module: no React, no
// Supabase; a node test runs it.
//
// The browser only shapes rows ({ email, phone, first_name, last_name, business }) and shows early warnings. The server
// (admin_audience_list_build) checks every row again and does all matching against People; a row that matches
// nobody is kept on the list and never sent to.

export const PASTE_MAX_LINES = 5000;
export const CSV_MAX_BYTES = 2 * 1024 * 1024;
export const CSV_MAX_ROWS = 10000;

/** The plain-English words for each problem (spec §7, §8.5). */
export const LIST_PARSE_ERRORS = Object.freeze({
  not_csv: (name) => `${name || "This file"} isn't a CSV. Save it as .csv and try again.`,
  not_utf8: () => "This file isn't UTF-8. Save it as CSV UTF-8 and try again.",
  too_big: () => "This file is too big. Keep it to 2 MB and 10,000 rows.",
  too_many_rows: () => "This file has more than 10,000 rows. Split it and try again.",
  too_many_lines: () => "That's more than 5,000 lines. Paste fewer and try again.",
  no_rows: () => "This file has no rows.",
  no_email_column: () => "No email column found. Email is required. Pick the column that holds emails, or add one to the file.",
});

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_RE = /^\+[1-9][0-9]{6,14}$/;

/** A plain address, lower-cased and trimmed, or null. (Same rule as the server.) */
export function normalizeEmail(value) {
  const email = String(value ?? "").trim().toLowerCase();
  return email && email.length <= 320 && EMAIL_RE.test(email) ? email : null;
}

/** +E.164 after removing spaces, dashes and brackets; no country guessing (no "+" = not valid). */
export function normalizePhone(value) {
  const phone = String(value ?? "").replace(/[\s\-()[\]]/g, "");
  return PHONE_RE.test(phone) ? phone : null;
}

/** One pasted line as a row: an address when it has an "@", a phone when it looks like one, else an address. */
export function pasteLineToRow(line) {
  const value = String(line ?? "").trim();
  if (!value) return null;
  if (value.includes("@")) return { email: value };
  if (/^[+\d\s\-()[\]]+$/.test(value) && /\d/.test(value)) return { phone: value };
  return { email: value };
}

/**
 * What the browser can tell before the server matches: each row valid, invalid or a duplicate (same email, or the
 * same phone when there is no email; the first row is kept).
 */
export function checkRows(rows) {
  const seen = new Set();
  let valid = 0;
  let invalid = 0;
  let duplicate = 0;
  const statuses = rows.map((row) => {
    const hasEmail = String(row?.email ?? "").trim() !== "";
    const email = hasEmail ? normalizeEmail(row.email) : null;
    const phone = !hasEmail && String(row?.phone ?? "").trim() !== "" ? normalizePhone(row.phone) : null;
    const key = email ? `e:${email}` : phone ? `p:${phone}` : null;
    if (!key) {
      invalid += 1;
      return "invalid";
    }
    if (seen.has(key)) {
      duplicate += 1;
      return "duplicate";
    }
    seen.add(key);
    valid += 1;
    return "valid";
  });
  return { statuses, valid, invalid, duplicate, total: rows.length };
}

/** A pasted block of text as rows. Over 5,000 non-empty lines: an error, nothing sent. */
export function parsePaste(text) {
  const lines = String(text ?? "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (lines.length > PASTE_MAX_LINES) return { error: "too_many_lines", rows: [] };
  const rows = lines.map(pasteLineToRow).filter(Boolean);
  return { error: null, rows };
}

/**
 * A chosen file, before reading its rows: the name ends .csv, it is at most 2 MB, the first 4 KB has no NUL byte
 * (a spreadsheet saved under a .csv name), and it is UTF-8 (a leading BOM is removed).
 * @param {{ name: string, size: number, bytes: Uint8Array }} file
 */
export function readCsvFile(file) {
  const name = String(file?.name ?? "");
  if (!/\.csv$/i.test(name)) return { error: "not_csv", name };
  const bytes = file?.bytes instanceof Uint8Array ? file.bytes : new Uint8Array();
  if (Number(file?.size ?? bytes.length) > CSV_MAX_BYTES || bytes.length > CSV_MAX_BYTES) return { error: "too_big", name };
  if (bytes.subarray(0, 4096).includes(0)) return { error: "not_csv", name };
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return { error: "not_utf8", name };
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  return { error: null, name, text };
}

/**
 * RFC 4180: comma-separated (a semicolon file is read as such when its header row has no comma), quoted fields,
 * "" inside quotes, CRLF or LF. The first row is the header. Blank lines are dropped.
 */
export function parseCsv(text) {
  const source = String(text ?? "");
  const firstLine = source.split(/\r?\n/, 1)[0] ?? "";
  const delimiter = !firstLine.includes(",") && firstLine.includes(";") ? ";" : ",";
  const records = [];
  let field = "";
  let record = [];
  let quoted = false;
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    if (quoted) {
      if (ch === '"') {
        if (source[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"' && field === "") {
      quoted = true;
    } else if (ch === delimiter) {
      record.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && source[i + 1] === "\n") i += 1;
      record.push(field);
      records.push(record);
      record = [];
      field = "";
    } else {
      field += ch;
    }
  }
  if (field !== "" || record.length) {
    record.push(field);
    records.push(record);
  }
  const nonEmpty = records.filter((r) => r.some((cell) => String(cell).trim() !== ""));
  const [header = [], ...rows] = nonEmpty;
  return { delimiter, header: header.map((h) => String(h).trim()), rows };
}

export const COLUMN_USES = Object.freeze([
  Object.freeze({ value: "email", label: "Email" }),
  Object.freeze({ value: "first_name", label: "First name" }),
  Object.freeze({ value: "last_name", label: "Last name" }),
  Object.freeze({ value: "business", label: "Business name" }),
  Object.freeze({ value: "phone", label: "Phone" }),
  Object.freeze({ value: "skip", label: "Don't use" }),
]);

const HEADER_USES = Object.freeze({
  email: "email", "e-mail": "email", "email address": "email",
  "first name": "first_name", first_name: "first_name", firstname: "first_name", name: "first_name",
  "last name": "last_name", last_name: "last_name", lastname: "last_name", surname: "last_name",
  business: "business", "business name": "business", business_name: "business", company: "business",
  "company name": "business", brand: "business", venue: "business",
  phone: "phone", mobile: "phone", "phone number": "phone", whatsapp: "phone",
});

/** The starting map for each column (by header, case-insensitive); each use is given to one column at most. */
export function autoMapColumns(header) {
  const taken = new Set();
  return (header ?? []).map((name) => {
    const key = String(name ?? "").trim().toLowerCase();
    const use = Object.hasOwn(HEADER_USES, key) ? HEADER_USES[key] : "skip";
    if (use === "skip" || taken.has(use)) return "skip";
    taken.add(use);
    return use;
  });
}

/** The rows a parsed CSV gives under a column map. Needs an Email column; at most 10,000 data rows. */
export function csvRows(parsed, mapping) {
  const uses = Array.isArray(mapping) ? mapping : [];
  const emailAt = uses.indexOf("email");
  if (emailAt < 0) return { error: "no_email_column", rows: [] };
  const data = Array.isArray(parsed?.rows) ? parsed.rows : [];
  if (data.length === 0) return { error: "no_rows", rows: [] };
  if (data.length > CSV_MAX_ROWS) return { error: "too_many_rows", rows: [] };
  const phoneAt = uses.indexOf("phone");
  const nameAt = uses.indexOf("first_name");
  const lastAt = uses.indexOf("last_name");
  const businessAt = uses.indexOf("business");
  const cell = (row, at) => (at >= 0 ? String(row[at] ?? "").trim() : "");
  return {
    error: null,
    rows: data.map((row) => {
      const out = { email: cell(row, emailAt) };
      const phone = cell(row, phoneAt);
      const firstName = cell(row, nameAt);
      const lastName = cell(row, lastAt);
      const business = cell(row, businessAt);
      if (phone) out.phone = phone;
      if (firstName) out.first_name = firstName.slice(0, 80);
      if (lastName) out.last_name = lastName.slice(0, 80);
      if (business) out.business = business.slice(0, 160);
      return out;
    }),
  };
}

// ── #4959: the upload review (who gets the email, who is new, who is left out and why) ──────────────────────

/** Who the people on a list are, and the pipeline their cards go to by default. */
export const LIST_WHO = Object.freeze([
  Object.freeze({ value: "host", label: "Host", pipeline: "hosts" }),
  Object.freeze({ value: "creator", label: "Creator", pipeline: "creators" }),
  Object.freeze({ value: "local", label: "Local", pipeline: "hosts" }),
  Object.freeze({ value: "explorer", label: "Explorer", pipeline: "hosts" }),
]);
export const LIST_PIPELINES = Object.freeze([
  Object.freeze({ value: "hosts", label: "Hosts" }),
  Object.freeze({ value: "creators", label: "Creators" }),
]);
export const NEW_CARD_CAP = 2000;

const num = (value) => Number(value) || 0;

/**
 * "Already in People" says how many of THOSE people have a card that gets a note (already_card_noted), never more:
 * "Already in People (1 card gets a note)". New cards and every note are on the cards line below.
 */
function alreadyWords(review) {
  const noted = num(review?.already_card_noted);
  if (!num(review?.already_in_people) || !noted) return "Already in People";
  return `Already in People (${noted.toLocaleString()} ${noted === 1 ? "card gets" : "cards get"} a note)`;
}

/**
 * The review's lines from the dry run (admin_audience_list_build review). Every line is shown, zeros included,
 * so a reason that went missing reads 0, never disappears.
 */
export function reviewLines(review) {
  const left = review?.left_out || {};
  return {
    receive: num(review?.gets_email),
    total: num(review?.rows_total),
    gets: [
      { key: "already", label: alreadyWords(review), count: num(review?.already_in_people), tone: "ok" },
      { key: "new", label: "New, added to People", count: num(review?.new_people), tone: "new" },
    ],
    out: [
      { key: "unsubscribed", label: "Unsubscribed or suppressed", count: num(left.unsubscribed), tone: "bad" },
      { key: "contact_rule", label: "Do not contact or Warm intro only", count: num(left.contact_rule), tone: "rule" },
      { key: "bounced", label: "Bounced for good or marked spam before", count: num(left.bounced), tone: "warn" },
      { key: "invalid", label: "Invalid address", count: num(left.invalid), tone: "invalid" },
      { key: "duplicate", label: "Duplicate rows in the file", count: num(left.duplicate), tone: "dup" },
      { key: "phone_only", label: "Phone only, no email", count: num(left.phone_only), tone: "phone" },
      { key: "staff_test", label: "Staff and test", count: num(left.staff_test), tone: "staff" },
    ],
  };
}

/** The cards line under the review, in plain words. */
export function reviewCardWords(review, pipelineLabel) {
  const cards = review?.cards || {};
  const made = num(cards.made);
  const noted = num(cards.noted);
  const over = num(cards.over_cap);
  const parts = [`${made.toLocaleString()} new ${made === 1 ? "card" : "cards"} in ${pipelineLabel}`];
  if (noted) parts.push(`${noted.toLocaleString()} existing ${noted === 1 ? "card gets" : "cards get"} a note`);
  const words = parts.join(" · ");
  return over
    ? `${words}. ${over.toLocaleString()} more ${over === 1 ? "person is" : "people are"} added without a card: one upload makes at most ${NEW_CARD_CAP.toLocaleString()} new cards.`
    : `${words}.`;
}

/** The confirm button: "Add 1,173 hosts to Hosts and continue to send" (or "Save and continue to send"). */
export function reviewButtonWords(review, who, pipelineLabel) {
  const added = num(review?.people_added);
  if (!added) return "Save the list and continue to send";
  const word = (LIST_WHO.find((w) => w.value === who)?.label || "person").toLowerCase();
  return `Add ${added.toLocaleString()} ${added === 1 ? word : `${word}s`} to ${pipelineLabel} and continue to send`;
}

/** The progress line while people are added in batches. */
export function addingWords(done, total) {
  return `Adding people and cards: ${num(done).toLocaleString()} of ${num(total).toLocaleString()}`;
}

/** The words for a parse problem. */
export function listParseMessage(error, name) {
  const words = LIST_PARSE_ERRORS[error];
  return words ? words(name) : "";
}
