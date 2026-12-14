// #4847 E9 — WhatsApp "Export chat" .txt parser (S30.6, S39.8).
// Handles the two dated line shapes WhatsApp writes:
//   iOS      [14/01/2029, 09:15:00] Ada: Can we do the 14th?
//   Android  14/01/2029, 09:15 - Ada: Can we do the 14th?
// plus 12-hour times (9:15 am / 9:15:00 PM), lines that continue a message, media placeholders
// ("<attached: 00000012-PHOTO-….jpg>", "IMG-….jpg (file attached)", "<Media omitted>") and system
// lines (no "Author:"), which are skipped. Day-first dates (Nigeria) are the default; the exact
// line format for the phone's locale is UNVERIFIED until one real export is redacted into a fixture
// (Spec 5/8 E9). Times are read in the given zone (default Africa/Lagos, UTC+1, no daylight saving).

export interface ParsedLine {
  at: string;
  author: string;
  text: string | null;
  media: string | null;
}
export interface ParseResult {
  lines: ParsedLine[];
  skipped: number;
  number: string | null;
}

const HEAD =
  /^‎?\[?(\d{1,2})[\/.](\d{1,2})[\/.](\d{2,4}),?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([aApP]\.?\s?[mM]\.?)?\]?\s*(?:-\s*)?(.*)$/;
const MEDIA = [
  /<attached:\s*([^>]+)>/i,
  /^‎?(\S+\.(?:jpe?g|png|webp|gif|mp4|opus|pdf|docx?|xlsx?))\s*\(file attached\)/i,
];
const OMITTED = /^<?\s*Media omitted\s*>?$/i;

export function parseExport(
  txt: string,
  opts: { dayFirst?: boolean; utcOffsetMinutes?: number } = {},
): ParseResult {
  const dayFirst = opts.dayFirst ?? true;
  const off = opts.utcOffsetMinutes ?? 60;
  const out: ParsedLine[] = [];
  let skipped = 0;
  let cur: ParsedLine | null = null;
  for (const rawLine of txt.replace(/\r\n?/g, "\n").split("\n")) {
    const line = rawLine.replace(/ /g, " ");
    const m = HEAD.exec(line);
    if (m) {
      const rest = m[8] ?? "";
      const colon = rest.indexOf(": ");
      if (colon < 1) {
        skipped++;
        cur = null;
        continue;
      } // a system line ("Messages are end-to-end encrypted")
      let a = Number(m[1]), b = Number(m[2]);
      if (!dayFirst) [a, b] = [b, a];
      let y = Number(m[3]);
      if (y < 100) y += 2000;
      let h = Number(m[4]);
      const ap = (m[7] ?? "").toLowerCase().replace(/[.\s]/g, "");
      if (ap === "pm" && h < 12) h += 12;
      if (ap === "am" && h === 12) h = 0;
      const utc = Date.UTC(y, b - 1, a, h, Number(m[5]), Number(m[6] ?? 0)) -
        off * 60_000;
      if (!Number.isFinite(utc) || a > 31 || b > 12) {
        skipped++;
        cur = null;
        continue;
      }
      const author = rest.slice(0, colon).replace(/^‎/, "").trim();
      let text: string | null = rest.slice(colon + 2).replace(/^‎/, "");
      let media: string | null = null;
      for (const re of MEDIA) {
        const mm = re.exec(text);
        if (mm) {
          media = mm[1].trim();
          text = text.replace(re, "").trim() || null;
          break;
        }
      }
      if (text && OMITTED.test(text.trim())) {
        media = "omitted";
        text = null;
      }
      cur = {
        at: new Date(utc).toISOString(),
        author: author.slice(0, 120),
        text,
        media,
      };
      out.push(cur);
    } else if (cur && line.trim() !== "") {
      cur.text = ((cur.text ?? "") + "\n" + line).slice(0, 4096);
    }
  }
  return { lines: out, skipped, number: null };
}

/** The other person's number from the export's file name ("WhatsApp Chat with +234 800 000 0101.txt"). */
export function numberFromFileName(name: string): string | null {
  const m = /(\+?\d[\d\s().-]{7,}\d)/.exec(name);
  if (!m) return null;
  const digits = m[1].replace(/[^\d]/g, "");
  if (m[1].trim().startsWith("+")) return "+" + digits;
  if (digits.startsWith("234")) return "+" + digits;
  if (digits.startsWith("0") && digits.length === 11) {
    return "+234" + digits.slice(1);
  }
  return null;
}
