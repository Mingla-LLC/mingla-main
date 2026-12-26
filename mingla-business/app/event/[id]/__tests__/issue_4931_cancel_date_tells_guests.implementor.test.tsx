/**
 * issue #4931 — the "Cancel this date?" dialog says guests are told only when
 * the server says so for this brand.
 *
 * WHAT RUNS: the real route; the database is played by the test.
 *
 * FAILS-ON-REVERT: before #4931 the route never asked and never said it.
 */
/* eslint-disable @typescript-eslint/no-require-imports, import/first */
import { describe, expect, jest, test } from "@jest/globals";
import React from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const EVENT = "a3e4756c-f273-47fc-bf73-2f8432217e3a";
const FUTURE = new Date(Date.now() + 30 * 86_400_000).toISOString();
const mockRows = [
  { id: "d1", start_at: FUTURE, end_at: FUTURE, timezone: "UTC", override_title: "Opening night", override_location: null, status: "scheduled" },
];
type Answer = { data: unknown; error: unknown };
const mockCalls: Array<[string, Record<string, unknown>]> = [];
const mockStatus: { answer: Answer } = { answer: { data: null, error: null } };
const mockAnswers: Answer[] = [];
const mockInvalidate = jest.fn();
jest.mock("@tanstack/react-query", () => ({
  ...(jest.requireActual("@tanstack/react-query") as object),
  useQueryClient: () => ({ invalidateQueries: mockInvalidate }),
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
    rpc: async (name: string, args: Record<string, unknown>) => {
      mockCalls.push([name, args]);
      return name === "business_event_buyer_notice_status"
        ? mockStatus.answer
        : { data: { buyerCount: 2, amountCents: 5000, currency: "USD" }, error: null };
    },
  },
}));
jest.mock("../../../../src/wrappers/SmartScrollView", () => {
  const RN = jest.requireActual("react-native") as typeof import("react-native");
  return { ScrollView: RN.ScrollView };
});
jest.mock("../../../../src/components/ui/TopBar", () => ({ TopBar: () => null }));
jest.mock("../../../../src/components/ui/ConfirmDialog", () => {
  const R = jest.requireActual("react") as typeof React;
  return { ConfirmDialog: (p: Record<string, unknown>) => R.createElement("mock-dialog", p) };
});
jest.mock("../../../../src/components/ui/Toast", () => ({ Toast: () => null }));
jest.mock("../../../../src/components/ui/Button", () => {
  const R = jest.requireActual("react") as typeof React;
  return { Button: (p: Record<string, unknown>) => R.createElement("mock-button", p) };
});

import { WorkspaceRouteContext } from "../../../../src/components/ui/hostShellContext";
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

const TOLD = "We'll tell your guests by email, text or in the app.";
const BASE =
  "2 buyers cover this date. Estimated refund liability $50.00. Cancelling hides the date from new buyers; refunds are not issued by this action.";

async function openDialog(status: Answer): Promise<{ description: unknown; renderer: Renderer; dialog: Node }> {
  mockCalls.length = 0;
  mockAnswers.length = 0;
  mockAnswers.push({ data: mockRows, error: null });
  mockStatus.answer = status;
  const renderer = await mount();
  const button = renderer.root.findAll((n) =>
    n.type === "mock-button" && n.props.testID === "issue-3281-cancel-date-d1"
  )[0]!;
  await TestRenderer.act(async () => {
    (button.props.onPress as () => void)();
  });
  for (let i = 0; i < 5; i += 1) await flush();
  const dialog = renderer.root.findAll((n) => n.type === "mock-dialog")[0]!;
  return { description: dialog.props.description, renderer, dialog };
}

describe("#4931 cancelling one date", () => {
  test("the server says guests are told: the dialog says so, and cancelling still works", async () => {
    const { description, renderer, dialog } = await openDialog({
      data: { live: false, audience: 0, last: null, cancelLive: true },
      error: null,
    });
    expect(description).toBe(`${BASE} ${TOLD}`);
    expect(mockCalls).toContainEqual(["business_event_buyer_notice_status", { p_event_id: EVENT }]);
    // issue #3281 (7e) — nothing is refetched until the date is really cancelled.
    expect(mockInvalidate).not.toHaveBeenCalled();
    await TestRenderer.act(async () => {
      (dialog.props.onConfirm as () => void)();
    });
    await flush();
    expect(mockCalls.at(-1)).toEqual([
      "business_cancel_event_date",
      expect.objectContaining({ p_event_date_id: "d1", p_preview: false }),
    ]);
    // Then the event page, Hub, Home and Door mode reload the cancelled date.
    expect(mockInvalidate.mock.calls.map(([arg]) => arg)).toEqual([
      { queryKey: ["business-events", "list"] },
      { queryKey: ["business-events", "detail", EVENT] },
    ]);
    await TestRenderer.act(async () => renderer.unmount());
  });

  test("off, failed, or a server that does not know yet: no promise, and the dialog still opens", async () => {
    for (
      const status of [
        { data: { live: true, audience: 9, last: null, cancelLive: false }, error: null },
        { data: { live: true, audience: 9, last: null }, error: null },
        { data: null, error: { message: "Could not find the function" } },
      ]
    ) {
      const { description, renderer } = await openDialog(status);
      expect(description).toBe(BASE);
      await TestRenderer.act(async () => renderer.unmount());
    }
  });
});
