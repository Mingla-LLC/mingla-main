// MINGLA-INVARIANT: I-4764-DONE-BAR-OWNERS | issue #4764 | The Done-bar suppression flag holds one claim per owner (Ari's composer, sign-in); the bar hides while any claim is held, and no owner's lower can clear another's.
/**
 * #4764 Phase 1 follow-up (Seth, 7653917460) — the pure pieces:
 *   O   the Done-bar flag's owners (wrappers/doneBarSuppression.ts);
 *   W   the web twin of signInDoneBar is a no-op (no flag module on web);
 *   A   Android sign-in raises and lowers only its own claim;
 *   B   every notice body is filled in, with no "{{…}}" left on any path.
 *
 * fails-on-revert: a single boolean flag (O-2, A-2 red), the web twin
 * importing the flag (W-1 red), a body read without its minutes (B-1 red).
 */
import { afterEach, describe, expect, jest, test } from "@jest/globals";

jest.mock("react-native", () => ({ Platform: { OS: "web" }, Keyboard: { dismiss: jest.fn() } }));

import {
  getDoneBarSuppressed,
  setDoneBarSuppressed,
  subscribeDoneBarSuppressed,
} from "../../../../wrappers/doneBarSuppression";
import * as webTwin from "../signInDoneBar";
import * as nativeHelper from "../signInDoneBar.native";
import { noticeBodyText, WELCOME_NOTICE_KEYS } from "../welcomeCopy";
import { EMAIL_CODE_LIFETIME_MINUTES } from "../welcomeNotices";

afterEach(() => {
  setDoneBarSuppressed(false);
  setDoneBarSuppressed(false, "signIn");
});

describe("O the Done-bar flag holds one claim per owner", () => {
  test("O-1 Ari's call with no owner still raises and lowers its own claim", () => {
    setDoneBarSuppressed(true);
    expect(getDoneBarSuppressed()).toBe(true);
    setDoneBarSuppressed(false);
    expect(getDoneBarSuppressed()).toBe(false);
  });

  test("O-2 one owner lowering never clears another's claim", () => {
    setDoneBarSuppressed(true);
    setDoneBarSuppressed(true, "signIn");
    setDoneBarSuppressed(false, "signIn");
    expect(getDoneBarSuppressed()).toBe(true);
    setDoneBarSuppressed(true, "signIn");
    setDoneBarSuppressed(false);
    expect(getDoneBarSuppressed()).toBe(true);
    setDoneBarSuppressed(false, "signIn");
    expect(getDoneBarSuppressed()).toBe(false);
  });

  test("O-3 listeners hear only real changes (hidden ↔ shown)", () => {
    const heard = jest.fn();
    const unsubscribe = subscribeDoneBarSuppressed(heard);
    setDoneBarSuppressed(true, "signIn");
    setDoneBarSuppressed(true);
    setDoneBarSuppressed(false, "signIn");
    expect(heard).toHaveBeenCalledTimes(1);
    setDoneBarSuppressed(false);
    expect(heard).toHaveBeenCalledTimes(2);
    unsubscribe();
  });
});

describe("W / A sign-in's Done-bar helper", () => {
  test("W-1 on web the helper never touches the flag, whatever it is told", () => {
    webTwin.signInFieldFocusChanged("android", true);
    expect(getDoneBarSuppressed()).toBe(false);
    expect(webTwin.signInDoneBarDraws("web")).toBe(true);
    expect(webTwin.signInDoneBarDraws("android")).toBe(nativeHelper.signInDoneBarDraws("android"));
  });

  test("A-1 native: only Android raises the claim; iOS keeps the bar", () => {
    nativeHelper.signInFieldFocusChanged("ios", true);
    expect(getDoneBarSuppressed()).toBe(false);
    nativeHelper.signInFieldFocusChanged("android", true);
    expect(getDoneBarSuppressed()).toBe(true);
    nativeHelper.signInFieldFocusChanged("android", false);
    expect(getDoneBarSuppressed()).toBe(false);
  });

  test("A-2 Android sign-in lowering leaves Ari's claim up", () => {
    setDoneBarSuppressed(true);
    nativeHelper.signInFieldFocusChanged("android", false);
    expect(getDoneBarSuppressed()).toBe(true);
  });
});

describe("B every notice body is filled in", () => {
  test.each([...WELCOME_NOTICE_KEYS])("B-1 %s has no unfilled {{…}}", (key) => {
    const body = noticeBodyText(key);
    expect(body).not.toMatch(/\{\{|\}\}/);
    expect(body.trim()).not.toBe("");
  });

  test("B-2 the expired note names the lifetime from the one constant", () => {
    expect(noticeBodyText("codeExpired")).toBe(`This code is more than ${EMAIL_CODE_LIFETIME_MINUTES} minutes old.`);
  });
});
