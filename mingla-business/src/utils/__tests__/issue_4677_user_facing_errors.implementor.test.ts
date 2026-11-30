/**
 * #4677 A/B — one wording owner; no code on screen; every "We've told the
 * team" is reported without message text.
 *
 * WHAT HAPPENED. A live-event save showed `mingla_tos_not_accepted` to a host;
 * ~20 other screens pasted `err.message` (Postgres text, PostgREST envelopes,
 * snake_case tokens) straight into toasts; nothing was reported (Sentry had
 * zero events).
 *
 * WHAT THIS PINS:
 *   - PROPERTY: whatever goes in (every known code, every guard token, random
 *     snake_case tokens, Postgres/PostgREST text, JSON, markup), what a host
 *     reads never contains a snake_case token;
 *   - known codes read as their sentence; a sentence a service wrote passes;
 *   - anything else is the fallback + "We've told the team. Reference X.";
 *   - the report carries reference, code and screen only (no message text),
 *     fires once per reference, and a throwing reporter changes nothing;
 *   - the sender's RPC payload is the agreed shape, and RPC or Sentry failures
 *     are swallowed.
 */

import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";

jest.mock("expo-constants", () => ({
  __esModule: true,
  default: { expoConfig: { version: "1.4.0" } },
}));
jest.mock("react-native", () => ({ Platform: { OS: "ios" } }));

import {
  describeReportedError,
  describeUnmappedEditGuard,
  describeUnmappedPublishGuard,
  describeUserFacingError,
  isHumanErrorSentence,
  USER_FACING_CODE_COPY,
  userFacingErrorCode,
} from "../paidPublishGuards";
import {
  installUserFacingErrorReporter,
  type UserFacingErrorReport,
} from "../../diagnostics/reportNonFatal";
import {
  buildReportAppErrorPayload,
  sendUserFacingErrorReport,
} from "../../diagnostics/userFacingErrorReport";

const SNAKE = /\b[a-z0-9]+(?:_[a-z0-9]+)+\b/;
const REF = /We've told the team\. Reference ([A-HJ-NP-Z2-9]{6})\.$/;

let reports: UserFacingErrorReport[] = [];
let errorSpy: jest.SpiedFunction<typeof console.error>;
beforeEach(() => {
  reports = [];
  installUserFacingErrorReporter((r) => {
    reports.push(r);
  });
  errorSpy = jest.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  installUserFacingErrorReporter(null);
  errorSpy.mockRestore();
});

// A tiny deterministic PRNG so the property run is reproducible.
let seed = 4677;
const rand = (): number => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed / 2147483648;
};
const word = (): string =>
  Array.from({ length: 2 + Math.floor(rand() * 8) }, () =>
    "abcdefghijklmnopqrstuvwxyz0123456789"[Math.floor(rand() * 36)],
  ).join("");
const randomToken = (): string =>
  Array.from({ length: 2 + Math.floor(rand() * 4) }, word).join("_");

const KNOWN_GUARD_CODES = [
  ...Object.keys(USER_FACING_CODE_COPY),
  "mingla_tos_not_accepted",
  "city_required",
  "sold_ticket_mutation_blocked",
  "ticket_price_below_minimum",
  "live_event_update_failed",
  "rsvp_update_failed",
  "event_space_taken",
  "paid_ticket_price_required",
  "draft_currency_not_brand_currency",
];
const HOSTILE = [
  '{"code":"P0001","details":null,"hint":null,"message":"city_required"}',
  'duplicate key value violates unique constraint "ticket_types_pkey"',
  "permission denied for function biz_update_live_experience",
  "JWT expired",
  "FunctionsHttpError: Edge Function returned a non-2xx status code",
  "<script>alert(1)</script>",
  "TypeError: Cannot read properties of undefined (reading 'id')",
  "",
  "   ",
];

describe("#4677 A — no snake_case code is ever rendered (property)", () => {
  const inputs = (): string[] => [
    ...KNOWN_GUARD_CODES,
    ...HOSTILE,
    ...Array.from({ length: 300 }, randomToken),
    ...Array.from({ length: 50 }, () => `Error: ${randomToken()} (SQLSTATE 22023)`),
  ];

  test("describeUserFacingError, for strings and Errors", () => {
    for (const raw of inputs()) {
      for (const cause of [raw, new Error(raw)]) {
        const out = describeUserFacingError(cause, {
          screen: "property_test",
          fallback: "We couldn't save your changes. Your edits are still here.",
        });
        expect([raw, SNAKE.test(out)]).toEqual([raw, false]);
        expect(out.length).toBeGreaterThan(0);
      }
    }
  });

  test("the publish and live-edit last resorts", () => {
    for (const raw of inputs()) {
      expect([raw, SNAKE.test(describeUnmappedPublishGuard(raw))]).toEqual([raw, false]);
      expect([raw, SNAKE.test(describeUnmappedEditGuard(raw))]).toEqual([raw, false]);
    }
  });

  test("every sentence in the shared table is human and code-free", () => {
    for (const [code, sentence] of Object.entries(USER_FACING_CODE_COPY)) {
      expect([code, SNAKE.test(sentence)]).toEqual([code, false]);
      expect([code, isHumanErrorSentence(sentence)]).toEqual([code, true]);
    }
  });
});

