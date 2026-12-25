// MINGLA-INVARIANT: I-5022-LOYALTY-LOCALE-PARITY | issue #5022 | every Explorer locale has the `loyalty` namespace with the en keys and placeholders, translated, lazily loaded.
/**
 * #5022 — the loyalty screens speak all 29 languages: same keys, same
 * placeholders, no English copies, en eager and the other 28 lazy.
 * Red on a missing key, a dropped placeholder, an English copy, a missing
 * loader line, or a key a screen uses that no file has.
 */
const root = new URL("../locales/", import.meta.url);
const placeholders = (value: string): string =>
  [...value.matchAll(/{{\s*(\w+)\s*}}/g)].map((m) => m[1]).sort().join(",");

async function locales(): Promise<string[]> {
  const out: string[] = [];
  for await (const entry of Deno.readDir(root)) if (entry.isDirectory) out.push(entry.name);
  return out.sort();
}
const read = async (language: string): Promise<Record<string, string>> =>
  JSON.parse(await Deno.readTextFile(new URL(`${language}/loyalty.json`, root)));

Deno.test("#5022 loyalty keys and placeholders match en in all 29 locales, translated", async () => {
  const languages = await locales();
  if (languages.length !== 29) throw new Error(`expected 29 locales, got ${languages.length}`);
  const english = await read("en");
  const keys = Object.keys(english).sort();
  if (keys.length < 100) throw new Error(`en/loyalty.json looks truncated (${keys.length} keys)`);
  for (const language of languages) {
    const copy = await read(language);
    if (Object.keys(copy).sort().join("|") !== keys.join("|")) throw new Error(`${language}: keys differ from en`);
    const same: string[] = [];
    for (const key of keys) {
      const value = copy[key];
      if (typeof value !== "string" || value.trim().length === 0) throw new Error(`${language}: ${key} is empty`);
      if (placeholders(value) !== placeholders(english[key])) throw new Error(`${language}: ${key} changed its placeholders`);
      if (/[\u2013\u2014]/.test(value)) throw new Error(`${language}: ${key} has a long dash`);
      if (value === english[key]) same.push(key);
    }
    if (language !== "en" && same.length > 5) throw new Error(`${language} is an English fallback: ${same.join(", ")}`);
  }
});

Deno.test("#5022 loyalty is registered: en eager, the other 28 lazy", async () => {
  const index = await Deno.readTextFile(new URL("../index.ts", import.meta.url));
  if (!index.includes("loyalty: en_loyalty,")) throw new Error("loyalty missing from en resources");
  if (!/NAMESPACES[\s\S]*?'loyalty'/.test(index)) throw new Error("loyalty missing from NAMESPACES");
  for (const language of await locales()) {
    if (language === "en") continue;
    if (!index.includes(`loyalty: (await import('./locales/${language}/loyalty.json')).default,`)) {
      throw new Error(`${language} loyalty is not in localeLoaders`);
    }
  }
});

Deno.test("#5022 every word a loyalty screen asks for exists", async () => {
  const english = await read("en");
  const folder = new URL("../../components/loyalty/", import.meta.url);
  let asked = 0;
  for await (const entry of Deno.readDir(folder)) {
    if (!entry.name.endsWith(".tsx")) continue;
    const text = await Deno.readTextFile(new URL(entry.name, folder));
    for (const match of text.matchAll(/\bt\(\s*"(\w+)"/g)) {
      asked += 1;
      if (!(match[1] in english)) throw new Error(`${entry.name} asks for ${match[1]}`);
    }
  }
  if (asked < 60) throw new Error(`only ${asked} words found; the check has gone blind`);
});
