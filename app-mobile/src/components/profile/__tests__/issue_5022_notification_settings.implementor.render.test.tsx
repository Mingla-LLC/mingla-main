/**
 * #5022: the notification settings never show a key, never guess where a switch
 * stands, and never break a word.
 * FAILS ON REVERT: read a missing name as a name, show the switches when the saved
 * ones couldn't be read, or keep the buttons beside words that don't fit there.
 */
import { readdirSync, readFileSync } from "fs";
import { join } from "path";
import React from "react";

const TestRenderer =
  // @ts-expect-error react-test-renderer ships without declarations here.
  require("react-test-renderer") as typeof import("react-test-renderer");
const { act } = TestRenderer;
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

const mockAnswer: { row: unknown; error: unknown; wait?: Promise<void> } = { row: null, error: null };
const mockUpsert = jest.fn(async (_row: unknown, _how: unknown) => ({ error: null }));
const mockMatrix = { sections: [] as unknown[], isLoading: false, isError: false, toggleChannel: jest.fn(), refetch: jest.fn() };
const mockUser = { id: "me" };
jest.mock("react-i18next", () => {
  const read = (ns: string) => require(`../../../i18n/locales/en/${ns}.json`);
  const t = (key: string, options: { defaultValue?: string } = {}) => {
    const [ns, path] = key.includes(":") ? key.split(":") : ["settings", key];
    const found = (path as string).split(".").reduce<any>((at, part) => at?.[part], read(ns as string));
    return typeof found === "string" ? found : options.defaultValue ?? path;
  };
  return { useTranslation: () => ({ t, i18n: { language: "en" } }), initReactI18next: { type: "3rdParty", init: () => undefined } };
});
jest.mock("../../../i18n", () => ({ __esModule: true, default: { language: "en" }, persistLanguage: async () => undefined }));
jest.mock("expo-haptics", () => ({ impactAsync: jest.fn(async () => undefined), notificationAsync: jest.fn(async () => undefined), ImpactFeedbackStyle: { Light: "light" }, NotificationFeedbackType: {} }));
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock("../../ui/Icon", () => ({ Icon: () => null }));
jest.mock("../../ui/BaseBottomSheet", () => {
  const Sheet = ({ visible, children }: { visible?: boolean; children: React.ReactNode }) => (visible === false ? null : children);
  return { BaseBottomSheet: Sheet, BottomSheetScrollView: Sheet };
});
jest.mock("../../../services/supabase", () => ({
  supabase: {
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => { await mockAnswer.wait; return { data: mockAnswer.row, error: mockAnswer.error }; } }) }),
      upsert: (row: unknown, how: unknown) => mockUpsert(row, how),
    }),
  },
}));
jest.mock("../../../store/appStore", () => ({ useAppStore: (pick: (state: unknown) => unknown) => pick({ user: mockUser, profile: null }) }));
jest.mock("../../../services/authService", () => ({ authService: {} }));
jest.mock("../../../services/mixpanelService", () => ({ mixpanelService: {} }));
jest.mock("../../../services/postHogService", () => ({ postHogService: { isOptedOut: () => false, hasOptedOut: () => false } }));
jest.mock("../../../services/countryCurrencyService", () => ({ getCurrencyByCountryCode: () => "USD", getMeasurementSystem: () => "metric" }));
jest.mock("../../../utils/edgeFunctionError", () => ({ extractFunctionError: async () => "" }));
jest.mock("../../../constants/countries", () => ({ getCountryByCode: () => undefined }));
jest.mock("../../onboarding/CountryPickerModal", () => ({ CountryPickerModal: () => null }));
jest.mock("../BrandsYouFollowManageSheet", () => ({ BrandsYouFollowManageSheet: () => null }));
jest.mock("../../../hooks/useFriendsReach", () => ({ useFriendsReach: () => ({ state: null, controlsLive: false }) }));
jest.mock("../../../hooks/useLoyalty", () => ({ useLoyaltyCards: () => ({ data: { cards: [{}] } }) }));
jest.mock("../../../hooks/useNotificationPrefs", () => ({ useNotificationPrefs: () => mockMatrix }));

import { Text, TouchableOpacity } from "react-native";
import * as Native from "react-native";
import { widestWordEm } from "../../../utils/loyaltyModel";
import { buildNotificationMatrix, CONSUMER_SECTION_ORDER, isConsumerCategory, prefRowWords, visiblePrefSections, type NotificationCategoryRow } from "../notificationPrefsMatrix";
import { PrefRow, prefRowRoom, prefRowStacks } from "../PrefRow";

