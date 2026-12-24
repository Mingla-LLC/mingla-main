/**
 * Issue #5022: the small doors to OrderMoneyLinesView. The real part loads on
 * use, so the web page's first download does not grow. If it can't load, the
 * screen's earlier display (children) stays.
 */
import React from "react";

import type { HostOrderMoneyProps, OrderMoneyLinesViewProps } from "./OrderMoneyLinesView";

const load = () => import("./OrderMoneyLinesView");
const Host = React.lazy(async () => ({ default: (await load()).HostOrderMoney }));
const Buyer = React.lazy(async () => ({ default: (await load()).OrderMoneyLinesView }));

class KeepOnFailure extends React.Component<
  { fallback: React.ReactNode; children: React.ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }
  componentDidCatch(error: unknown): void {
    console.warn("[order-money] could not show, keeping the older display", error);
  }
  render(): React.ReactNode {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

export function LazyHostOrderMoney(props: HostOrderMoneyProps): React.ReactElement {
  return (
    <KeepOnFailure fallback={props.children ?? null}>
      <React.Suspense fallback={null}>
        <Host {...props} />
      </React.Suspense>
    </KeepOnFailure>
  );
}

export function LazyBuyerOrderMoney({
  children,
  ...view
}: Omit<OrderMoneyLinesViewProps, "buyer"> & { children: React.ReactNode }): React.ReactElement {
  return (
    <KeepOnFailure fallback={children}>
      <React.Suspense fallback={children}>
        <Buyer {...view} buyer />
      </React.Suspense>
    </KeepOnFailure>
  );
}
