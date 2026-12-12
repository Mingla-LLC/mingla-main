// MINGLA-INVARIANT: I-4856-OFFLINE-NEVER-SPENDS | issue #4856 | the network is checked before the auto or preview budget is spent; an offline reading retries once on reconnect
// MINGLA-INVARIANT: I-4856-NO-IDLE-SPINNER | issue #4856 | with nothing in flight the hook reports ready; running exists only between intel_run_started and its outcome
/**
 * #4856 — offline never spends, retry on reconnect, unknown is not offline,
 * no idle spinner, and the new-client/old-server rollout path.
 *
 * Invariants (declared here, beside their enforcing test):
 *   I-4856-OFFLINE-NEVER-SPENDS — the network is checked before the auto or
 *     preview budget is spent; an offline reading retries ONCE on reconnect.
 *   I-4856-NO-IDLE-SPINNER — with nothing in flight the hook reports "ready";
 *     "running" exists only between intel_run_started and its outcome.
 * Preserves I-PROPOSED-1008-TURNOUT-AUTO-RUN-METERED (no extra spends).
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

describe("#4856 turnout hook", () => {
  beforeEach(() => {
    latest = null;
    mockNetwork = "online";
    mockCapture.mockReset();
    mockRunGrowthTool.mockReset();
    mockRunGrowthTool.mockImplementation(async () => ({ runId: "r1", report: report(), cached: false }));
  });

  test("offline at review never spends, and reconnect runs exactly one check", async () => {
    mockNetwork = "offline";
    const client = qc();
    let tree: Tree | null = null;
    await act(async () => {
      tree = create(view(client, source(null), true));
    });
    await flush();
    expect(mockRunGrowthTool).not.toHaveBeenCalled();
    expect(latest?.state).toBe("offline");
    expect(events("intel_run_skipped")[0]?.[1]).toMatchObject({ reason: "offline" });

    // Flap: still offline on a re-render — still nothing spent.
    await act(async () => tree!.update(view(client, source(null), true)));
    await flush();
    expect(mockRunGrowthTool).not.toHaveBeenCalled();

    mockNetwork = "online";
    await act(async () => tree!.update(view(client, source(null), true)));
    await flush();
    expect(mockRunGrowthTool).toHaveBeenCalledTimes(1);
    expect(events("intel_run_retried")).toHaveLength(1);
    expect(events("intel_run_retried")[0]?.[1]).toMatchObject({ after: "reconnect" });
    expect(latest?.state).toBe("result");

    // Another flap after the result never spends again for the same key.
    mockNetwork = "offline";
    await act(async () => tree!.update(view(client, source(null), true)));
    mockNetwork = "online";
    await act(async () => tree!.update(view(client, source(null), true)));
    await flush();
    expect(mockRunGrowthTool).toHaveBeenCalledTimes(1);
    await act(async () => tree!.unmount());
  });

  test("offline when the auto run settles keeps the auto budget and retries once", async () => {
    jest.useFakeTimers();
    try {
      mockNetwork = "offline";
      const client = qc();
      let tree: Tree | null = null;
      await act(async () => {
        tree = create(view(client, source(40), false));
      });
      await act(async () => {
        jest.advanceTimersByTime(TURNOUT_AUTO_RUN_SETTLE_MS + 10);
      });
      expect(mockRunGrowthTool).not.toHaveBeenCalled();
      expect(latest?.state).toBe("offline");
      mockNetwork = "online";
      await act(async () => tree!.update(view(client, source(40), false)));
      await flush();
      expect(mockRunGrowthTool).toHaveBeenCalledTimes(1);
      await act(async () => tree!.unmount());
    } finally {
      jest.useRealTimers();
    }
  });

  test("an unknown network is not offline: the review run starts", async () => {
    mockNetwork = "unknown";
    const client = qc();
    await act(async () => {
      create(view(client, source(null), true));
    });
    await flush();
    expect(mockRunGrowthTool).toHaveBeenCalledTimes(1);
  });

  test("nothing in flight is 'ready', never 'running'", async () => {
    const client = qc();
    await act(async () => {
      create(view(client, source(40), false));
    });
    expect(latest?.state).toBe("ready");
    expect(latest?.gateState()).toBe("ready");
  });

  test("an open-ended RSVP sends offering_type and no capacity; an old server's 400 is 'unsupported'", async () => {
    mockRunGrowthTool.mockImplementation(async () => {
      throw new (GrowthToolsAppError as unknown as new (code: string) => Error)("validation");
    });
    const client = qc();
    await act(async () => {
      create(view(client, source(null), true));
    });
    await flush();
    const sent = mockRunGrowthTool.mock.calls[0]?.[2] ?? {};
    expect(sent.offering_type).toBe("rsvp");
    expect("capacity" in sent).toBe(false);
    expect(latest?.state).toBe("unsupported");
    expect(events("intel_run_unsupported")).toHaveLength(1);
    expect(events("intel_run_failed")).toHaveLength(0);
  });
});
