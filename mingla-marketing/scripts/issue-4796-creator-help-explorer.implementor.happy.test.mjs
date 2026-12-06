// Invariant (#4796): the "Become a Creator" help article sends creators to Mingla Explorer
// (never Mingla Host), links the real store listings, and lists the exact Explorer taps.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const root = new URL("../", import.meta.url);
// TypeScript's own transpiler (a devDependency) so this runs on Node 20 and 22 alike;
// Node 20 in CI cannot import a .ts file directly.
const ts = createRequire(import.meta.url)("typescript");
const importTs = (relativePath) => {
  const js = ts.transpileModule(readFileSync(new URL(relativePath, root), "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext },
  }).outputText;
  return import(`data:text/javascript;base64,${Buffer.from(js).toString("base64")}`);
};
const registry = await importTs("content/help/registry.ts");
const stores = await importTs("lib/store-links.ts");

const all = Object.values(registry).find(
  (v) => Array.isArray(v) && v.some((a) => a?.slug === "become-a-mingla-creator"),
);
assert.ok(all, "help registry exports an article list");
const article = all.find((a) => a.slug === "become-a-mingla-creator");
const links = article.steps.flatMap((s) => s.links ?? []);

// 1. No Host link, no Host step title.
assert.ok(
  !links.some((l) => l.href.includes("host.usemingla.com")),
  "no host.usemingla.com link",
);
assert.ok(
  !article.steps.some((s) => s.title.includes("Mingla Host")),
  'no step title mentions "Mingla Host"',
);

// 2. Store links equal the canonical constants, with the agreed labels.
const byHref = new Map(links.map((l) => [l.href, l.label]));
assert.equal(byHref.get(stores.APP_STORE_URL), "Mingla · App Store");
assert.equal(byHref.get(stores.PLAY_STORE_URL), "Mingla · Google Play");
for (const l of links) assert.ok(!/\n/.test(l.label), "link label is one line");

// 3. Tap sequence appears in order in one step body.
const taps = [
  "Profile",
  "Creator programs",
  "Earn with Mingla",
  "Make videos for hosts",
  "Start setup",
];
const setup = article.steps.find((s) => taps.every((t) => s.body.includes(t)));
assert.ok(setup, "a step lists the Explorer taps");
let at = -1;
for (const t of taps) {
  const next = setup.body.indexOf(t, at + 1);
  assert.ok(next > at, `tap "${t}" appears in order`);
  at = next;
}
for (const part of [
  "Profile",
  "Rates",
  "Showcase video",
  "Verify a social account",
  "Payout account",
  "Agreement",
]) {
  assert.ok(setup.body.includes(part), `six-part list includes ${part}`);
}

// 4. Surfaces are the phone apps only.
assert.deepEqual(article.surfaces, ["iOS", "Android"]);

// 5. Mirror stays byte-identical.
assert.equal(
  readFileSync(new URL("content/help/registry.ts", root), "utf8"),
  readFileSync(new URL("../packages/help-content/index.ts", root), "utf8"),
);

// No emoji, email or phone in the article.
const text = [article.title, article.blurb, ...article.steps.flatMap((s) => [s.title, s.body, ...(s.links ?? []).map((l) => l.label)])].join("\n");
assert.ok(!/\p{Extended_Pictographic}/u.test(text), "no emoji");
assert.ok(!/@\w+\.\w+|\+?\d[\d\s-]{8,}\d/.test(text), "no email or phone");

console.log("issue-4796 creator help explorer: ok");
