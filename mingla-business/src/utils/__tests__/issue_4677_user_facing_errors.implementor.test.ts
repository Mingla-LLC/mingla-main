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
  __resetUserFacingErrorWordingForTest,
  describeReportedError,
  describeUnmappedEditGuard,
  describeUnmappedPublishGuard,
  describeUserFacingError,
  isOrganiserTermsRefusalMessage,
  EVENT_SPACE_TAKEN_COPY,
  loadUserFacingErrorWording,
  PAID_TICKET_PRICE_REQUIRED_COPY,
  paidPublishGuardCopy,
} from "../paidPublishGuards";
import {
  isHumanErrorSentence,
  USER_FACING_CODE_COPY,
  userFacingErrorCode,
} from "../userFacingErrorWording";
import {
  installUserFacingErrorReporter,
  type UserFacingErrorReport,
} from "../../diagnostics/userFacingErrorReporter";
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

// ---------------------------------------------------------------------------
// #4677 rework (tester FAIL P2-1 / P3-1 / P1-1)
// ---------------------------------------------------------------------------

/** A Supabase / PostgREST error: a plain object, NOT an Error instance. */
const pgError = (fields: {
  message: string;
  code?: string;
  details?: string | null;
  hint?: string | null;
}) => ({ details: null, hint: null, code: "P0001", ...fields });

describe("#4677 P2-1 — Supabase / PostgREST error objects", () => {
  test("a RAISE token in .message gets its sentence (no reference, no report)", () => {
    expect(
      describeUserFacingError(pgError({ message: "mingla_tos_not_accepted" }), {
        screen: "event_live_edit",
        fallback: "x",
      }),
    ).toBe("Accept the Organiser Terms to sell tickets.");
    expect(reports).toHaveLength(0);
  });

  test("a known code in .details or .hint gets its sentence too", () => {
    expect(
      describeUserFacingError(
        pgError({ message: "update refused", details: "insufficient_event_permission" }),
        { screen: "s", fallback: "x" },
      ),
    ).toBe(USER_FACING_CODE_COPY.insufficient_event_permission);
    expect(
      describeUserFacingError(
        pgError({ message: "refused", code: "42501", hint: "not_a_member" }),
        { screen: "s", fallback: "x" },
      ),
    ).toBe(USER_FACING_CODE_COPY.not_a_member);
  });

  test("a human sentence in .message passes through", () => {
    expect(
      describeUserFacingError(pgError({ message: "That date is already full." }), {
        screen: "s",
        fallback: "x",
      }),
    ).toBe("That date is already full.");
  });

  test("P0001 with a token-shaped message reports the token, not pg_p0001", () => {
    expect(userFacingErrorCode(pgError({ message: "event_dates_locked" }))).toBe(
      "event_dates_locked",
    );
    expect(
      userFacingErrorCode(pgError({ message: "Refused.", details: "seat_map_frozen" })),
    ).toBe("seat_map_frozen");
    // Prose keeps the Postgres code; never the text.
    expect(
      userFacingErrorCode(pgError({ message: "something bad happened to ada@example.com" })),
    ).toBe("pg_p0001");
  });

  test("the Dates screen load (dates.tsx passes the raw PostgREST error)", () => {
    // Unknown RAISE token: fallback + reference, reported under its own token.
    const out = describeUserFacingError(pgError({ message: "event_dates_unavailable" }), {
      screen: "event_dates_load",
      fallback: "We couldn't load this event's dates.",
    });
    expect(out).toMatch(/^We couldn't load this event's dates\. /);
    expect(out).toMatch(REF);
    expect(reports).toEqual([
      expect.objectContaining({ code: "event_dates_unavailable", screen: "event_dates_load" }),
    ]);
    // A PostgREST permission error (no token): the Postgres code, never text.
    describeUserFacingError(
      { message: 'permission denied for table event_dates', code: "42501", details: null, hint: null },
      { screen: "event_dates_load", fallback: "We couldn't load this event's dates." },
    );
    expect(reports[1]).toEqual(expect.objectContaining({ code: "pg_42501" }));
    // A known refusal reads as its sentence.
    expect(
      describeUserFacingError(pgError({ message: "insufficient_event_permission" }), {
        screen: "event_dates_load",
        fallback: "We couldn't load this event's dates.",
      }),
    ).toBe(USER_FACING_CODE_COPY.insufficient_event_permission);
  });

  test("the Organiser Terms sheet check reads error objects", () => {
    expect(isOrganiserTermsRefusalMessage(pgError({ message: "mingla_tos_not_accepted" }))).toBe(true);
    expect(isOrganiserTermsRefusalMessage(pgError({ message: "x", details: "mingla_tos_not_accepted" }))).toBe(true);
    expect(isOrganiserTermsRefusalMessage(pgError({ message: "xmingla_tos_not_accepted" }))).toBe(false);
    expect(isOrganiserTermsRefusalMessage(null)).toBe(false);
  });
});

describe("#4677 P3-1 — report names never carry ':'", () => {
  test("screen and code are lower-case tokens", () => {
    describeReportedError({ cause: "a", screen: "a:b", code: "c", fallback: "x" });
    describeReportedError({ cause: "b", screen: "a", code: "b:c", fallback: "x" });
    expect(reports.map((r) => `${r.screen}|${r.code}`)).toEqual(["a_b|c", "a|b_c"]);
  });
});