describe("#4677 A — what the host reads", () => {
  test("a known code reads as its sentence (no reference, no report)", () => {
    expect(
      describeUserFacingError(new Error("insufficient_event_permission"), {
        screen: "s",
        fallback: "x",
      }),
    ).toBe(USER_FACING_CODE_COPY.insufficient_event_permission);
    expect(reports).toHaveLength(0);
  });

  test("a sentence a service wrote passes through unchanged", () => {
    expect(
      describeUserFacingError(new Error("Couldn't load links."), { screen: "s", fallback: "x" }),
    ).toBe("Couldn't load links.");
    expect(reports).toHaveLength(0);
  });

  test("anything else: fallback + We've told the team + a 6-character reference", () => {
    const out = describeUserFacingError(new Error("permission denied for table ticket_types"), {
      screen: "event_dates_load",
      fallback: "We couldn't load this event's dates.",
    });
    expect(out).toMatch(/^We couldn't load this event's dates\. /);
    expect(out).toMatch(REF);
  });

  test("the online city_required case names no code", () => {
    const out = describeReportedError({
      cause: "city_required",
      code: "city_required",
      screen: "event_live_edit",
      fallback: "This online event can't be updated right now.",
    });
    expect(out).not.toContain("city_required");
    expect(out).toMatch(REF);
  });
});

describe("#4677 B — the report", () => {
  test("carries reference, code and screen only — never message text", () => {
    const secret = 'duplicate key value violates unique constraint "orders_buyer_email_key" (ada@example.com)';
    const out = describeUserFacingError(new Error(secret), {
      screen: "ticket_links",
      fallback: "Couldn't save this link.",
    });
    expect(reports).toHaveLength(1);
    const report = reports[0] as UserFacingErrorReport;
    expect(Object.keys(report).sort()).toEqual(["code", "reference", "screen"]);
    expect(report.screen).toBe("ticket_links");
    expect(out).toContain(`Reference ${report.reference}.`);
    for (const value of Object.values(report)) {
      expect(secret).not.toContain(value.length > 3 ? value : "§never§");
      expect(value).not.toMatch(/duplicate|ada@example\.com|violates/);
    }
  });

  test("the code is a token, a Postgres code or a fixed label — never prose", () => {
    expect(userFacingErrorCode("some_new_guard")).toBe("some_new_guard");
    expect(userFacingErrorCode(Object.assign(new Error("boom happened"), { code: "42501" }))).toBe("pg_42501");
    expect(userFacingErrorCode(new Error("Something odd happened"))).toBe("unrecognised_error");
    expect(userFacingErrorCode("")).toBe("empty_error");
  });

  test("the same error shown again (a re-render) keeps its reference and reports once", () => {
    const error = new Error("PGRST116 JSON object requested, multiple rows returned");
    const a = describeUserFacingError(error, { screen: "s", fallback: "Couldn't load." });
    const b = describeUserFacingError(error, { screen: "s", fallback: "Couldn't load." });
    expect(a).toBe(b);
    expect(reports).toHaveLength(1);
  });

  test("a reporter that throws never changes what the host reads", () => {
    installUserFacingErrorReporter(() => {
      throw new Error("sentry down");
    });
    const out = describeUserFacingError(new Error("relation does not exist"), {
      screen: "s",
      fallback: "Couldn't load.",
    });
    expect(out).toMatch(REF);
  });

  test("no reporter installed: the reference is still shown", () => {
    installUserFacingErrorReporter(null);
    expect(describeUnmappedEditGuard("future_edit_guard")).toMatch(REF);
  });
});

describe("#4677 B — the sender", () => {
  const report: UserFacingErrorReport = { reference: "HC7Q4F", code: "mingla_tos_not_accepted", screen: "event_live_edit" };
  const context = { route: "/event/abc/edit", brandId: "b-harmattan", userId: "u-1" };

  test("the report_app_error payload is the agreed shape", () => {
    expect(buildReportAppErrorPayload(report, context)).toEqual({
      reference: "HC7Q4F",
      code: "mingla_tos_not_accepted",
      screen: "event_live_edit",
      route: "/event/abc/edit",
      brand_id: "b-harmattan",
      app_version: "1.4.0",
      platform: "ios",
      surface: "host",
    });
  });

  test("calls the RPC with p_payload, and swallows its failure", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    const rpc = jest.fn(async () => {
      throw new Error("network down");
    });
    await expect(sendUserFacingErrorReport(report, context, { rpc })).resolves.toBeUndefined();
    expect(rpc).toHaveBeenCalledWith("report_app_error", {
      p_payload: buildReportAppErrorPayload(report, context),
    });
    warn.mockRestore();
  });
});