// The web stand-in gives no subscription back outside a page.
jest.spyOn(Native.AppState, "addEventListener").mockReturnValue({ remove: () => undefined } as never);
const AccountSettings = require("../AccountSettings").default;
const i18next = jest.requireActual("i18next") as { createInstance: () => any };

const LOCALES = join(__dirname, "../../../i18n/locales");
const MIGRATIONS = join(__dirname, "../../../../../supabase/migrations");
const json = (language: string, name: string): any => JSON.parse(readFileSync(join(LOCALES, language, `${name}.json`), "utf8"));

/** Every kind a migration has ever put in a section this screen shows. */
function kinds(): NotificationCategoryRow[] {
  const found = new Map<string, NotificationCategoryRow>();
  const row = new RegExp(`'([a-z][a-z0-9_.]+)'\\s*,\\s*'(${CONSUMER_SECTION_ORDER.join("|")})'`, "g");
  for (const file of readdirSync(MIGRATIONS).sort()) {
    if (!file.endsWith(".sql")) continue;
    const sql = readFileSync(join(MIGRATIONS, file), "utf8");
    if (!sql.includes("notification_categories")) continue;
    for (const [, key, section] of sql.matchAll(row)) {
      found.set(key as string, { key, section, is_transactional: true, urgency: "normal", default_channels: ["inapp", "push", "email"], active: true } as NotificationCategoryRow);
    }
  }
  return [...found.values()];
}
const shownRows = () => visiblePrefSections(buildNotificationMatrix(kinds(), []), true).flatMap((section) => section.rows.map((one) => one.key));

describe("what each row is called", () => {
  // MINGLA-INVARIANT: I-5022-PREF-ROWS-HAVE-NAMES | issue #5022 | every row of the Explorer notification settings has written words, so no language can show a key
  it("every kind the server can list has a name", () => {
    const keys = shownRows();
    expect(keys.length).toBeGreaterThan(55);
    expect(keys).toEqual(expect.arrayContaining(["loyalty_updates", "buyer_event_cancelled", "explorer.support_reply", "venue_request_received"]));
    const names = json("en", "settings").notifications.prefs.cat;
    const named = (key: string) => key.split(".").reduce((at: any, part) => at?.[part], names);
    expect(keys.filter((key) => typeof named(key) !== "string" || named(key).trim() === "")).toEqual([]);
  });

  it.each(readdirSync(LOCALES).filter((one) => !one.includes(".")))("no row shows a key: %s", async (language) => {
    const i18n = i18next.createInstance();
    await i18n.init({ lng: language, fallbackLng: "en", ns: ["settings", "common"], defaultNS: "common", interpolation: { escapeValue: false }, resources: { en: { settings: json("en", "settings") }, [language]: { settings: json(language, "settings") } } });
    for (const key of [...shownRows(), "something_new", "explorer.something_else"]) {
      const { label, hint } = prefRowWords(i18n.t, key);
      for (const words of [label, ...(hint === null ? [] : [hint])]) {
        expect(words.trim()).not.toBe("");
        expect(words).not.toMatch(/prefs\.cat|settings:|\w_\w|\w\.\w/);
      }
    }
    expect(prefRowWords(i18n.t, "explorer.something_else")).toEqual({ label: "Something else", hint: null });
  });

  it("Host kinds stay out of it", () => {
    expect(kinds().some((one) => one.key.startsWith("business."))).toBe(true);
    expect(kinds().filter(isConsumerCategory).some((one) => one.key.startsWith("business."))).toBe(false);
  });
});

describe("beside or under the words", () => {
  const words = Object.values(json("en", "settings").notifications.prefs.cat).filter((one): one is string => typeof one === "string");
  it.each([320, 375, 393, 430])("no word is broken at %s wide, at any text size", (width) => {
    for (const fontScale of [0.823, 1, 1.118, 1.235, 1.353, 2, 3.143, 3.571]) {
      for (const text of words) {
        for (const control of [48, 148, 200]) {
          if (prefRowStacks([[text, 15]], control, width, fontScale)) continue;
          expect(widestWordEm(text) * 15 * fontScale).toBeLessThanOrEqual(width - 66 - 16 - control);
        }
      }
    }
  });
  it("large text always gets the whole width, and ordinary text keeps its place", () => {
    expect(prefRowStacks([["Hi", 15]], 48, 430, 3.143)).toBe(true);
    expect(prefRowStacks([["Hide host names on the lock screen", 15]], 48, 393, 1)).toBe(false);
  });
});

