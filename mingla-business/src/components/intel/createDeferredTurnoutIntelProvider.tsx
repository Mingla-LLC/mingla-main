import React, {
  Component,
  type ComponentType,
  type ReactNode,
  Suspense,
  useState,
} from "react";

import { captureException } from "../../diagnostics/sentry";
import { postHogService } from "../../services/postHogService";
import {
  TurnoutIntelContext,
  type TurnoutIntelContextValue,
} from "./TurnoutIntelContext";

type RuntimeValueSink = {
  onValue: (value: TurnoutIntelContextValue | null) => void;
};

/**
 * A rejected intelligence chunk removes only intelligence (the creator keeps
 * working). #4856 L-1 (Constitution 3): the failure is never silent — it goes
 * to Sentry tagged `area: turnout_intel` and to analytics as `intel_load_failed`.
 */
export class TurnoutIntelLoadBoundary extends Component<
  { children: ReactNode; wizard?: string },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  componentDidCatch(error: unknown): void {
    console.error("[#4856] turnout intelligence failed to load", error);
    try {
      captureException(error, { tags: { area: "turnout_intel" } });
    } catch (reportError) {
      console.error("[#4856] turnout intelligence Sentry report failed", reportError);
    }
    postHogService.capture("intel_load_failed", {
      wizard: this.props.wizard ?? null,
      message: error instanceof Error ? error.message.slice(0, 120) : String(error).slice(0, 120),
    });
  }

  render(): ReactNode {
    return this.state.failed ? null : this.props.children;
  }
}

/**
 * Keeps creator children mounted from first paint while intelligence loads as
 * an optional sibling. A pending or rejected chunk therefore removes only
 * intelligence; Save draft and Publish remain owned by the creator.
 */
export const createDeferredTurnoutIntelProvider = <RuntimeProps extends object>(
  loadRuntime: () => Promise<{
    default: ComponentType<RuntimeProps & RuntimeValueSink>;
  }>,
): ComponentType<RuntimeProps & { children: ReactNode }> => {
  const LazyRuntime = React.lazy(loadRuntime);

  const DeferredTurnoutIntelProvider = ({
    children,
    ...runtimeProps
  }: RuntimeProps & { children: ReactNode }): React.JSX.Element => {
    const [value, setValue] = useState<TurnoutIntelContextValue | null>(null);

    return (
      <TurnoutIntelContext.Provider value={value}>
        {children}
        <TurnoutIntelLoadBoundary
          wizard={
            typeof (runtimeProps as { wizard?: unknown }).wizard === "string"
              ? ((runtimeProps as { wizard?: string }).wizard)
              : undefined
          }
        >
          <Suspense fallback={null}>
            <LazyRuntime
              {...(runtimeProps as RuntimeProps)}
              onValue={setValue}
            />
          </Suspense>
        </TurnoutIntelLoadBoundary>
      </TurnoutIntelContext.Provider>
    );
  };

  DeferredTurnoutIntelProvider.displayName = "DeferredTurnoutIntelProvider";
  return DeferredTurnoutIntelProvider;
};
