// MINGLA-INVARIANT: I-4931-NO-BLUE-SURFACE | issue #4931 | in the Host app blue (color.info) is text and Pill dots only: no fill, border or tint reads color.info, and the old guestWash, guestTint2 and guestLine blue tokens never return
// MINGLA-INVARIANT: I-4931-PILL-SENTENCE-CASE | issue #4931 | no Host app Pill prints a word of four or more capitals, whether as bare text, a nested Text child or a string inside its braces; status pill labels are sentence case
/**
 * I-4931-NO-BLUE-SURFACE and I-4931-PILL-SENTENCE-CASE (#4931 D4).
 * Blue is text and Pill dots only: never a fill, band, border, tint or send colour, and the
 * old `guest*` blue tokens are gone. A Pill label literal is never written in capitals.
 * FAILS ON REVERT: restore a `guestWash` token, a `backgroundColor: color.info`, `<Pill>CHECKED IN</Pill>`,
 * a `<Pill><Text>UPCOMING</Text></Pill>` child, or a capitalised string inside a Pill's {…} body.
 */
import { readdirSync, readFileSync, statSync } from "fs";
import { join } from "path";

const ROOT = join(__dirname, "..", "..", "..");
const walk = (dir: string, out: string[] = []): string[] => {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "__tests__" || name.startsWith(".")) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(full);
  }
  return out;
};
const FILES = [...walk(join(ROOT, "src")), ...walk(join(ROOT, "app"))];

describe("I-4931-NO-BLUE-SURFACE", () => {
  test("no fill, border or tint reads color.info, and no guest* blue token exists", () => {
    const offenders: string[] = [];
    for (const file of FILES) {
      const source = readFileSync(file, "utf8");
      if (/(backgroundColor|borderColor|tintColor)\s*:\s*color\.info\b/.test(source)) offenders.push(`${file}: color.info fill`);
      if (/\bguest(Wash|Tint2|Line)\b/.test(source)) offenders.push(`${file}: guest* token`);
    }
    expect(offenders).toEqual([]);
  });

  test("infoTint is the neutral status fill, not blue", () => {
    const tokens = readFileSync(join(ROOT, "src", "constants", "designSystem.ts"), "utf8");
    expect(tokens).toMatch(/infoTint:\s*palette\.w\["06"\]/);
    expect(tokens).not.toMatch(/guestWash|guestTint2|guestLine/);
  });
});

// #4931 retest: the first version only caught `<Pill>CHECKED IN</Pill>`, so a
// capitalised <Text> child (Hub "UPCOMING", the event hero) and a capitalised
// string inside a {…} child slipped through. Every Pill body is now checked.
const PILL_BODY = /<Pill\b[^>]*>([\s\S]*?)<\/Pill>/g;
const CAPS_WORD = /[A-Z]{4,}/; // a word of 4+ capitals ("UPCOMING", "LIVE"); short acronyms like VIP stay allowed
/** Every capitalised literal a Pill would print: bare text, "quoted", `template` parts. */
export function capitalisedPillLiterals(source: string): string[] {
  const hits: string[] = [];
  for (const match of source.matchAll(PILL_BODY)) {
    const body = match[1];
    if (/<Text\b/.test(body)) hits.push(`nested <Text> in Pill: ${body.trim().slice(0, 60)}`);
    const bare = body.replace(/\{[\s\S]*?\}/g, " ").replace(/<[^>]*>/g, " ");
    if (CAPS_WORD.test(bare)) hits.push(`bare: ${bare.trim().slice(0, 60)}`);
    for (const lit of body.matchAll(/"([^"]*)"|`([^`]*)`|'([^']*)'/g)) {
      const text = (lit[1] ?? lit[2] ?? lit[3] ?? "").replace(/\$\{[^}]*\}/g, " ");
      if (CAPS_WORD.test(text)) hits.push(`literal: ${text}`);
    }
  }
  return hits;
}

describe("I-4931-PILL-SENTENCE-CASE", () => {
  test("ADVERSARIAL: no Pill prints a capitalised literal, directly, in a nested <Text>, or in a {…} string", () => {
    const offenders = FILES.flatMap((file) =>
      capitalisedPillLiterals(readFileSync(file, "utf8")).map((hit) => `${file.replace(ROOT, "")}: ${hit}`));
    expect(offenders).toEqual([]);
  });

  test("the scanner catches every capitalised shape (fails on revert of the #4931 retest fix)", () => {
    expect(capitalisedPillLiterals("<Pill variant=\"info\">CHECKED IN</Pill>")).not.toEqual([]);
    expect(capitalisedPillLiterals("<Pill variant=\"accent\">\n  <Text style={s.t}>UPCOMING</Text>\n</Pill>")).not.toEqual([]);
    expect(capitalisedPillLiterals("<Pill variant=\"accent\">{next ? \"UPCOMING · NEXT DATE\" : \"UPCOMING\"}</Pill>")).not.toEqual([]);
    expect(capitalisedPillLiterals("<Pill variant=\"info\">{t ? `CHECKED IN ${clock}` : \"Checked in\"}</Pill>")).not.toEqual([]);
    expect(capitalisedPillLiterals("<Pill variant=\"accent\">{next ? \"Upcoming · next date\" : \"Upcoming\"}</Pill>")).toEqual([]);
    expect(capitalisedPillLiterals("<Pill variant=\"ok\">VIP · {count}</Pill>")).toEqual([]);
  });

  test("the event status labels the hero pill prints are sentence case", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { eventDetailStatusLabel } = require("../../components/event/EventDetailHeroStatusPill") as typeof import("../../components/event/EventDetailHeroStatusPill");
    const labels = [
      eventDetailStatusLabel("live", false),
      eventDetailStatusLabel("upcoming", false),
      eventDetailStatusLabel("upcoming", false, true),
      eventDetailStatusLabel("past", false),
      eventDetailStatusLabel("past", false, false, true),
      eventDetailStatusLabel("upcoming", true),
    ];
    expect(labels).toEqual(["Live", "Upcoming", "Upcoming · next date", "Ended", "Dates cancelled", "Cancelled"]);
  });

  test("Pill itself neither uppercases nor tracks its label", () => {
    const pill = readFileSync(join(ROOT, "src", "components", "ui", "Pill.tsx"), "utf8");
    expect(pill).not.toMatch(/textTransform/);
    expect(pill).not.toMatch(/letterSpacing/);
  });
});
