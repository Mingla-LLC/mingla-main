/**
 * Issue #5022: the small doors to orderMoneyChunk. The real parts load on use,
 * so the web page's first download does not grow. If they can't load, the
 * screen's earlier display (children) shows; a host screen without one offers
 * another try. Something always shows while they load.
 */
import React from "react";
import type { OrderMoneyReceiptProps } from "@mingla/brand-rendering/OrderMoneyReceipt";

import { useOrderMoney } from "../../hooks/useOrderMoney";
import { OptionalFeatureBoundary } from "../brandContact/OptionalFeatureBoundary";
import { RetryableLazyErrorBoundary } from "../ui/RetryableLazyBoundary";
import { Skeleton } from "../ui/Skeleton";
import type { HostOrderMoneyProps, OrderMoneyLinesViewProps } from "./OrderMoneyLinesView";

const load = () => import("./orderMoneyChunk");
const loadHost = async () => ({ default: (await load()).HostOrderMoney });
const Host = React.lazy(loadHost);
const Buyer = React.lazy(async () => ({ default: (await load()).OrderMoneyLinesView }));
const Receipt = React.lazy(async () => ({ default: (await load()).OrderMoneyReceipt }));

function KeepEarlier({ earlier, loading = earlier, children }: { earlier: React.ReactNode; loading?: React.ReactNode; children: React.ReactNode }): React.ReactElement {
  return (
    <OptionalFeatureBoundary name="order-money" earlier={earlier}>
      <React.Suspense fallback={loading}>{children}</React.Suspense>
    </OptionalFeatureBoundary>
  );
}

export function LazyHostOrderMoney(props: HostOrderMoneyProps): React.ReactElement {
  if (props.children == null) {
    return (
      <RetryableLazyErrorBoundary loader={loadHost} componentProps={{ ...props, useMoney: useOrderMoney }} loadingLabel="Loading what was paid…" />
    );
  }
  return (
    // The same placeholder the lines show while the server answers.
    <KeepEarlier earlier={props.children} loading={<Skeleton width="100%" height={96} radius="md" />}>
      <Host {...props} useMoney={useOrderMoney} />
    </KeepEarlier>
  );
}

// Both take the earlier display with their own props, which they don't read:
// setting it apart would cost every web visitor's first download more.
export function LazyBuyerOrderMoney(
  props: Omit<OrderMoneyLinesViewProps, "buyer"> & { children: React.ReactNode },
): React.ReactElement {
  return (
    <KeepEarlier earlier={props.children}>
      <Buyer {...props} buyer />
    </KeepEarlier>
  );
}

/** The shared guest screens' receipt (OrderMoneyReceiptSlot). */
export function LazyOrderMoneyReceipt(props: OrderMoneyReceiptProps & { children: React.ReactNode }): React.ReactElement {
  return (
    <KeepEarlier earlier={props.children}>
      <Receipt {...props} />
    </KeepEarlier>
  );
}
