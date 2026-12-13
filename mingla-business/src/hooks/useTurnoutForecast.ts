/**
 * Issue #1008 — metered, imperative turnout forecast state machine.
 *
 * #4856 invariants (declared beside their test,
 * hooks/__tests__/useTurnoutForecast.issue4856.test.ts):
 *   I-4856-OFFLINE-NEVER-SPENDS — the network is checked BEFORE the auto or
 *     preview budget is spent; an offline reading keeps the budget and retries
 *     once when the connection returns.
 *   I-4856-NO-IDLE-SPINNER — "ready" means eligible with nothing in flight; the
 *     hook reports "running" only between intel_run_started and its outcome.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AccessibilityInfo, Platform } from "react-native";

import { postHogService } from "../services/postHogService";
import {
  GrowthToolsAppError,
  mintClientRef,
  readRunByClientRef,
  runGrowthTool,
  type GrowthToolRunResult,
} from "../services/growthToolsService";
import type { TurnoutReport } from "../types/growthTools";
import {
  buildTurnoutInput,
  turnoutInputHash,
  turnoutInputKey,
  turnoutMaterialKey,
  TurnoutRunBudget,
  type TurnoutBlockReason,
  type TurnoutEngineInput,
  type TurnoutInputSource,
} from "../utils/turnoutInput";
import type { TurnoutGateAnalyticsState } from "../utils/turnoutGateAnalytics";
import { useTurnoutNetworkState } from "../components/ui/useTurnoutNetworkState";
import { growthToolsKeys } from "./growthToolsKeys";

export type TurnoutRunTrigger = "auto" | "gate" | "update";
export type TurnoutForecastState =
  | "idle"
  /** #4856 H-3: eligible, nothing in flight (never rendered as progress). */
  | "ready"
  | "running"
  | "result"
  | "stale"
  | "error-hidden"
  | "rate_limited"
  | "offline"
  /** #4856: an open-ended run reached a server that still requires capacity. */
  | "unsupported";
export type TurnoutWizard = "event" | "rsvp" | "experience";
export type TurnoutGateState = TurnoutGateAnalyticsState;
export type TurnoutAnalyticsProps = Record<
  string,
  string | number | boolean | null | undefined
>;

export type TurnoutSurface =
  "when" | "where" | "tickets" | "rsvp_setup" | "preview" | "experience_cover";

export interface TurnoutCachedResult extends GrowthToolRunResult<TurnoutReport> {
  inputKey: string;
  inputHash: string;
  materialKey: string;
  trigger: TurnoutRunTrigger;
}

export interface UseTurnoutForecastArgs {
  brandId: string;
  source: TurnoutInputSource;
  wizard: TurnoutWizard;
  surface: TurnoutSurface;
  previewActive: boolean;
  /** #1742 Experience prewarms only at Cover/publish; no ambient auto spend. */
  autoRunEnabled?: boolean;
}

export interface TurnoutForecastController {
  state: TurnoutForecastState;
  report: TurnoutReport | null;
  result: TurnoutCachedResult | null;
  blockReason: TurnoutBlockReason | null;
  input: TurnoutEngineInput | null;
  inputKey: string | null;
  inputHash: string | null;
  run: (trigger: TurnoutRunTrigger) => Promise<void>;
  trackReportOpened: (door?: "ambient" | "gate") => void;
  updateFailureCount: number;
  gateFailureCount: number;
  fresh: boolean;
  gateState: () => TurnoutGateState;
  gateAnalyticsProps: () => TurnoutAnalyticsProps;
  cancelPending: () => void;
}

const FRESH_WINDOW_MS = 24 * 60 * 60 * 1_000;
/**
 * How long the forecast inputs must stay unchanged before the one metered
 * automatic run spends. A host stepping Max guests from 1 up to 80, or typing a
 * capacity, passes through every value on the way; running on the first of them
 * produced a band for a number nobody chose ("1–1 of 1"), then a STALE card that
 * needed a manual "Update forecast". Each input change restarts the wait.
 */
export const TURNOUT_AUTO_RUN_SETTLE_MS = 2_000;
const RESUME_POLL_MS = 5_000;
const RESUME_DEADLINE_MS = 130_000;

export const isTurnoutResultFresh = (
  result: TurnoutCachedResult,
  key: string,
  now = Date.now(),
): boolean => {
  const generatedAt = result.report.meta?.generated_at;
  if (result.inputKey !== key || generatedAt === undefined) return false;
  const timestamp = Date.parse(generatedAt);
  return Number.isFinite(timestamp) && now - timestamp <= FRESH_WINDOW_MS;
};

const wait = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

