// MINGLA-INVARIANT: I-BRAND-GROUP-MEDIA-ALL-LOCALES | issue #3988 | Every Host gallery and viewer string ships in all 29 locales with matching interpolation and CLDR plural contracts; English fallback is not an acceptable launch state.
import fs from "node:fs";
import path from "node:path";

const LANGUAGES = "ar bin bn de el en es fr ha he hi id ig it ja ko ms nl pl pt ro ru sv th tr uk vi yo zh".split(" ");
const STRUCTURAL_SHARED = new Set([
  "media.subtitle", "media.subtitle_panel", "media.file_row_meta",
  "media.month_year", "format.kb", "format.mb",
  "plan.by_mingla", "plan.more",
  // #4420: the brand name and the side tags read the same in every language.
  "messages.people_mingla",
  // #4571: the Work card's people line joins two translated phrases.
  "team.card_people_list",
]);
const VALID_COGNATES = new Set([
  // #4734: "Mingla Support" is the product name in German, Dutch and Swedish; "Open" is Dutch too.
  "de:messages.support_title", "de:messages.support_title_count", "de:messages.support_ticket_a11y",
  "nl:messages.support_title", "nl:messages.support_title_count", "nl:messages.support_ticket_a11y", "nl:messages.support_status_open",
  "sv:messages.support_title", "sv:messages.support_title_count", "sv:messages.support_ticket_a11y",
  "id:chat.media", "id:media.title", "it:chat.media", "it:media.title",
  "it:media.count_files_one", "ms:chat.media", "ms:media.title",
  "nl:chat.media", "nl:media.title",
  "de:plan.pill", "es:plan.pill", "fr:plan.pill", "nl:plan.pill", "ro:plan.pill", "pl:plan.pill", "sv:plan.pill", "tr:plan.pill",
  // #4420: "Team" is the word in German, Italian, Dutch and Swedish too.
  "de:messages.team", "de:messages.tag_team", "de:messages.mode_broadcast",
  "it:messages.team", "it:messages.tag_team",
  "nl:messages.team", "nl:messages.tag_team", "nl:messages.mode_open",
  "sv:messages.team", "sv:messages.tag_team",
  // #4734: "Support" is the word in German, Dutch and Swedish too.
  "de:team.tab_support", "nl:team.tab_support", "sv:team.tab_support",
  "de:plan.kind_event", "fr:plan.date", "it:plan.kind_post", "pl:plan.kind_post", "ro:plan.seg_calendar",
]);

function flatten(value: Record<string, unknown>, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  for (const [key, child] of Object.entries(value)) {
    const full = prefix ? `${prefix}.${key}` : key;
    if (child && typeof child === "object" && !Array.isArray(child)) flatten(child as Record<string, unknown>, full, out);
    else if (typeof child === "string") out[full] = child;
  }
  return out;
}

function placeholders(value: string): string[] {
  return [...value.matchAll(/{{([a-z_]+)}}/gi)].map((match) => match[1]).sort();
}

function localePath(language: string): string {
  return path.resolve(__dirname, `../locales/${language}/brandGroupMedia.json`);
}

describe("#3988 Host brand-group media translations", () => {
  // #4270: the plan's English words live in their own file, loaded with the plan.
  const englishTree = JSON.parse(fs.readFileSync(localePath("en"), "utf8")) as Record<string, Record<string, unknown>>;
  const planEnglish = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../locales/en/brandPlan.json"), "utf8")) as Record<string, Record<string, unknown>>;
  englishTree.plan = { ...englishTree.plan, ...planEnglish.plan };
  // #4255 W5: so do the Mingla team screens' words.
  const teamEnglish = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../locales/en/teamChat.json"), "utf8")) as Record<string, Record<string, unknown>>;
  englishTree.team = { ...englishTree.team, ...teamEnglish.team };
  // #4420: so do Host Messages' words (one thread per brand, Guests side).
  const messagesEnglish = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../locales/en/brandMessages.json"), "utf8")) as Record<string, Record<string, unknown>>;
  englishTree.messages = { ...englishTree.messages, ...messagesEnglish.messages };
  // #4734: so do the Host chat kit's words (loaded with the kit chunk).
  const hostChatEnglish = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../locales/en/hostChat.json"), "utf8")) as Record<string, Record<string, unknown>>;
  const supportRouteEnglish = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../locales/en/supportRoute.json"), "utf8")) as Record<string, Record<string, unknown>>;
  englishTree.chat = { ...englishTree.chat, ...hostChatEnglish.chat, ...supportRouteEnglish.chat };
  const english = flatten(englishTree as Record<string, unknown>);
  const fixedEnglishKeys = Object.keys(english).filter((key) => !/^media\.count_(photos_videos|files)_/.test(key)).sort();

  test("all 29 locales are complete, translated, and placeholder-safe", () => {
    expect(LANGUAGES).toHaveLength(29);
    for (const language of LANGUAGES) {
      const copy = language === "en" ? english : flatten(JSON.parse(fs.readFileSync(localePath(language), "utf8")) as Record<string, unknown>);
      const fixedKeys = Object.keys(copy).filter((key) => !/^media\.count_(photos_videos|files)_/.test(key)).sort();
      expect(fixedKeys).toEqual(fixedEnglishKeys);
      for (const key of fixedEnglishKeys) {
        expect(copy[key].trim()).not.toBe("");
        expect(placeholders(copy[key])).toEqual(placeholders(english[key]));
        if (language !== "en" && !STRUCTURAL_SHARED.has(key) && !VALID_COGNATES.has(`${language}:${key}`)) {
          expect(copy[key]).not.toBe(english[key]);
        }
      }
    }
  });

  test("plural keys exactly match each locale's CLDR categories", () => {
    for (const language of LANGUAGES) {
      const copy = flatten(JSON.parse(fs.readFileSync(localePath(language), "utf8")) as Record<string, unknown>);
      const categories = new Intl.PluralRules(language).resolvedOptions().pluralCategories.sort();
      for (const stem of ["media.count_photos_videos", "media.count_files"]) {
        const actual = Object.keys(copy).filter((key) => key.startsWith(`${stem}_`)).map((key) => key.slice(stem.length + 1)).sort();
        expect(actual).toEqual(categories);
        for (const category of categories) {
          expect(placeholders(copy[`${stem}_${category}`])).toEqual(["count"]);
        }
      }
    }
  });

  test("RTL sentence copy is not a Latin fallback", () => {
    for (const [language, script] of [["ar", /[\u0600-\u06ff]/], ["he", /[\u0590-\u05ff]/]] as const) {
      const copy = flatten(JSON.parse(fs.readFileSync(localePath(language), "utf8")) as Record<string, unknown>);
      for (const [key, value] of Object.entries(copy)) {
        if (STRUCTURAL_SHARED.has(key)) continue;
        expect(value).toMatch(script);
      }
    }
  });
});
