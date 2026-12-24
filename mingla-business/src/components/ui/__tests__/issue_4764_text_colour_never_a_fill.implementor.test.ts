/**
 * #4764 — accentText is the light orange for TEXT. As a box's background it left
 * the light text on it unreadable (order refund card, RSVP "Connect your bank").
 * A box uses accentTint.
 */
import * as fs from "fs";
import * as path from "path";

const APP_ROOT = path.resolve(__dirname, "../../../..");
const files = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.name === "__tests__" || e.name === "node_modules") return [];
    const full = path.join(dir, e.name);
    return e.isDirectory() ? files(full) : e.name.endsWith(".tsx") ? [full] : [];
  });

test("no box is filled with the accent text colour", () => {
  const bad = ["src", "app"].flatMap((d) => files(path.join(APP_ROOT, d)))
    .filter((f) => /backgroundColor:\s*color\.accentText\b/.test(fs.readFileSync(f, "utf8")))
    .map((f) => path.relative(APP_ROOT, f));
  expect(bad).toEqual([]);
});
