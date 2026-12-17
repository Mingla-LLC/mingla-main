/**
 * #4928 S1 rework (tester P3-2) — fields typed before the switch read resolves are saved once it
 * resolves on, without the buyer editing them again.
 *
 * FAILS-ON-REVERT: remove `controller.prime(...)` from useUnfinishedCheckoutSave and the first
 * test sees no save after the switch resolves.
 */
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

describe("#4928 P3-2: typing before the switch read resolves", () => {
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

  const mount = async (): Promise<{ api: () => UseUnfinishedCheckoutSave }> => {
    let latest: UseUnfinishedCheckoutSave | null = null;
    function Probe(): null {
      latest = useUnfinishedCheckoutSave({
        eligible: true,
        eventId: EVENT_ID,
        unfinishedKey: KEY,
        eventDateId: null,
        eventDateIds: [],
        lines: LINES,
        phoneCountry: "NG",
      });
      return null;
    }
    await TestRenderer.act(async () => {
      tree = TestRenderer.create(<Probe />);
    });
    return {
      api: () => {
        if (latest === null) throw new Error("hook not rendered");
        return latest;
      },
    };
  };

  test("valid fields typed while the read is in flight are saved once when it resolves on", async () => {
    const { api } = await mount();
    expect(api().active).toBe(false);
    await TestRenderer.act(async () => {
      api().change("name", "Ada Lovelace");
      api().change("email", "ada@guest.ng");
      api().change("phone", null); // half-typed: never sent
      api().blur("email");
    });
    expect(saveBodies()).toHaveLength(0);

    await TestRenderer.act(async () => {
      resolveEnabled(true);
      await Promise.resolve();
    });
    await TestRenderer.act(async () => {
      await jest.advanceTimersByTimeAsync(0);
    });

    expect(api().active).toBe(true);
    const saves = saveBodies();
    expect(saves).toHaveLength(1);
    expect(saves[0]).toEqual(expect.objectContaining({
      eventId: EVENT_ID,
      unfinishedKey: KEY,
      name: "Ada Lovelace",
      email: "ada@guest.ng",
    }));
    expect(saves[0]).not.toHaveProperty("phone");
    expect(api().statuses).toEqual({ name: "saved", email: "saved", phone: "idle" });

    // Nothing more is sent until a field changes.
    await TestRenderer.act(async () => {
      await jest.advanceTimersByTimeAsync(10_000);
    });
    expect(saveBodies()).toHaveLength(1);
  });

  test("the switch resolving off saves nothing", async () => {
    const { api } = await mount();
    await TestRenderer.act(async () => {
      api().change("email", "ada@guest.ng");
      resolveEnabled(false);
      await Promise.resolve();
    });
    await TestRenderer.act(async () => {
      await jest.advanceTimersByTimeAsync(10_000);
    });
    expect(api().active).toBe(false);
    expect(saveBodies()).toHaveLength(0);
  });

  test("nothing typed before the read: nothing is sent when it resolves on", async () => {
    const { api } = await mount();
    await TestRenderer.act(async () => {
      resolveEnabled(true);
      await Promise.resolve();
    });
    await TestRenderer.act(async () => {
      await jest.advanceTimersByTimeAsync(10_000);
    });
    expect(api().active).toBe(true);
    expect(saveBodies()).toHaveLength(0);
  });
});