describe("#4677 P1-1 — the wording table loads on demand", () => {
  test("before the table arrives: fallback + reference, then the report carries the real code", async () => {
    let arrive!: (m: typeof import("../userFacingErrorWording")) => void;
    __resetUserFacingErrorWordingForTest(
      new Promise((resolve) => {
        arrive = resolve;
      }),
    );
    try {
      const out = describeUserFacingError(pgError({ message: "brand_payout_locked" }), {
        screen: "brand_payments",
        fallback: "We couldn't open payments.",
      });
      expect(out).toMatch(/^We couldn't open payments\. /);
      expect(out).toMatch(REF);
      expect(reports).toHaveLength(0); // waits for the table
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      arrive(require("../userFacingErrorWording"));
      await loadUserFacingErrorWording();
      await Promise.resolve();
      expect(reports).toEqual([
        expect.objectContaining({ code: "brand_payout_locked", screen: "brand_payments" }),
      ]);
      // Loaded now: a known code reads as its sentence again.
      expect(
        describeUserFacingError(pgError({ message: "mingla_tos_not_accepted" }), {
          screen: "s",
          fallback: "x",
        }),
      ).toBe("Accept the Organiser Terms to sell tickets.");
    } finally {
      __resetUserFacingErrorWordingForTest();
    }
  });
});

describe("#4677 P3-1 — every screen name is specific and stable", () => {
  // A route file's own name ("index", "[id]", "[token]") says nothing about
  // which screen failed and merges unrelated errors into one request.
  const GENERIC = new Set(["index", "id", "token", "group_id", "slug", "screen", "s", "x", "layout"]);
  test("no generic or route-param names, no ':'", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fs = require("fs") as typeof import("fs");
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const path = require("path") as typeof import("path");
    const root = path.resolve(__dirname, "../../..");
    const walk = (dir: string, out: string[] = []): string[] => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.name === "node_modules" || e.name === "__tests__") continue;
        const full = path.join(dir, e.name);
        if (e.isDirectory()) walk(full, out);
        else if (/\.(ts|tsx)$/.test(e.name)) out.push(full);
      }
      return out;
    };
    const names: string[] = [];
    for (const file of [...walk(path.join(root, "app")), ...walk(path.join(root, "src"))]) {
      const src = fs.readFileSync(file, "utf8");
      if (!/describe(UserFacing|Reported)/.test(src)) continue;
      for (const m of src.matchAll(/describe(?:UserFacingError|ReportedError)\s*\([\s\S]{0,400}?screen:\s*"([^"]*)"/g)) {
        names.push(`${path.relative(root, file)} → ${m[1]}`);
      }
    }
    expect(names.length).toBeGreaterThanOrEqual(40);
    const bad = names.filter((n) => {
      const screen = n.split(" → ")[1] as string;
      return GENERIC.has(screen) || screen.includes(":") || !/^[a-z][a-z0-9_]{2,63}$/.test(screen);
    });
    expect(bad).toEqual([]);
  });
});

// Regression (#4677 CI): screens import the wording owner, so the report slot it
// calls must not load the Sentry SDK at module scope. When it lived in
// diagnostics/reportNonFatal, the stay render suites died on Sentry's ESM
// `export` the moment StayInventoryManager imported paidPublishGuards.
describe("the report slot loads nothing with the screens", () => {
  test("userFacingErrorReporter imports nothing; paidPublishGuards reaches no reporter or Sentry at module scope", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fs = require("fs") as typeof import("fs");
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const path = require("path") as typeof import("path");
    const slot = fs.readFileSync(path.join(__dirname, "../../diagnostics/userFacingErrorReporter.ts"), "utf8");
    expect(slot).not.toMatch(/^\s*import\s/m);
    expect(slot).not.toMatch(/\brequire\(/);
    const guards = fs.readFileSync(path.join(__dirname, "../paidPublishGuards.ts"), "utf8");
    const staticImports = [...guards.matchAll(/^import[^;]*?from\s+"([^"]+)";/gms)].map((m) => m[1]);
    expect(staticImports).toContain("../diagnostics/userFacingErrorReporter");
    expect(staticImports.filter((s) => /reportNonFatal|sentry/.test(s as string))).toEqual([]);
  });
});

// The lazy table copies five LOCKED refusal sentences instead of importing
// ./paidPublishGuards (that import was a require cycle). Pin each copy to its
// owner so they cannot drift.
describe("the table's refusal sentences match their owner", () => {
  test("guard bodies, paid price and space taken are word for word", () => {
    expect(USER_FACING_CODE_COPY.stripe_charges_disabled).toBe(paidPublishGuardCopy("stripe_charges_disabled").body);
    expect(USER_FACING_CODE_COPY.event_currency_required).toBe(paidPublishGuardCopy("event_currency_required").body);
    expect(USER_FACING_CODE_COPY.offering_date_past).toBe(paidPublishGuardCopy("offering_date_past").body);
    expect(USER_FACING_CODE_COPY.paid_ticket_price_required).toBe(PAID_TICKET_PRICE_REQUIRED_COPY);
    expect(USER_FACING_CODE_COPY.event_space_taken).toBe(EVENT_SPACE_TAKEN_COPY);
  });
  test("the wording table imports nothing from paidPublishGuards", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fs = require("fs") as typeof import("fs");
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const path = require("path") as typeof import("path");
    const src = fs.readFileSync(path.join(__dirname, "../userFacingErrorWording.ts"), "utf8");
    expect(src).not.toMatch(/from\s+"\.\/paidPublishGuards"/);
  });
});