describe("how a row's words break", () => {
  const LANGUAGES = readdirSync(LOCALES).filter((one) => !one.includes("."));
  /** How wide letters really draw, in thousandths of their size (Helvetica's own table, which the phones' fonts follow closely). */
  const LETTERS: [number, string][] = [[222, "ijl'"], [278, " \u00a0.,:;/!It"], [333, "fr()-"], [500, "ckvxyzJs"], [556, "abdeghnopquL?0123456789\u2026"], [611, "FTZ"], [667, "ABEKPSVXY&"], [722, "CDHNRUw"], [778, "GOQ"], [833, "mM"], [944, "W"]];
  const drawnWidth = (words: string): number =>
    // Marks above and below a letter take no room of their own.
    [...words.normalize("NFD").normalize("NFKC").replace(/[\u2060\p{Mn}]/gu, "")].reduce(
      (sum, letter) => sum + (LETTERS.find(([, all]) => all.includes(letter.normalize("NFD")[0]!))?.[0] ?? (/[\uac00-\ud7a3]/.test(letter) ? 920 : /[\u0590-\u06ff]/.test(letter) ? 480 : 560)), 0) / 1000;
  /** The lines words make in a space this wide. They may break at a space, not where two words are held together. */
  const linesIn = (text: string, size: number, room: number): string[] =>
    text.split(/ +/).reduce<string[]>((lines, word) => {
      const longer = lines.length === 0 ? word : `${lines[lines.length - 1]} ${word}`;
      return lines.length > 0 && drawnWidth(longer) * size <= room ? [...lines.slice(0, -1), longer] : [...lines, word];
    }, []);

  // MINGLA-INVARIANT: I-5022-PREF-ROWS-BREAK-WELL | issue #5022 | words in a notification row are held together only as far as the space beside the switch or the buttons allows, on the narrowest phones and in every language
  it.each([320, 375, 402])("the words fill their lines at %s wide, in every language", (width) => {
    const size = jest.spyOn(Native, "useWindowDimensions").mockReturnValue({ width, height: 852, scale: 3, fontScale: 1 });
    let held = 0;
    const bad: string[] = [];
    for (const language of LANGUAGES) {
      const all = json(language, "settings").notifications;
      const hints: Record<string, string> = { ...all, ...all.prefs?.cat };
      const rows = Object.entries(hints).filter((one): one is [string, string] => typeof one[1] === "string" && !one[0].endsWith("_hint"));
      // A switch, then one, two and three buttons.
      for (const control of [48, 44, 96, 148]) {
        let drawn!: import("react-test-renderer").ReactTestRenderer;
        act(() => {
          drawn = TestRenderer.create(<>{rows.map(([key, label]) => <PrefRow key={key} testID={key} label={label} hint={hints[`${key}_hint`]} controlWidth={control} control={null} />)}</>);
        });
        for (const [key, label] of rows) {
          const hint: string | undefined = hints[`${key}_hint`];
          const row = drawn.root.findAll((node) => node.type === PrefRow && node.props.testID === key)[0]!;
          const said = row.findAll((node) => node.type === Native.Text).map((node) => String(node.props.children));
          const sizes = [15, 12];
          const room = prefRowRoom(control, width, prefRowStacks([[label, 15], [hint ?? "", 12]], control, width, 1));
          [label, hint].forEach((plain, index) => {
            if (!plain) return;
            const now = said[index]!;
            expect(now.replace(/\u00a0/g, " ").replace(/\u2060/g, "")).toBe(plain.replace(/\u00a0/g, " "));
            if (now !== plain) held += 1;
            const lines = linesIn(now, sizes[index]!, room);
            const free = linesIn(plain.replace(/\u00a0/g, " "), sizes[index]!, room);
            // A line left mostly empty that wasn't when every word was free, or a line more than the words need.
            const short = (all: string[]) => all.slice(0, -1).filter((line) => drawnWidth(line) * sizes[index]! < room * 0.4).length;
            if (lines.length > free.length || short(lines) > short(free)) bad.push(`${language} ${control} ${lines.join(" / ")}`);
          });
        }
        act(() => drawn.unmount());
      }
    }
    size.mockRestore();
    expect(held).toBeGreaterThan(500);
    expect(bad).toEqual([]);
  });
});

