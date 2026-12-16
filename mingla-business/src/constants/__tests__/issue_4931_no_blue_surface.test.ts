/**
 * I-4931-NO-BLUE-SURFACE and I-4931-PILL-SENTENCE-CASE (#4931 D4).
 * Blue is text and Pill dots only: never a fill, band, border, tint or send colour, and the
 * old `guest*` blue tokens are gone. A Pill label literal is never written in capitals.
 * FAILS ON REVERT: restore a `guestWash` token, a `backgroundColor: color.info`, or `<Pill>CHECKED IN</Pill>`.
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

describe("I-4931-PILL-SENTENCE-CASE", () => {
  test("ADVERSARIAL: no Pill label literal is all capitals", () => {
    const re = /<Pill[^>]*>\s*[A-Z][A-Z0-9 ·'-]{3,}\s*<\/Pill>/;
    expect(FILES.filter((file) => re.test(readFileSync(file, "utf8")))).toEqual([]);
  });

  test("Pill itself neither uppercases nor tracks its label", () => {
    const pill = readFileSync(join(ROOT, "src", "components", "ui", "Pill.tsx"), "utf8");
    expect(pill).not.toMatch(/textTransform/);
    expect(pill).not.toMatch(/letterSpacing/);
  });
});
