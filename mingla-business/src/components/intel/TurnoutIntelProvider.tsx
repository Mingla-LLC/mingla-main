import React, {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import type { TurnoutInputSource } from "../../utils/turnoutInput";
import type {
  TurnoutForecastController,
  TurnoutSurface,
  TurnoutWizard,
} from "../../hooks/useTurnoutForecast";
import {
  TurnoutIntelContext,
  type TurnoutIntelContextValue,
  TurnoutGateSessionClaims,
  type TurnoutIntelSessionController,
} from "./TurnoutIntelContext";

export { useTurnoutIntel } from "./TurnoutIntelContext";

const LazyIntelReportSheet = React.lazy(async () => {
  const module = await import("./IntelReportSheet");
  return { default: module.IntelReportSheet };
});

// Keep React Query, network-state, and growth-tool services out of every
// wizard's boot graph. Children stay interactive while this ambient observer
// initializes beside them.
const LazyTurnoutIntelObserver = React.lazy(
  () => import("./TurnoutIntelObserver"),
);

export interface TurnoutIntelProviderProps {
  children: React.ReactNode;
  source: TurnoutInputSource;
  brandId: string;
  wizard: TurnoutWizard;
  surface: TurnoutSurface;
  previewActive: boolean;
  keyboardVisible: boolean;
  autoRunEnabled?: boolean;
  controllerRef?: React.MutableRefObject<TurnoutForecastController | null>;
  sessionRef?: React.MutableRefObject<TurnoutIntelSessionController | null>;
  navigateTo?: (
    step: number,
    focus: "name" | "date" | "city" | "price" | "capacity",
  ) => void;
}

export type TurnoutIntelRuntimeProps = Omit<
  TurnoutIntelProviderProps,
  "children"
> & {
  onValue: (value: TurnoutIntelContextValue | null) => void;
};

export const TurnoutIntelRuntime: React.FC<TurnoutIntelRuntimeProps> = ({
  source,
  brandId,
  wizard,
  surface,
  previewActive,
  keyboardVisible,
  autoRunEnabled,
  controllerRef,
  sessionRef,
  navigateTo,
  onValue,
}) => {
  const [controller, setController] =
    useState<TurnoutForecastController | null>(null);
  // R-6 — freeze the card's displayed state while the keyboard is visible.
  // Network truth may finish in the background, but it is painted only after
  // dismissal so a focused field never moves under the user's fingers.
  // #4856 P-2: never on the review step (`previewActive`) — it has no field to
  // protect, and a stuck keyboard flag there froze the card on its spinner.
  const freeze = keyboardVisible && !previewActive;
  const displayedController = useRef<TurnoutForecastController | null>(
    controller,
  );
  if (!freeze && controller !== null) {
    displayedController.current = controller;
  }
  const display = freeze ? displayedController.current : controller;
  const [reportOpen, setReportOpen] = useState(false);
  const [focusHint, setFocusHint] = useState<
    "name" | "date" | "city" | "price" | "capacity" | null
  >(null);
  const [reportContext, setReportContext] = useState<string | undefined>();
  // #4856 Spec Amendment 2: hosts are never asked for a headcount — Ari works
  // out expected turnout itself, so there is no estimate state here.
  const gateClaims = useRef(new TurnoutGateSessionClaims());
  const claimGate = useCallback(
    (inputKey: string): "claimed" | "active" | "seen" => {
      return gateClaims.current.claim(inputKey);
    },
    [],
  );
  const dismissGate = useCallback((inputKey: string): void => {
    gateClaims.current.dismiss(inputKey);
  }, []);
  const sessionHonesty = useMemo((): string | null => {
    if (controller?.input?.date === undefined) return null;
    if (source.kind === "experience") {
      return source.when.whenMode === "single"
        ? null
        : `Modeled for your next session — ${controller.input.date}`;
    }
    return source.draft.whenMode === "single"
      ? null
      : `Modeled for your next date — ${controller.input.date}`;
  }, [controller?.input?.date, source]);
  if (controllerRef !== undefined) controllerRef.current = controller;
  if (sessionRef !== undefined) {
    sessionRef.current = {
      claimGate,
      dismissGate,
    };
  }
  const value = useMemo<TurnoutIntelContextValue | null>(
    () =>
      display === null || controller === null
        ? null
        : ({
            ...display,
            wizard,
            navigateTo:
              navigateTo === undefined
                ? undefined
                : (step, focus) => {
                    setFocusHint(focus);
                    navigateTo(step, focus);
                  },
            focusHint,
            consumeFocusHint: (focus) => {
              if (focusHint !== focus) return false;
              setFocusHint(null);
              return true;
            },
            sessionHonesty,
            run: controller.run,
            openReport: (contextLabel?: string, door = "ambient") => {
              controller.trackReportOpened(door);
              setReportContext(contextLabel);
              setReportOpen(true);
            },
          } satisfies TurnoutIntelContextValue),
    [
      controller,
      display,
      focusHint,
      navigateTo,
      sessionHonesty,
      wizard,
    ],
  );
  useEffect(() => {
    // #3827 — intelligence is ambient, not part of the keystroke's urgent
    // state. Publish from this lazy runtime so the transition machinery stays
    // in its async chunk instead of the eager shared boot payload.
    React.startTransition(() => onValue(value));
  }, [onValue, value]);
  useEffect(
    () => () => {
      React.startTransition(() => onValue(null));
      if (controllerRef !== undefined) controllerRef.current = null;
      if (sessionRef !== undefined) sessionRef.current = null;
    },
    [controllerRef, onValue, sessionRef],
  );
  return (
    <Suspense fallback={null}>
      <LazyTurnoutIntelObserver
        brandId={brandId}
        source={source}
        wizard={wizard}
        surface={surface}
        previewActive={previewActive}
        autoRunEnabled={autoRunEnabled}
        onController={setController}
      />
      {reportOpen && controller !== null ? (
        <LazyIntelReportSheet
          visible
          report={controller.report}
          onClose={() => setReportOpen(false)}
          contextLabel={reportContext}
        />
      ) : null}
    </Suspense>
  );
};

export const TurnoutIntelProvider: React.FC<TurnoutIntelProviderProps> = ({
  children,
  ...runtimeProps
}) => {
  const [value, setValue] = useState<TurnoutIntelContextValue | null>(null);
  return (
    <TurnoutIntelContext.Provider value={value}>
      {children}
      <TurnoutIntelRuntime {...runtimeProps} onValue={setValue} />
    </TurnoutIntelContext.Provider>
  );
};
