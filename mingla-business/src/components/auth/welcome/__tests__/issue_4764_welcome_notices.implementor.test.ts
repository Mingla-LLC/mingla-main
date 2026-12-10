// MINGLA-INVARIANT: I-4764-WELCOME-NOTICES | issue #4764 | Every sign-in failure code maps to exactly one English notice that exists in auth.json, a rejected code older than its lifetime reads as expired, and Send code lights up for exactly the addresses AuthContext will send to.
/**
 * #4764 Phase 1 — `welcomeNotices.ts` turns an `AuthFlowError` into the few
 * words the sign-in screen shows (F4), decides wrong vs expired from the send
 * time (F3), maps the web OAuth return (F6) and gates Send code (F2).
 *
 * fails-on-revert: remap or drop any code, move the F3 boundary by a
 * millisecond, show raw text for a plain Error, loosen or tighten the email
 * shape away from AuthContext's, or delete a notice from auth.json.
 */
import fs from "node:fs";
import path from "node:path";

import { describe, expect, test } from "@jest/globals";

import { AuthFlowError, type AuthFlowErrorCode } from "../../../../utils/authFlowError";
import english from "../../../../i18n/locales/en/auth.json";
import {
  EMAIL_CODE_LIFETIME_MS,
  isSendableEmail,
  noticeForFailure,
  noticeForOAuthReturn,
  type WelcomeAction,
  type WelcomeNotice,
} from "../welcomeNotices";

const SRC = path.join(__dirname, "..", "..", "..", "..");
const read = (relative: string): string => fs.readFileSync(path.join(SRC, relative), "utf8");

