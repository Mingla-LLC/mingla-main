// MINGLA-INVARIANT: I-4928-HOST-UI-NO-CONTACT | issue #4928 | No Host component under src/components/unfinished/ (and not the Unfinished route) reads an email, phone or contact field, and the host person type carries none: hosts see names and carts only, and Mingla sends (D6-B).
/**
 * #4928 S3 — strict: the host's Unfinished UI never reads contact (I-4928-HOST-NO-CONTACT, UI half).
 *
 *   N1  no source file under src/components/unfinished/ (tests excluded) or the route reads a
 *       property, index or destructured key named email / phone / phoneE164 / phone_e164 /
 *       contact* / wa / buyerEmail / buyerPhone
 *   N2  the host person type and its parser name no contact key
 *   N3  the strict check itself catches a planted read (so it can fail)
 *
 * FAILS-ON-REVERT: add `person.email` (or `{ phone }`) to any file in src/components/unfinished/
 * and N1 names the file.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, test } from "@jest/globals";

const ROOT = path.resolve(__dirname, "../../../..");
const DIR = path.join(ROOT, "src/components/unfinished");
const ROUTE = path.join(ROOT, "app/event/[id]/unfinished/index.tsx");
const SERVICE = path.join(ROOT, "src/services/unfinishedCheckoutService.ts");

const KEY = "(?:email|phone|phoneE164|phone_e164|phoneCountry|phone_country|contact\\w*|wa|buyerEmail|buyerPhone\\w*|buyer_email|buyer_phone\\w*)";
// Reads in code (string literals dropped first, so copy like "Reachable by email" passes).
const CODE_READS: RegExp[] = [
  new RegExp(`\\.${KEY}\\b`, "g"), // person.email, row.phone
  new RegExp(`\\{[^}]*\\b${KEY}\\b\\s*[,}:]`, "g"), // const { email } = ..., { phone: x }
];
// An index read keeps its string key, so it is matched before strings are dropped.
const INDEX_READ = new RegExp(`\\[\\s*["'\`]${KEY}["'\`]\\s*\\]`, "g"); // row["email"]

const withoutComments = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
const withoutStrings = (code: string): string =>
  code
    .replace(/`(?:\\.|[^`\\])*`/g, "``")
    .replace(/"(?:\\.|[^"\\])*"/g, '""')
    .replace(/'(?:\\.|[^'\\])*'/g, "''");

export const contactReads = (source: string): string[] => {
  const code = withoutComments(source);
  const bare = withoutStrings(code);
  return [...(code.match(INDEX_READ) ?? []), ...CODE_READS.flatMap((re) => bare.match(re) ?? [])];
};

const sourceFiles = (dir: string): string[] =>
  fs
    .readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) => {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) return entry.name === "__tests__" ? [] : sourceFiles(full);
      return /\.(ts|tsx)$/.test(entry.name) ? [full] : [];
    });

describe("#4928 S3 — the host's Unfinished UI reads no contact", () => {
  test("N1 no component under src/components/unfinished/ or the route reads a contact field", () => {
    const files = [...sourceFiles(DIR), ROUTE];
    expect(files.length).toBeGreaterThanOrEqual(5);
    const offenders = files
      .map((file) => ({ file: path.relative(ROOT, file), reads: contactReads(fs.readFileSync(file, "utf8")) }))
      .filter((f) => f.reads.length > 0);
    expect(offenders).toEqual([]);
  });

  test("N2 the host person type and its parser name no contact key", () => {
    const service = fs.readFileSync(SERVICE, "utf8");
    const start = service.indexOf("#4928 S3 — the host's Unfinished tile");
    expect(start).toBeGreaterThan(0);
    const hostPart = service.slice(start);
    expect(contactReads(hostPart)).toEqual([]);
    expect(hostPart).toMatch(/export interface UnfinishedPerson \{[\s\S]*?reachableBy: ReachMethod\[\];/);
  });

  test("N3 the check catches a planted read, a destructure and an index, but not copy", () => {
    expect(contactReads("const a = person.email;")).not.toEqual([]);
    expect(contactReads("const { phone } = row;")).not.toEqual([]);
    expect(contactReads('const x = row["phone_e164"];')).not.toEqual([]);
    expect(contactReads('const label = "Reachable by email, SMS"; // person.email in a comment')).toEqual([]);
  });
});
