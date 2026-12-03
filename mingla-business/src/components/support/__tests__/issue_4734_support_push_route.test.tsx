/**
 * #4734 fault 4 (a support push does not open the staff thread) — the route.
 *
 * A staff push opens /support/{id}?mode=staff. Until the staff check answers
 * that open shows a loader and NEVER the host thread (SC-13); a failed check
 * shows Retry and no thread (SC-14); a person who is not staff gets the host
 * view (SC-12); staff get staff mode (SC-11).
 *
 * FAILS ON REVERT: drop the resolving or error branch in app/support/[ticketId].tsx
 * (or make mode=staff trust the URL alone) and a test below fails.
 */
import React from "react";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const params: { ticketId?: string; mode?: string } = {};
const staffState = {
  isStaff: false, enabled: false, available: false, role: null as string | null,
  isLoading: false, isError: false, isResolving: false, refetch: jest.fn(),
};
const mounted: { staffMode?: boolean; ticketId?: string }[] = [];

jest.mock("expo-router", () => ({ useLocalSearchParams: () => params }));
jest.mock("../../../hooks/useSupportStaff", () => ({ useSupportStaff: () => staffState }));
jest.mock("../LazySupportScreens", () => ({
  LazySupportThread: (props: { staffMode?: boolean; ticketId?: string }) => {
    mounted.push({ staffMode: props.staffMode, ticketId: props.ticketId });
    return null;
  },
}));

/* eslint-disable @typescript-eslint/no-require-imports */
const TestRenderer = require("react-test-renderer") as {
  create: (node: React.ReactElement) => {
    root: { findAll: (predicate: (node: { props: Record<string, unknown> }) => boolean) => { props: Record<string, unknown> }[] };
    unmount: () => void;
  };
  act: (work: () => void | Promise<void>) => Promise<void>;
};
const Route = (require("../../../../app/support/[ticketId]") as typeof import("../../../../app/support/[ticketId]")).default;
/* eslint-enable @typescript-eslint/no-require-imports */

async function render(): Promise<ReturnType<typeof TestRenderer.create>> {
  let tree!: ReturnType<typeof TestRenderer.create>;
  await TestRenderer.act(async () => {
    tree = TestRenderer.create(<Route />);
  });
  return tree;
}
const byId = (tree: Awaited<ReturnType<typeof render>>, id: string) => tree.root.findAll((node) => node.props.testID === id);

beforeEach(() => {
  mounted.length = 0;
  params.ticketId = "tkt-1";
  params.mode = "staff";
  Object.assign(staffState, { isStaff: false, isLoading: false, isError: false, isResolving: false });
  staffState.refetch.mockReset();
});

describe("#4734 a staff push opens staff view, and never the host view while it is unsure", () => {
  test("SC-13: while the staff check is resolving, a loader shows and no thread mounts", async () => {
    staffState.isResolving = true;
    const tree = await render();
    expect(byId(tree, "support-route-staff-resolving").length).toBeGreaterThan(0);
    expect(mounted).toEqual([]);
  });

  test("SC-14: when the check fails, Retry shows, no thread mounts, and Retry re-runs the check", async () => {
    staffState.isError = true;
    const tree = await render();
    expect(mounted).toEqual([]);
    const retry = byId(tree, "support-route-staff-retry").find((node) => typeof node.props.onPress === "function");
    expect(retry).toBeDefined();
    await TestRenderer.act(async () => (retry!.props.onPress as () => void)());
    expect(staffState.refetch).toHaveBeenCalledTimes(1);
  });

  test("SC-11: staff get the staff thread", async () => {
    staffState.isStaff = true;
    await render();
    expect(mounted).toEqual([{ staffMode: true, ticketId: "tkt-1" }]);
  });

  test("SC-12: a person who is not staff gets the host view even with mode=staff in the link", async () => {
    await render();
    expect(mounted).toEqual([{ staffMode: false, ticketId: "tkt-1" }]);
  });

  test("a host push (no mode) opens the host view at once, without waiting on the staff check", async () => {
    params.mode = undefined;
    staffState.isResolving = true;
    await render();
    expect(mounted).toEqual([{ staffMode: false, ticketId: "tkt-1" }]);
  });
});
