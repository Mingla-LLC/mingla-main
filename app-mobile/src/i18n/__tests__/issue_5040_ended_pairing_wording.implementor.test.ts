// @ts-nocheck — Deno-runtime suite; app-mobile's tsc sweep has no Deno globals.
//
// #5040: removing or blocking a friend also ends the pairing and deletes the
// dates saved for each other, so both messages say so in every language.
// FAILS-ON-REVERT: drop either key from a locale, or leave one in English.

const root = new URL("../locales/", import.meta.url);
const ENGLISH_OK = new Set(["en", "bin"]);
const read = async (locale: string, file: string) =>
  JSON.parse(await Deno.readTextFile(new URL(`${locale}/${file}.json`, root)));

Deno.test("#5040: every language says the pairing and saved dates go too", async () => {
  const enRemove = (await read("en", "connections")).remove_friend_body_paired;
  const enBlock = (await read("en", "social")).blockBulletPairing;
  let count = 0;
  for await (const entry of Deno.readDir(root)) {
    if (!entry.isDirectory) continue;
    count++;
    const remove = (await read(entry.name, "connections")).remove_friend_body_paired;
    const block = (await read(entry.name, "social")).blockBulletPairing;
    if (!remove?.includes("{{name}}")) throw new Error(`${entry.name}: remove message missing or lost the name`);
    if (!block) throw new Error(`${entry.name}: block line missing`);
    if (!ENGLISH_OK.has(entry.name) && (remove === enRemove || block === enBlock)) throw new Error(`${entry.name}: still English`);
  }
  if (count !== 29) throw new Error(`29 languages, got ${count}`);
});