/** The AuthFlowErrorCode union, read from the shipped source. */
const sourceCodes = (): string[] => {
  const source = read("utils/authFlowError.ts");
  const match = source.match(/export type AuthFlowErrorCode =([\s\S]*?);/);
  expect(match).not.toBeNull();
  const withoutComments = match![1].replace(/\/\*[\s\S]*?\*\//g, "");
  return [...withoutComments.matchAll(/"([a-z_]+)"/g)].map((m) => m[1]);
};

/** The WelcomeNoticeKey union, read from the shipped source. */
const sourceNoticeKeys = (): string[] => {
  const source = read("components/auth/welcome/welcomeCopy.ts");
  const match = source.match(/export type WelcomeNoticeKey =([\s\S]*?);/);
  expect(match).not.toBeNull();
  return [...match![1].matchAll(/"([A-Za-z]+)"/g)].map((m) => m[1]);
};

const NOW = 1_800_000_000_000;
const ACTIONS: WelcomeAction[] = ["provider", "send", "resend", "verify"];

/** Every code and what it must say, whatever the action. `unknown` is per action. */
const BY_CODE: Record<Exclude<AuthFlowErrorCode, "unknown">, WelcomeNotice> = {
  cancelled: { key: "cancelled", tone: "neutral" },
  email_empty: { key: "emailInvalid", tone: "error" },
  email_invalid: { key: "emailInvalid", tone: "error" },
  rate_limited: { key: "rateLimited", tone: "error" },
  code_format: { key: "codeFormat", tone: "error" },
  code_rejected: { key: "codeWrong", tone: "error" },
  offline: { key: "offline", tone: "error" },
  retry_exhausted: { key: "retryExhausted", tone: "error" },
  provider_failed: { key: "providerFailed", tone: "error" },
  provider_unavailable: { key: "providerUnavailable", tone: "error" },
};

const BY_ACTION: Record<WelcomeAction, WelcomeNotice> = {
  send: { key: "sendFailed", tone: "error" },
  resend: { key: "sendFailed", tone: "error" },
  verify: { key: "verifyFailed", tone: "error" },
  provider: { key: "providerFailed", tone: "error" },
};

describe("#4764 F4 every AuthFlowError code -> one notice", () => {
  test("the table covers exactly the codes AuthFlowError declares", () => {
    expect([...Object.keys(BY_CODE), "unknown"].sort()).toEqual([...sourceCodes()].sort());
  });

  const rows = (Object.keys(BY_CODE) as (keyof typeof BY_CODE)[]).flatMap((code) =>
    ACTIONS.map((action) => [code, action] as const),
  );
  test.each(rows)("%s during %s", (code, action) => {
    const notice = noticeForFailure(new AuthFlowError(code, "raw server text"), {
      action,
      codeSentAt: null,
      now: NOW,
    });
    expect(notice).toStrictEqual(BY_CODE[code]);
  });

  test.each(ACTIONS)("unknown during %s says what failed", (action) => {
    expect(
      noticeForFailure(new AuthFlowError("unknown", "raw"), { action, codeSentAt: null, now: NOW }),
    ).toStrictEqual(BY_ACTION[action]);
  });

  test.each(ACTIONS)("a plain Error during %s says what failed, never its text", (action) => {
    expect(
      noticeForFailure(new Error("Too many attempts. raw text"), { action, codeSentAt: null, now: NOW }),
    ).toStrictEqual(BY_ACTION[action]);
  });

  test.each([[null], [undefined], ["a string"], [{ code: "rate_limited" }]])(
    "a non-AuthFlowError value %p is treated as unmapped",
    (value) => {
      expect(noticeForFailure(value, { action: "send", codeSentAt: null, now: NOW })).toStrictEqual(
        BY_ACTION.send,
      );
    },
  );
});

describe("#4764 F3 wrong vs expired code", () => {
  const rejected = new AuthFlowError("code_rejected", "That code didn't match or has expired. Try again.");
  const at = (age: number) =>
    noticeForFailure(rejected, { action: "verify", codeSentAt: NOW - age, now: NOW });

  test("the lifetime is one hour", () => {
    expect(EMAIL_CODE_LIFETIME_MS).toBe(3_600_000);
  });

  test("one millisecond before the lifetime reads as wrong", () => {
    expect(at(EMAIL_CODE_LIFETIME_MS - 1)).toStrictEqual({ key: "codeWrong", tone: "error" });
  });

  test("exactly the lifetime reads as expired, with Send a new code", () => {
    expect(at(EMAIL_CODE_LIFETIME_MS)).toStrictEqual({
      key: "codeExpired",
      tone: "error",
      action: "sendNewCode",
    });
  });

  test("past the lifetime reads as expired", () => {
    expect(at(EMAIL_CODE_LIFETIME_MS + 1)).toStrictEqual({
      key: "codeExpired",
      tone: "error",
      action: "sendNewCode",
    });
  });

  test("a fresh code reads as wrong", () => {
    expect(at(0)).toStrictEqual({ key: "codeWrong", tone: "error" });
  });

  test("no send time (null) reads as wrong, however late", () => {
    expect(
      noticeForFailure(rejected, { action: "verify", codeSentAt: null, now: Number.MAX_SAFE_INTEGER }),
    ).toStrictEqual({ key: "codeWrong", tone: "error" });
  });

  test("a send time of 0 is a real time, not 'never sent'", () => {
    expect(
      noticeForFailure(rejected, { action: "verify", codeSentAt: 0, now: EMAIL_CODE_LIFETIME_MS }),
    ).toStrictEqual({ key: "codeExpired", tone: "error", action: "sendNewCode" });
  });
});

describe("#4764 F6 noticeForOAuthReturn", () => {
  test.each([
    ["cancelled", { key: "cancelled", tone: "neutral" }],
    ["failed", { key: "providerFailed", tone: "error" }],
    ["unknown", null],
    ["Cancelled", null],
    ["", null],
    [null, null],
  ] as [string | null, WelcomeNotice | null][])("%p -> %p", (value, notice) => {
    expect(noticeForOAuthReturn(value)).toStrictEqual(notice);
  });
});

describe("#4764 F2 isSendableEmail matches AuthContext's email check", () => {
  const authContextRegex = (): RegExp => {
    const match = read("context/AuthContext.tsx").match(/const emailRegex = (\/.+\/[a-z]*);/);
    expect(match).not.toBeNull();
    const literal = match![1];
    const lastSlash = literal.lastIndexOf("/");
    return new RegExp(literal.slice(1, lastSlash), literal.slice(lastSlash + 1));
  };

  /** What AuthContext.signInWithEmail accepts before it calls Supabase. */
  const authContextAccepts = (value: string): boolean => {
    const trimmed = value.trim().toLowerCase();
    if (!trimmed) return false;
    return authContextRegex().test(trimmed);
  };

  const CORPUS: [string, boolean][] = [
    ["seth@", false],
    ["seth@usemingla", false],
    ["seth@usemingla.", false],
    ["seth@usemingla.com", true],
    [" seth@usemingla.com ", true],
    ["\tseth@usemingla.com\n", true],
    [" seth@usemingla.com ", true],
    ["SETH@UseMingla.COM", true],
    ["a b@c.d", false],
    ["a@b c.d", false],
    ["@c.d", false],
    ["a@.d", false],
    ["a@c.d", true],
    ["a@@c.d", false],
    ["a@b@c.d", false],
    ["seth@usemingla.co.uk", true],
    ["seth+test@usemingla.com", true],
    ["séth@ümingla.com", true],
    ["用户@例子.广告", true],
    ["İstanbul@örnek.com", true],
    ["seth@usemingla..com", true],
    ["", false],
    ["   ", false],
    ["seth", false],
    [".@a.b", true],
    ["seth@usemingla.com ", true],
    ["se th@usemingla.com", false],
  ];

  test("the two regexes are the same literal", () => {
    const shipped = read("components/auth/welcome/welcomeNotices.ts").match(
      /const EMAIL_SHAPE = (\/.+\/[a-z]*);/,
    );
    expect(shipped).not.toBeNull();
    expect(shipped![1]).toBe(String(authContextRegex()));
  });

  test.each(CORPUS)("%p -> %s on both", (value, expected) => {
    expect(isSendableEmail(value)).toBe(expected);
    expect(authContextAccepts(value)).toBe(expected);
  });
});

describe("#4764 every notice has English words in auth.json", () => {
  const notices = english.auth.notice as Record<string, { title?: string; body?: string; action?: string }>;

  test("WelcomeNoticeKey lists exactly the notices auth.json has", () => {
    expect([...sourceNoticeKeys()].sort()).toEqual(Object.keys(notices).sort());
  });

  test.each(sourceNoticeKeys())("%s has a title and body", (key) => {
    expect(typeof notices[key]?.title).toBe("string");
    expect(notices[key].title!.trim()).not.toBe("");
    expect(typeof notices[key]?.body).toBe("string");
    expect(notices[key].body!.trim()).not.toBe("");
  });

  test("codeExpired carries its Send a new code action", () => {
    expect(typeof notices.codeExpired.action).toBe("string");
    expect(notices.codeExpired.action!.trim()).not.toBe("");
  });

  test("every notice the mapping can produce exists", () => {
    const produced = new Set<string>();
    for (const code of sourceCodes()) {
      for (const action of ACTIONS) {
        for (const codeSentAt of [null, NOW - EMAIL_CODE_LIFETIME_MS]) {
          const notice = noticeForFailure(new AuthFlowError(code as AuthFlowErrorCode, "x"), {
            action,
            codeSentAt,
            now: NOW,
          });
          if (notice) produced.add(notice.key);
        }
      }
    }
    for (const value of ["cancelled", "failed"]) {
      const notice = noticeForOAuthReturn(value);
      if (notice) produced.add(notice.key);
    }
    for (const key of produced) {
      expect(notices[key]).toBeDefined();
      expect(notices[key].title).toEqual(expect.any(String));
      expect(notices[key].body).toEqual(expect.any(String));
    }
    expect(produced.has("codeExpired")).toBe(true);
  });
});
