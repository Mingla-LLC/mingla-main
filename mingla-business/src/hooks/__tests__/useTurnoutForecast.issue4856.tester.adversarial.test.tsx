/**
 * #4856 tester adversarial — offline flapping on the AUTO path (the implementor
 * suite covers the preview path and a single auto offline reading): repeated
 * offline readings, draft edits while offline and a fast offline→online→offline
 * flap must still spend the one auto check at most once, and "unknown" on the
 * auto path is online (H-1, H-2, H-4; I-4856-OFFLINE-NEVER-SPENDS).
 */
import React from "react";
import { beforeEach, describe, expect, jest, test } from "@jest/globals";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { buildDraftEvent, type DraftEvent } from "../../store/draftEventStore";
import type { TurnoutReport } from "../../types/growthTools";
import type { TurnoutInputSource } from "../../utils/turnoutInput";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockRunGrowthTool = jest.fn<
  (tool: string, brandId: string, input: Record<string, unknown>) => Promise<unknown>
>();
const mockCapture = jest.fn<(event: string, props?: Record<string, unknown>) => void>();
let mockNetwork: "online" | "offline" | "unknown" = "online";

jest.mock("react-native", () => {
  const actual = jest.requireActual("react-native") as Record<string, unknown>;
  return {
    ...actual,
    AccessibilityInfo: { announceForAccessibility: () => undefined },
  };
});
jest.mock("../../services/postHogService", () => ({
  postHogService: {
    capture: (event: string, props?: Record<string, unknown>) => mockCapture(event, props),
  },
}));
jest.mock("../../components/ui/useTurnoutNetworkState", () => ({
  useTurnoutNetworkState: () => mockNetwork,
}));
jest.mock("../../services/growthToolsService", () => {
  class GrowthToolsAppError extends Error {
    code: string;
    constructor(code: string) {
      super(code);
      this.code = code;
    }
  }
  return {
    GrowthToolsAppError,
    mintClientRef: () => "client-ref",
    readRunByClientRef: () => Promise.reject(new Error("unused")),
    runGrowthTool: (tool: string, brandId: string, input: Record<string, unknown>) =>
      mockRunGrowthTool(tool, brandId, input),
  };
});

import { GrowthToolsAppError } from "../../services/growthToolsService";
import {
  TURNOUT_AUTO_RUN_SETTLE_MS,
  useTurnoutForecast,
  type TurnoutForecastController,
} from "../useTurnoutForecast";

type Tree = { update: (node: React.ReactElement) => void; unmount: () => void };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { act, create } = require("react-test-renderer") as {
  act: (work: () => void | Promise<void>) => Promise<void>;
  create: (node: React.ReactElement) => Tree;
};

const day = (offset: number): string => {
  const value = new Date();
  value.setHours(12, 0, 0, 0);
  value.setDate(value.getDate() + offset);
  return value.toISOString().slice(0, 10);
};

const draft = (rsvpCapacity: number | null): DraftEvent => ({
  ...buildDraftEvent("brand-1", "draft-1", "2026-09-01T00:00:00.000Z"),
  name: "Harmattan Club social",
  partyTypes: ["networking-event"],
  city: "Lagos",
  venueName: "Harmattan Club",
  date: day(11),
  doorsOpen: "19:00",
  currency: "NGN",
  isRsvp: true,
  rsvpCapacity,
});

const source = (capacity: number | null): TurnoutInputSource => ({
  kind: "rsvp",
  draft: draft(capacity),
  brandDefaultCurrency: "NGN",
});

const report = (): TurnoutReport =>
  ({
    forecast: { expected_low: 30, expected_high: 45, unit: "signups", capacity: null, confidence: "low", basis: "benchmark" },
    meta: { research_source: "grounded", generated_at: new Date().toISOString() },
  }) as unknown as TurnoutReport;

let latest: TurnoutForecastController | null = null;
const Probe: React.FC<{ s: TurnoutInputSource; preview: boolean }> = ({ s, preview }) => {
  latest = useTurnoutForecast({
    brandId: "brand-1",
    source: s,
    wizard: "rsvp",
    surface: "preview",
    previewActive: preview,
  });
  return null;
};

const qc = (): QueryClient => new QueryClient({ defaultOptions: { queries: { retry: false } } });
const view = (client: QueryClient, s: TurnoutInputSource, preview: boolean): React.ReactElement => (
  <QueryClientProvider client={client}>
    <Probe s={s} preview={preview} />
  </QueryClientProvider>
);
const flush = async (): Promise<void> => {
  for (let i = 0; i < 8; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
};
const events = (name: string) => mockCapture.mock.calls.filter(([e]) => e === name);

describe("#4856 tester: auto-path offline flapping", () => {
  beforeEach(() => {
    latest = null;
    mockNetwork = "online";
    mockCapture.mockReset();
    mockRunGrowthTool.mockReset();
    mockRunGrowthTool.mockImplementation(async () => ({ runId: "r1", report: report(), cached: false }));
  });

  test("offline across several settles and draft edits never spends; reconnect runs once; later flaps never run again", async () => {
    jest.useFakeTimers();
    try {
      mockNetwork = "offline";
      const client = qc();
      let tree: Tree | null = null;
      await act(async () => {
        tree = create(view(client, source(40), false));
      });
      for (const cap of [41, 42, 43]) {
        await act(async () => tree!.update(view(client, source(cap), false)));
        await act(async () => {
          jest.advanceTimersByTime(TURNOUT_AUTO_RUN_SETTLE_MS + 10);
        });
      }
      expect(mockRunGrowthTool).not.toHaveBeenCalled();
      expect(latest?.state).toBe("offline");
      expect(latest?.gateState()).toBe("offline");

      mockNetwork = "online";
      await act(async () => tree!.update(view(client, source(43), false)));
      await flush();
      expect(mockRunGrowthTool).toHaveBeenCalledTimes(1);
      expect(events("intel_run_retried")).toHaveLength(1);

      for (let i = 0; i < 3; i += 1) {
        mockNetwork = "offline";
        await act(async () => tree!.update(view(client, source(43), false)));
        mockNetwork = "online";
        await act(async () => tree!.update(view(client, source(43), false)));
        await act(async () => {
          jest.advanceTimersByTime(TURNOUT_AUTO_RUN_SETTLE_MS + 10);
        });
        await flush();
      }
      expect(mockRunGrowthTool).toHaveBeenCalledTimes(1);
      expect(latest?.state).not.toBe("running");
      await act(async () => tree!.unmount());
    } finally {
      jest.useRealTimers();
    }
  });

  test("an unknown network on the auto path is online: the one auto check runs, nothing is skipped", async () => {
    jest.useFakeTimers();
    try {
      mockNetwork = "unknown";
      const client = qc();
      let tree: Tree | null = null;
      await act(async () => {
        tree = create(view(client, source(40), false));
      });
      expect(latest?.state).toBe("ready");
      await act(async () => {
        jest.advanceTimersByTime(TURNOUT_AUTO_RUN_SETTLE_MS + 10);
      });
      await flush();
      expect(mockRunGrowthTool).toHaveBeenCalledTimes(1);
      expect(events("intel_run_skipped")).toHaveLength(0);
      await act(async () => tree!.unmount());
    } finally {
      jest.useRealTimers();
    }
  });
});
