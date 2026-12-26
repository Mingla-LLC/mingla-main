/**
 * #4677 rework (tester P3-6 + P2-1) — /event/<id>/dates when the dates read
 * fails.
 *
 * WHAT HAPPENED. A failed first load showed the error toast AND "No dates on
 * this event yet." under it, which reads as "this event has no dates". The
 * raw PostgREST error object also skipped the wording owner's known-code
 * path, so a RAISE token was reported as `pg_p0001`.
 *
 * WHAT RUNS: the real route and the real wording owner; the database is
 * played by the test (a PostgREST error object, then the rows).
 *
 * FAILS-ON-REVERT: drop the `loadError` branch from the route and the first
 * test sees "No dates on this event yet." and no Try again.
 */
/* eslint-disable @typescript-eslint/no-require-imports, import/first */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import React from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const EVENT = "a3e4756c-f273-47fc-bf73-2f8432217e3a";
const FUTURE = new Date(Date.now() + 30 * 86_400_000).toISOString();
const mockRows = [
  { id: "d1", start_at: FUTURE, end_at: FUTURE, timezone: "UTC", override_title: "Opening night", override_location: null, status: "scheduled" },
];
type Answer = { data: unknown; error: unknown };
const mockAnswers: Answer[] = [];
jest.mock("@tanstack/react-query", () => ({
  ...(jest.requireActual("@tanstack/react-query") as object),
  useQueryClient: () => ({ invalidateQueries: jest.fn() }),
}));
jest.mock("expo-router", () => ({
  useLocalSearchParams: () => ({ id: "a3e4756c-f273-47fc-bf73-2f8432217e3a" }),
  useRouter: () => ({ back: jest.fn(), replace: jest.fn(), canGoBack: () => true }),
}));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock("../../../../src/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "user-1" } }) }));
jest.mock("../../../../src/hooks/usePickBrand", () => ({ usePickBrand: () => jest.fn() }));
jest.mock("../../../../src/store/currentBrandStore", () => ({
  useCurrentBrandStore: (sel: (s: { currentBrandId: string | null }) => unknown) => sel({ currentBrandId: "brand-harmattan" }),
}));
jest.mock("../../../../src/services/supabase", () => ({
  supabase: {
    from: () => ({
      select: () => ({
        eq: () => ({ order: async () => mockAnswers.shift() ?? { data: [], error: null } }),
      }),
    }),
    rpc: async () => ({ data: null, error: null }),
  },
}));
jest.mock("../../../../src/wrappers/SmartScrollView", () => {
  const RN = jest.requireActual("react-native") as typeof import("react-native");
  return { ScrollView: RN.ScrollView };
});
jest.mock("../../../../src/components/ui/TopBar", () => ({ TopBar: () => null }));
jest.mock("../../../../src/components/ui/Toast", () => ({ Toast: () => null }));
jest.mock("../../../../src/components/ui/Button", () => {
  const R = jest.requireActual("react") as typeof React;
  return { Button: (p: Record<string, unknown>) => R.createElement("mock-button", p) };
});

import { Text } from "react-native";
import { WorkspaceRouteContext } from "../../../../src/components/ui/hostShellContext";
import {
  installUserFacingErrorReporter,
  type UserFacingErrorReport,
} from "../../../../src/diagnostics/userFacingErrorReporter";
const dates = require("../dates") as typeof import("../dates");
const EventDatesScreen = dates.default;

interface Node { type: unknown; props: Record<string, unknown>; findAll(p: (n: Node) => boolean): Node[] }
type Renderer = { root: Node; unmount(): void };
const TestRenderer = require("react-test-renderer") as {
  create(el: React.ReactElement): Renderer;
  act(cb: () => void | Promise<void>): Promise<void>;
};

const flush = async (): Promise<void> =>
  TestRenderer.act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });

async function mount(): Promise<Renderer> {
  let renderer!: Renderer;
  await TestRenderer.act(async () => {
    renderer = TestRenderer.create(
      <WorkspaceRouteContext.Provider value={{ pathname: `/event/${EVENT}/dates`, params: { id: EVENT }, routeBrandId: "brand-harmattan", pendingSwitch: { current: null } }}>
        <EventDatesScreen />
      </WorkspaceRouteContext.Provider>,
    );
  });
  await flush();
  return renderer;
}

const textOf = (r: Renderer): string =>
  r.root
    .findAll((n) => n.type === Text)
    .map((n) => {
      const c = n.props.children;
      return Array.isArray(c) ? c.join("") : typeof c === "string" ? c : "";
    })
    .join("\n");
const tryAgain = (r: Renderer): Node[] =>
  r.root.findAll((n) => n.type === "mock-button" && n.props.testID === "event-dates-try-again");

let reports: UserFacingErrorReport[] = [];
beforeEach(() => {
  mockAnswers.length = 0;
  reports = [];
  installUserFacingErrorReporter((report) => {
    reports.push(report);
  });
  jest.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("#4677 the Dates screen when the dates read fails", () => {
  test("an unknown failure: an error state with Try again, never 'No dates'", async () => {
    mockAnswers.push({
      data: null,
      error: { message: "event_dates_unavailable", code: "P0001", details: null, hint: null },
    });
    const r = await mount();
    const text = textOf(r);
    expect(text).not.toContain("No dates on this event yet.");
    expect(text).toContain("Couldn't load the dates");
    expect(text).toMatch(/We couldn't load this event's dates\. We've told the team\. Reference [A-Z2-9]{6}\./);
    expect(text).not.toMatch(/event_dates_unavailable|P0001/);
    expect(tryAgain(r)).toHaveLength(1);
    // The raw PostgREST object is reported under its RAISE token, not pg_p0001.
    expect(reports).toEqual([
      expect.objectContaining({ code: "event_dates_unavailable", screen: "event_dates_load" }),
    ]);

    // Try again loads the dates.
    mockAnswers.push({ data: mockRows, error: null });
    await TestRenderer.act(async () => {
      (tryAgain(r)[0]!.props.onPress as () => void)();
    });
    await flush();
    expect(textOf(r)).not.toContain("Couldn't load the dates");
    expect(tryAgain(r)).toHaveLength(0);
    await TestRenderer.act(async () => r.unmount());
  });

  test("a known refusal reads as its sentence inside the error state", async () => {
    mockAnswers.push({
      data: null,
      error: { message: "insufficient_event_permission", code: "P0001", details: null, hint: null },
    });
    const r = await mount();
    expect(textOf(r)).toContain("You don't have permission to do that for this brand.");
    expect(textOf(r)).not.toContain("No dates on this event yet.");
    expect(reports).toHaveLength(0);
    await TestRenderer.act(async () => r.unmount());
  });

  test("an event with genuinely no dates still says so", async () => {
    mockAnswers.push({ data: [], error: null });
    const r = await mount();
    expect(textOf(r)).toContain("No dates on this event yet.");
    expect(tryAgain(r)).toHaveLength(0);
    await TestRenderer.act(async () => r.unmount());
  });
});
