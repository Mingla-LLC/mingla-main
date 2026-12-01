/**
 * #4677 tester adversarial — the client report must be ACCEPTED by the server.
 *
 * The implementor suite proves the wording owner never shows a code and never
 * sends message text. This suite attacks a different seam: what the app sends
 * must pass `report_app_error`'s own validation (migration
 * 20281218004677_issue_4677_app_error_requests.sql), or the server answers
 * {ok:false, reason:"invalid"} and the "We've told the team" promise is
 * silently false.
 *
 *   1. Every `screen:` literal handed to the wording owner in mingla-business
 *      source is a token the server accepts (^[a-z0-9][a-z0-9_.:-]{0,63}$).
 *   2. For realistic failures (PostgREST error objects, Postgres prose with
 *      emails and constraint names, JSON envelopes, network errors, huge
 *      strings) the reported code is a server-valid token and carries none of
 *      the message text.
 *   3. The RPC payload's reference, route, version and platform pass the
 *      server's optional-field patterns.
 */

import { describe, expect, jest, test } from "@jest/globals";
import * as fs from "fs";
import * as path from "path";

jest.mock("expo-constants", () => ({
  __esModule: true,
  default: { expoConfig: { version: "1.3.1" } },
}));
jest.mock("react-native", () => ({ Platform: { OS: "web" } }));

import { newErrorReference } from "../paidPublishGuards";
import { userFacingErrorCode } from "../userFacingErrorWording";
import { buildReportAppErrorPayload } from "../../diagnostics/userFacingErrorReport";

// Copied from report_app_error (server is the authority; keep in step).
const SERVER_TOKEN = /^[a-z0-9][a-z0-9_.:-]{0,63}$/;
const SERVER_SURFACE = /^[a-z][a-z0-9_-]{0,31}$/;
const SERVER_REFERENCE = /^[A-Za-z0-9_-]{4,64}$/;
const SERVER_ROUTE = /^\/[A-Za-z0-9/_.[\]()-]{0,199}$/;
const SERVER_VERSION = /^[0-9A-Za-z.+-]{1,32}$/;

const ROOT = path.resolve(__dirname, "../../..");

const walk = (dir: string, out: string[] = []): string[] => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "__tests__") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
};

describe("#4677 tester: what the app reports is what the server accepts", () => {
  test("every screen literal passed to the wording owner is a server token", () => {
    const files = [...walk(path.join(ROOT, "app")), ...walk(path.join(ROOT, "src"))];
    const screens: Array<{ file: string; screen: string }> = [];
    const callRe =
      /(describeUserFacingError|describeReportedError|describeUnmappedPublishGuard|describeUnmappedEditGuard)\s*\(([\s\S]{0,400}?)\)/g;
    for (const file of files) {
      const src = fs.readFileSync(file, "utf8");
      if (!/describe(UserFacing|Reported|Unmapped)/.test(src)) continue;
      for (const call of src.matchAll(callRe)) {
        const args = call[2] ?? "";
        const obj = args.match(/screen:\s*"([^"]*)"/);
        if (obj) screens.push({ file: path.relative(ROOT, file), screen: obj[1] as string });
        const positional = args.match(/,\s*"([^"]*)"\s*$/);
        if (/Unmapped/.test(call[1] ?? "") && positional) {
          screens.push({ file: path.relative(ROOT, file), screen: positional[1] as string });
        }
      }
    }
    // The sweep is not vacuous: the branch routes 50+ sites through the owner.
    expect(screens.length).toBeGreaterThanOrEqual(40);
    const bad = screens.filter((s) => !SERVER_TOKEN.test(s.screen.toLowerCase().trim()));
    expect(bad).toEqual([]);
  });

  const hostile: unknown[] = [
    { message: 'new row violates row-level security policy for table "events"', code: "42501", details: null, hint: null },
    { message: 'duplicate key value violates unique constraint "brands_slug_key"', code: "23505" },
    { message: "mingla_tos_not_accepted", code: "P0001" },
    new Error("Couldn't reach bisi.martins@example.com: invalid input syntax for type uuid: \"abc\""),
    new Error('{"error":"internal_error","detail":"stack at handler (index.ts:42)"}'),
    new Error("Edge Function returned a non-2xx status code"),
    new Error("TypeError: Failed to fetch"),
    new Error("x".repeat(5000)),
    new Error("card 4242 4242 4242 4242 declined for Bisi Martins"),
    new Error("tester_boom_unmapped"),
    "some_guard_token",
    "",
    null,
    undefined,
    42,
  ];

  test("the reported code is always a server-valid token with no message text", () => {
    for (const cause of hostile) {
      const code = userFacingErrorCode(cause);
      expect(SERVER_TOKEN.test(code)).toBe(true);
      expect(code).not.toMatch(/@|example|bisi|4242|martins|events|brands_slug|stack|index\.ts/i);
    }
  });

  test("the RPC payload passes every server field check", () => {
    const routes = ["/event/18cf7da8-6f69-4bb4-b7b3-7275045e246c/dates", "/home", "/hub/events", "/messages/abc"];
    for (const route of routes) {
      for (const cause of hostile) {
        const payload = buildReportAppErrorPayload(
          { reference: newErrorReference(), code: userFacingErrorCode(cause), screen: "event_dates_load" },
          { route, brandId: null, userId: null },
        );
        expect(SERVER_SURFACE.test(payload.surface)).toBe(true);
        expect(SERVER_TOKEN.test(payload.code)).toBe(true);
        expect(SERVER_TOKEN.test(payload.screen)).toBe(true);
        expect(SERVER_REFERENCE.test(payload.reference)).toBe(true);
        expect(SERVER_ROUTE.test(payload.route)).toBe(true);
        expect(SERVER_VERSION.test(String(payload.app_version))).toBe(true);
        expect(["ios", "android", "web"]).toContain(payload.platform);
        expect(JSON.stringify(payload)).not.toMatch(/bisi|4242|example\.com|violates/i);
      }
    }
  });
});