const resumeSubjectlessRun = async (
  brandId: string,
  clientRef: string,
  original: GrowthToolsAppError,
): Promise<GrowthToolRunResult<TurnoutReport>> => {
  const deadline = Date.now() + RESUME_DEADLINE_MS;
  while (Date.now() < deadline) {
    await wait(RESUME_POLL_MS);
    try {
      const read = await readRunByClientRef<TurnoutReport>(brandId, clientRef);
      if (read.status === "report_ready") {
        return {
          runId: read.runId,
          report: read.report,
          cached: false,
        };
      }
      if (read.status === "failed") {
        throw new GrowthToolsAppError("generation_failed", {
          reason: read.reason,
        });
      }
    } catch (error) {
      if (
        error instanceof GrowthToolsAppError &&
        error.code !== "network" &&
        error.code !== "not_found"
      ) {
        throw error;
      }
      console.error("[#1008] turnout resume poll failed", error);
    }
  }
  throw original;
};

export const useTurnoutForecast = (
  args: UseTurnoutForecastArgs,
): TurnoutForecastController => {
  const queryClient = useQueryClient();
  const network = useTurnoutNetworkState();
  // H-4: unknown is not offline.
  const online = network !== "offline";
  const built = useMemo(() => buildTurnoutInput(args.source), [args.source]);
  const input = built.ok ? built.input : null;
  const inputKey = useMemo(
    () => (input === null ? null : turnoutInputKey(input)),
    [input],
  );
  const inputHash = useMemo(
    () => (input === null ? null : turnoutInputHash(input)),
    [input],
  );
  const materialKey = useMemo(
    () => (input === null ? null : turnoutMaterialKey(input)),
    [input],
  );
  // The query is observation-only. Runs are always imperative and metered;
  // mounting or changing an input key can never ask React Query to fetch.
  useQuery<TurnoutCachedResult>({
    queryKey: growthToolsKeys.run(
      args.brandId,
      "events",
      inputKey ?? "ineligible",
    ),
    enabled: false,
    queryFn: async () => {
      throw new Error(
        "Turnout forecast queries run through the metered imperative path.",
      );
    },
  });
  const [state, setState] = useState<TurnoutForecastState>(
    built.ok ? "ready" : "idle",
  );
  const [result, setResult] = useState<TurnoutCachedResult | null>(null);
  const [updateFailureCount, setUpdateFailureCount] = useState(0);
  const [gateFailureCount, setGateFailureCount] = useState(0);
  const runBudget = useRef(new TurnoutRunBudget());
  const latestAttempt = useRef(0);
  const followedResultRef = useRef<string | null>(null);
  /** H-2: the run an offline reading held back, re-issued once on reconnect. */
  const pendingRetry = useRef<{
    trigger: TurnoutRunTrigger;
    budget: "auto" | "preview" | null;
  } | null>(null);

  const analyticsProps = useCallback(
    (trigger: TurnoutRunTrigger, completed?: TurnoutCachedResult) => {
      const forecast = completed?.report.forecast ?? null;
      return {
        tool: "events",
        wizard: args.wizard,
        surface: args.surface,
        platform: Platform.OS,
        trigger,
        input_hash: inputHash,
        band_low: forecast?.total_low ?? forecast?.expected_low ?? null,
        band_high: forecast?.total_high ?? forecast?.expected_high ?? null,
        capacity: forecast?.capacity ?? input?.capacity ?? null,
        confidence: forecast?.confidence ?? null,
        research_source: completed?.report.meta?.research_source ?? null,
        cached: completed?.cached ?? false,
        // #4856 Spec Amendment 2 analytics (replace estimate_used).
        basis:
          completed === undefined
            ? null
            : (forecast?.basis ??
              (completed.report.forecast_status === "insufficient_data"
                ? "insufficient"
                : null)),
        unit: forecast?.unit ?? null,
        capacity_present: input?.capacity !== undefined,
        capacity_outlook: forecast?.capacity_outlook ?? null,
        history_n: forecast?.history?.n ?? null,
      };
    },
    [args.surface, args.wizard, input?.capacity, inputHash],
  );

  const run = useCallback(
    async (trigger: TurnoutRunTrigger): Promise<void> => {
      if (
        input === null ||
        inputKey === null ||
        inputHash === null ||
        materialKey === null
      ) {
        return;
      }
      if (!online) {
        // H-1: nothing is spent; H-2 re-issues this run on reconnect.
        pendingRetry.current = { trigger, budget: null };
        setState("offline");
        postHogService.capture("intel_run_skipped", {
          ...analyticsProps(trigger),
          reason: "offline",
        });
        return;
      }
      const attempt = latestAttempt.current + 1;
      latestAttempt.current = attempt;
      setState("running");
      postHogService.capture("intel_run_started", analyticsProps(trigger));
      try {
        const cached = queryClient.getQueryData<TurnoutCachedResult>(
          growthToolsKeys.run(args.brandId, "events", inputKey),
        );
        const outcome =
          cached !== undefined &&
          trigger !== "update" &&
          isTurnoutResultFresh(cached, inputKey)
            ? cached
            : await queryClient.fetchQuery<TurnoutCachedResult>({
                queryKey: growthToolsKeys.run(args.brandId, "events", inputKey),
                staleTime: trigger === "update" ? 0 : Infinity,
                gcTime: 60 * 60 * 1_000,
                queryFn: async () => {
                  const clientRef = mintClientRef();
                  let response: GrowthToolRunResult<TurnoutReport>;
                  try {
                    response = await runGrowthTool<TurnoutReport>(
                      "events",
                      args.brandId,
                      input,
                      { clientRef },
                    );
                  } catch (error) {
                    if (
                      error instanceof GrowthToolsAppError &&
                      error.code === "network"
                    ) {
                      response = await resumeSubjectlessRun(
                        args.brandId,
                        clientRef,
                        error,
                      );
                    } else {
                      throw error;
                    }
                  }
                  return {
                    ...response,
                    inputKey,
                    inputHash,
                    materialKey,
                    trigger,
                  };
                },
              });
        if (attempt < latestAttempt.current) return;
        setResult(outcome);
        setState("result");
        setUpdateFailureCount(0);
        setGateFailureCount(0);
        postHogService.capture(
          "intel_run_completed",
          analyticsProps(trigger, outcome),
        );
        postHogService.capture(
          "intel_card_shown",
          analyticsProps(trigger, outcome),
        );
        const low = outcome.report.forecast?.total_low;
        const high = outcome.report.forecast?.total_high;
        const capacity = outcome.report.forecast?.capacity;
        const expectedLow = outcome.report.forecast?.expected_low;
        const expectedHigh = outcome.report.forecast?.expected_high;
        if (
          typeof low === "number" &&
          typeof high === "number" &&
          typeof capacity === "number"
        ) {
          AccessibilityInfo.announceForAccessibility(
            `Forecast ready: ${low} to ${high} of ${capacity} expected.`,
          );
        } else if (
          typeof expectedLow === "number" &&
          typeof expectedHigh === "number"
        ) {
          AccessibilityInfo.announceForAccessibility(
            `Turnout ready: about ${expectedLow} to ${expectedHigh}.`,
          );
        }
      } catch (error) {
        if (attempt < latestAttempt.current) return;
        const typed =
          error instanceof GrowthToolsAppError
            ? error
            : new GrowthToolsAppError("server", { reason: String(error) });
        // #4856 rollout: a new client's open-ended run on a server that still
        // requires capacity is a 400 before any row is inserted (no check spent).
        if (typed.code === "validation" && input.capacity === undefined) {
          setState("unsupported");
          postHogService.capture("intel_run_unsupported", analyticsProps(trigger));
          return;
        }
        postHogService.capture("intel_run_failed", {
          ...analyticsProps(trigger),
          code: typed.code,
        });
        if (typed.code === "rate_limited") {
          setState("rate_limited");
          return;
        }
        if (trigger === "gate") setGateFailureCount((count) => count + 1);
        if (trigger === "update") {
          setUpdateFailureCount((count) => {
            const next = count + 1;
            if (next >= 2) setState("error-hidden");
            return next;
          });
          setState("error-hidden");
          return;
        }
        setState("error-hidden");
      }
    },
    [
      analyticsProps,
      args.brandId,
      input,
      inputHash,
      inputKey,
      materialKey,
      online,
      queryClient,
    ],
  );

  // I-PROPOSED-1008-TURNOUT-AUTO-RUN-METERED: set the ref BEFORE issuing
  // the request so StrictMode/effect replays cannot spend twice.
  // The auto run waits for the inputs to SETTLE (TURNOUT_AUTO_RUN_SETTLE_MS).
  // The wait is keyed on `inputKey` — the input's content — not on `run`,
  // whose identity changes on every wizard render (the source is built inline),
  // so unrelated re-renders cannot keep postponing it.
  const runRef = useRef(run);
  const onlineRef = useRef(online);
  const analyticsRef = useRef(analyticsProps);
  useEffect(() => {
    runRef.current = run;
    onlineRef.current = online;
    analyticsRef.current = analyticsProps;
  }, [analyticsProps, online, run]);
  useEffect(() => {
    if (!built.ok) {
      setState("idle");
      return;
    }
    // H-3: a draft that just became eligible is "ready", not a spinner.
    setState((current) => (current === "idle" ? "ready" : current));
    if (!(args.autoRunEnabled ?? true) || args.previewActive) return;
    const timer = setTimeout(() => {
      // H-1: check the network BEFORE spending the one auto run.
      if (!onlineRef.current && runBudget.current.canSpendAuto()) {
        pendingRetry.current = { trigger: "auto", budget: "auto" };
        setState("offline");
        postHogService.capture("intel_run_skipped", {
          ...analyticsRef.current("auto"),
          reason: "offline",
        });
        return;
      }
      if (runBudget.current.spendAuto()) {
        void runRef.current("auto");
      }
    }, TURNOUT_AUTO_RUN_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [args.autoRunEnabled, args.previewActive, built.ok, inputKey]);

  useEffect(() => {
    if (inputKey === null || materialKey === null || result === null) return;
    if (updateFailureCount > 0) return;
    if (result.inputKey === inputKey) {
      if (state !== "running") setState("result");
      return;
    }
    if (result.materialKey !== materialKey) {
      setState("stale");
      if (followedResultRef.current !== result.runId) {
        followedResultRef.current = result.runId;
        postHogService.capture(
          "intel_reco_followed",
          analyticsProps(result.trigger, result),
        );
      }
    }
  }, [
    analyticsProps,
    inputKey,
    materialKey,
    result,
    state,
    updateFailureCount,
  ]);

  // Preview owns the sanctioned gate refresh. A fresh key is free; each
  // changed key is attempted at most once per provider session.
  useEffect(() => {
    if (!args.previewActive || inputKey === null) return;
    const cached = queryClient.getQueryData<TurnoutCachedResult>(
      growthToolsKeys.run(args.brandId, "events", inputKey),
    );
    if (cached !== undefined && isTurnoutResultFresh(cached, inputKey)) {
      setResult(cached);
      setState("result");
      return;
    }
    // H-1: an offline reading keeps the preview budget for this key.
    if (!online) {
      if (!runBudget.current.canSpendPreview(inputKey)) return;
      pendingRetry.current = { trigger: "gate", budget: "preview" };
      setState("offline");
      postHogService.capture("intel_run_skipped", {
        ...analyticsRef.current("gate"),
        reason: "offline",
      });
      return;
    }
    if (runBudget.current.spendPreview(inputKey)) {
      void runRef.current("gate");
    }
  }, [args.brandId, args.previewActive, inputKey, online, queryClient]);

  // H-2: when the connection returns, re-issue the held-back run ONCE, through
  // the same budget (it was never spent while offline).
  useEffect(() => {
    if (!online || state !== "offline") return;
    const pending = pendingRetry.current;
    if (pending === null) {
      setState(built.ok ? "ready" : "idle");
      return;
    }
    pendingRetry.current = null;
    if (pending.budget === "auto" && !runBudget.current.spendAuto()) {
      setState("ready");
      return;
    }
    if (pending.budget === "preview") {
      // The preview effect above re-runs on `online`; it owns this key's spend.
      postHogService.capture("intel_run_retried", {
        ...analyticsRef.current(pending.trigger),
        after: "reconnect",
      });
      return;
    }
    postHogService.capture("intel_run_retried", {
      ...analyticsRef.current(pending.trigger),
      after: "reconnect",
    });
    void runRef.current(pending.trigger);
  }, [built.ok, online, state]);

  const trackReportOpened = useCallback(
    (door: "ambient" | "gate" = "ambient"): void => {
    if (result === null) return;
      postHogService.capture("intel_report_opened", {
        ...analyticsProps(result.trigger, result),
        door,
      });
    },
    [analyticsProps, result],
    );

  const gateState = useCallback((): TurnoutGateState => {
    if (!built.ok) return "blocked";
    if (state === "running") return "running";
    if (state === "rate_limited") return "rate_limited";
    if (state === "offline") return "offline";
    if (state === "unsupported") return "unsupported";
    if (state === "error-hidden") return "failed";
    if (state === "ready" && result === null) return "ready";
    if (result !== null && inputKey !== null && isTurnoutResultFresh(result, inputKey)) {
      return "fresh";
    }
    return "ran";
  }, [built.ok, inputKey, result, state]);

  const gateAnalyticsProps = useCallback(
    (): TurnoutAnalyticsProps => ({
      ...analyticsProps(result?.trigger ?? "gate", result ?? undefined),
      gate_state: gateState(),
    }),
    [analyticsProps, gateState, result],
  );

  const cancelPending = useCallback((): void => {
    latestAttempt.current += 1;
  }, []);

  return {
    state,
    report: result?.report ?? null,
    result,
    blockReason: built.ok ? null : built.reason,
    input,
    inputKey,
    inputHash,
    run,
    trackReportOpened,
    updateFailureCount,
    gateFailureCount,
    fresh:
      result !== null && inputKey !== null
        ? isTurnoutResultFresh(result, inputKey)
        : false,
    gateState,
    gateAnalyticsProps,
    cancelPending,
  };
};