describe("where the switches stand", () => {
  let tree: import("react-test-renderer").ReactTestRenderer;
  const settle = () => act(async () => { for (let i = 0; i < 5; i += 1) await Promise.resolve(); });
  const open = async () => {
    act(() => { tree = TestRenderer.create(<AccountSettings user={mockUser} visible onClose={jest.fn()} initialSection="notifications" />); });
    await settle();
  };
  const switches = () => tree.root.findAll((node) => node.type === TouchableOpacity && node.props.accessibilityRole === "switch");
  const one = (name: string) => switches().filter((node) => node.props.accessibilityLabel === name);
  /** Every word on the screen, without the marks that keep the last words together. */
  const words = () => tree.root.findAllByType(Text).map((node) => node.props.children).filter((one): one is string => typeof one === "string").map((one) => one.replace(/\u00a0/g, " ").replace(/\u2060/g, ""));
  const byId = (id: string) => tree.root.findAll((node) => node.props.testID === id && typeof node.type !== "string");
  const HIDE = "Hide host names on the lock screen";
  const NAMES = ["Push Notifications", "Messages", "Friends & Pairing", "Sessions", "Activity reminders", "Tips & Re-engagement", "Friends going out", HIDE];

  beforeEach(() => {
    Object.assign(mockAnswer, { row: null, error: null, wait: undefined });
    Object.assign(mockMatrix, { isLoading: false, isError: false });
    mockMatrix.sections = buildNotificationMatrix(kinds(), []);
    mockMatrix.refetch.mockReset();
    mockUpsert.mockClear();
  });
  afterEach(() => act(() => tree.unmount()));

  it.each([true, false])("shows what is saved: %s", async (saved) => {
    mockAnswer.row = { push_enabled: saved, friend_requests: saved, messages: saved, collaboration_invites: saved, reminders: saved, marketing: saved, friends_going: saved, hide_host_names: saved };
    await open();
    for (const name of NAMES) expect(one(name).map((node) => node.props.accessibilityState.checked)).toEqual([saved]);
    await act(async () => { one(HIDE)[0].props.onPress(); });
    expect(mockUpsert.mock.calls.map(([row]) => (row as any).hide_host_names)).toEqual([!saved]);
  });

  it("nothing saved yet: everything on, host names shown", async () => {
    await open();
    for (const name of NAMES) expect(one(name).map((node) => node.props.accessibilityState.checked)).toEqual([name !== HIDE]);
  });

  it("when they can't be read, no switch is shown, it says so, and Try again brings back the saved ones", async () => {
    mockAnswer.error = { message: "down" };
    await open();
    for (const name of NAMES) expect(one(name)).toHaveLength(0);
    expect(words()).toEqual(expect.arrayContaining(["This didn't load", "Try again"]));
    Object.assign(mockAnswer, { row: { hide_host_names: true, messages: false }, error: null });
    await act(async () => { byId("issue-5022-prefs-retry")[0].props.onPress(); });
    await settle();
    expect(byId("issue-5022-prefs-failed")).toHaveLength(0);
    expect(one(HIDE)[0].props.accessibilityState.checked).toBe(true);
    expect(one("Messages")[0].props.accessibilityState.checked).toBe(false);
    expect(mockUpsert).not.toHaveBeenCalled();
  });

  it("while they are being read, no switch is shown", async () => {
    let done!: () => void;
    mockAnswer.wait = new Promise((resolve) => { done = resolve; });
    await open();
    for (const name of NAMES) expect(one(name)).toHaveLength(0);
    expect(byId("issue-5022-prefs-failed")).toHaveLength(0);
    done();
    await settle();
    expect(one(HIDE)).toHaveLength(1);
  });

  it("the channel buttons say so too when they can't be read", async () => {
    Object.assign(mockMatrix, { isError: true, sections: [] });
    await open();
    expect(one("Messages")).toHaveLength(0);
    act(() => { byId("issue-5022-prefs-retry")[0].props.onPress(); });
    expect(mockMatrix.refetch).toHaveBeenCalledTimes(1);
  });

  it("no key is on the screen, and at the largest text the buttons go under the words", async () => {
    const size = jest.spyOn(Native, "useWindowDimensions").mockReturnValue({ width: 393, height: 852, scale: 3, fontScale: 3.143 });
    await open();
    const shown = words();
    expect(shown).toEqual(expect.arrayContaining(["Stamps, points and rewards", "Event cancelled", "Loyalty cards"]));
    expect(shown.filter((text) => /prefs\.|settings:|\w_\w/.test(text))).toEqual([]);
    const row = byId("issue-5022-hide-host-names-row").find((node) => node.props.style !== undefined)!;
    expect(Object.assign({}, ...row.props.style.filter(Boolean)).flexDirection).toBe("column");
    size.mockRestore();
  });
});
