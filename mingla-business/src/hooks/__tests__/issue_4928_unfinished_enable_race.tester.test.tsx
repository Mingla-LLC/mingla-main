import React from "react";
import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const invoke = jest.fn<(name: string, options: { body: Record<string, unknown> }) => Promise<unknown>>();
jest.mock("../../services/supabase", () => ({
  supabase: {
    functions: {
      invoke: (name: string, options: { body: Record<string, unknown> }) => invoke(name, options),
    },
  },
}));
jest.mock("../../analytics/webAnalytics", () => ({
  getStoredAdMatchData: () => ({
    fbp: null,
    fbc: null,
    scid: null,
    ttp: null,
    clientUserAgent: null,
    trackingOptOut: false,
  }),
  getStoredClickAttribution: () => ({ clickId: null }),
}));

import {
  useUnfinishedCheckoutSave,
  type UseUnfinishedCheckoutSave,
} from "../useUnfinishedCheckoutSave";
import { resetUnfinishedCheckoutEnabledCache } from "../../services/unfinishedCheckoutService";

type Tree = { unmount: () => void };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  create: (element: React.ReactElement) => Tree;
  act: (callback: () => Promise<void> | void) => Promise<void>;
};

const EVENT_ID = "11111111-1111-4111-8111-111111111111";
const TT = "22222222-2222-4222-8222-222222222222";
const KEY = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const LINES = [{ ticketTypeId: TT, quantity: 1 }];

const saveBodies = (): Record<string, unknown>[] =>
  invoke.mock.calls
    .map(([, options]) => options.body)
    .filter((body) => body.action === "save");

describe("#4928 P3-2 tester: fresh race angles", () => {
  let resolveEnabled: (on: boolean) => void = () => undefined;
  let tree: Tree | null = null;

  beforeEach(() => {
    jest.useFakeTimers();
    invoke.mockReset();
    resetUnfinishedCheckoutEnabledCache();
    invoke.mockImplementation((_name, options) => {
      if (options.body.action === "enabled") {
        return new Promise((resolve) => {
          resolveEnabled = (on) => resolve({ data: { enabled: on }, error: null });
        });
      }
      return Promise.resolve({
        data: { saved: true, id: KEY, resumeHint: false, adStart: { fire: false } },
        error: null,
      });
    });
  });

  afterEach(async () => {
    if (tree !== null) {
      const mounted = tree;
      await TestRenderer.act(async () => {
        mounted.unmount();
      });
      tree = null;
    }
    jest.useRealTimers();
  });

  const mount = async (initialEligible = true): Promise<{ api: () => UseUnfinishedCheckoutSave; setEligible: (on: boolean) => Promise<void> }> => {
    let latest: UseUnfinishedCheckoutSave | null = null;
    let setEligibleState: (on: boolean) => void = () => undefined;
    function Probe(): null {
      const [eligible, setEligible] = React.useState(initialEligible);
      setEligibleState = setEligible;
      latest = useUnfinishedCheckoutSave({
        eligible, eventId: EVENT_ID, unfinishedKey: KEY, eventDateId: null, eventDateIds: [],
        lines: LINES, phoneCountry: "NG",
      });
      return null;
    }
    await TestRenderer.act(async () => { tree = TestRenderer.create(<Probe />); });
    return {
      api: () => { if (latest === null) throw new Error("hook not rendered"); return latest; },
      setEligible: async (on) => { await TestRenderer.act(async () => { setEligibleState(on); }); },
    };
  };
  const settle = async (): Promise<void> => {
    await TestRenderer.act(async () => { await Promise.resolve(); });
    await TestRenderer.act(async () => { await jest.advanceTimersByTimeAsync(0); });
  };

  test("a valid email later made invalid before the read resolves is NOT saved (no stale value)", async () => {
    const { api } = await mount();
    await TestRenderer.act(async () => {
      api().change("email", "ada@guest.ng");
      api().change("email", null); // buyer kept typing: "ada@guest.ng.x@" is invalid
    });
    await TestRenderer.act(async () => { resolveEnabled(true); });
    await settle();
    await TestRenderer.act(async () => { await jest.advanceTimersByTimeAsync(10_000); });
    expect(saveBodies()).toHaveLength(0);
    expect(api().statuses.email).toBe("idle");
  });

  test("typed while the price is still loading (not yet eligible) is saved once eligible and on", async () => {
    const { api, setEligible } = await mount(false);
    await TestRenderer.act(async () => {
      api().change("name", "Tolu Harmattan");
      api().change("email", "tolu@guest.ng");
    });
    await setEligible(true);
    await TestRenderer.act(async () => { resolveEnabled(true); });
    await settle();
    const saves = saveBodies();
    expect(saves).toHaveLength(1);
    expect(saves[0]).toEqual(expect.objectContaining({ name: "Tolu Harmattan", email: "tolu@guest.ng" }));
    await TestRenderer.act(async () => { await jest.advanceTimersByTimeAsync(10_000); });
    expect(saveBodies()).toHaveLength(1);
  });

  test("a free cart (never eligible) never saves, even with valid fields and the switch on", async () => {
    const { api } = await mount(false);
    await TestRenderer.act(async () => { api().change("email", "free@guest.ng"); api().blur("email"); });
    await TestRenderer.act(async () => { await jest.advanceTimersByTimeAsync(10_000); });
    expect(invoke.mock.calls.filter(([, o]) => o.body.action === "save")).toHaveLength(0);
    expect(api().active).toBe(false);
  });

  test("unmount before the read resolves: nothing is saved afterwards", async () => {
    const { api } = await mount();
    await TestRenderer.act(async () => { api().change("email", "gone@guest.ng"); });
    const mounted = tree!; tree = null;
    await TestRenderer.act(async () => { mounted.unmount(); });
    await TestRenderer.act(async () => { resolveEnabled(true); });
    await TestRenderer.act(async () => { await jest.advanceTimersByTimeAsync(10_000); });
    expect(saveBodies()).toHaveLength(0);
  });
});
