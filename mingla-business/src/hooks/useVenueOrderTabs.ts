/**
 * Issue #1792 (#1767 Phase 3b) — waiter-opened TABS (DESIGN D-2 AMENDED, D-11;
 *
 * [TRANSITIONAL] #4490 spec 08 O1: used only where the Till is not running
 * (`venueOrderEntry` = "pad"); exits when every venue runs the Till, and this
 * file is then deleted with the pad and the tabs card.
 * SPEC #1788 P-2, P-2a, P-16, P-26).
 *
 * WHY TABS ARE NARROW. D-2 kept guests on pay-per-round because a guest opening
 * a tab on themselves is the walkout risk. A WAITER opening one is the venue
 * extending credit exactly as it does today with a paper docket — their read of
 * the table, their call. So: staff-taken orders only, `staff_tabs_enabled` per
 * venue, and `venue_order_sessions_tab_is_staff_opened` makes a tab with no
 * human behind it unwritable at all.
 *
 * WHY THE TOTALS COME FROM AN RPC. `biz_venue_tab_summaries` sums the tab
 * server-side using the SAME predicate `biz_venue_tab_close` bills with —
 * settlement rows excluded — so the number on the waiter's card and the number
 * on the guest's bill cannot disagree. Summing the queue's cached rows on the
 * client would be a second, drifting implementation of the venue's money, and
 * it would silently double-count a tab that already has a bill out (P-20).
 *
 * No server record is ever persisted into a Zustand store from here — these are
 * React-Query caches, which is the shipped rule (persist IDs, not records).
 */

import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";

import { useAuth } from "../context/AuthContext";
import { supabase } from "../services/supabase";
import { staffError } from "../utils/venueStaffRefusal";
import { venueOrdersKeys } from "./useVenueOrders";
import {
  parseTabPhoneBill,
  type OrderPadTab,
} from "../components/venue/orderPad/venueOrderPad";

/**
 * Tabs poll on the SAME 30-second floor the queue does, and for the same
 * reason: an open tab is live money on a table, and a surface that only updates
 * when somebody remembers to pull is how a round gets lost. There is no realtime
 * leg here — a tab changes when a waiter acts, and every one of those actions
 * invalidates this key directly.
 */
export const VENUE_TABS_POLL_MS = 30_000;
export const VENUE_TABS_STALE_MS = 10_000;

export const venueTabKeys = {
  list: (brandId: string): readonly ["venueTabs", string] =>
    ["venueTabs", brandId] as const,
  venue: (
    brandId: string,
    venueId: string,
  ): readonly ["venueTabs", string, string] =>
    ["venueTabs", brandId, venueId] as const,
};

/** How long the tab list waits for the status of the bills already sent. */
export const SENT_BILLS_WAIT_MS = 4_000;

/**
 * Issue #5022 — how each bill already sent stands, where the server will not
 * send it again. `issue_3645_tab_send_bill` sends or resumes a bill on the
 * Mingla rail only while it is pending: a failed or cancelled one is refused,
 * and so is one paid without closing the tab. Read from the order itself, as
 * the queue is. No answer in time, or an error, is "unknown" for every tab
 * asked about: the tabs still show, and nothing is offered that may be refused.
 */
const fetchSentBillStates = async (
  brandId: string,
  sessionIds: string[],
): Promise<ReadonlyMap<string, NonNullable<OrderPadTab["phoneBillState"]>>> => {
  if (sessionIds.length === 0) return new Map();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const { data, error } = await Promise.race([
      supabase
        .from("venue_orders")
        .select("session_id,payment_status")
        .eq("brand_id", brandId)
        .in("session_id", sessionIds)
        .eq("metadata->>tab_settlement", "true")
        .eq("money_path", "mingla")
        .neq("payment_status", "pending"),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error("no answer in time")), SENT_BILLS_WAIT_MS);
      }),
    ]);
    if (error !== null) throw error;
    return new Map((data ?? []).map((row) => [
      String(row.session_id),
      row.payment_status === "failed" || row.payment_status === "cancelled" ? "failed" : "paid",
    ]));
  } catch (error) {
    console.warn("[venue-tabs] sent bills not readable", error);
    return new Map(sessionIds.map((id) => [id, "unknown"]));
  } finally {
    clearTimeout(timer);
  }
};

export const fetchVenueTabs = async (
  brandId: string,
  venueId: string | null = null,
): Promise<OrderPadTab[]> => {
  const { data, error } = await supabase.rpc("biz_venue_tab_summaries", {
    p_brand_id: brandId,
  });
  if (error !== null) throw error as unknown as Error;
  const payload = (data ?? {}) as { tabs?: unknown };
  const rows = Array.isArray(payload.tabs) ? payload.tabs : [];
  const tabs = rows.map((raw): OrderPadTab => {
    const row = (raw ?? {}) as Record<string, unknown>;
    const state = row.tabState === "settling" ? "settling" : "open";
    return {
      sessionId: String(row.sessionId ?? ""),
      venueId: String(row.venueId ?? ""),
      qrSpotId: typeof row.qrSpotId === "string" ? row.qrSpotId : null,
      spotLabel: typeof row.spotLabel === "string" ? row.spotLabel : null,
      tabState: state,
      currency: String(row.currency ?? ""),
      roundCount: Number(row.roundCount ?? 0),
      outstandingSubtotalCents: Number(row.outstandingSubtotalCents ?? 0),
      outstandingServiceChargeCents: Number(
        row.outstandingServiceChargeCents ?? 0,
      ),
      outstandingTipCents: Number(row.outstandingTipCents ?? 0),
      outstandingTotalCents: Number(row.outstandingTotalCents ?? 0),
      phoneBill: parseTabPhoneBill(row.phoneBill),
      openedAt: String(row.openedAt ?? ""),
      lastOrderAt: typeof row.lastOrderAt === "string" ? row.lastOrderAt : null,
    };
  }).filter((tab) => venueId === null || tab.venueId === venueId);
  const states = await fetchSentBillStates(
    brandId,
    tabs.filter((tab) => tab.tabState === "settling").map((tab) => tab.sessionId),
  );
  return tabs.map((tab) => {
    const phoneBillState = states.get(tab.sessionId);
    return phoneBillState === undefined ? tab : { ...tab, phoneBillState };
  });
};

/** Exported as data so the poll floor is provable without a React tree. */
export function venueTabsQueryOptions(
  brandId: string,
  venueId: string | null = null,
): {
  queryKey: readonly unknown[];
  staleTime: number;
  refetchInterval: number;
  queryFn: () => Promise<OrderPadTab[]>;
} {
  return {
    queryKey: venueId === null
      ? venueTabKeys.list(brandId)
      : venueTabKeys.venue(brandId, venueId),
    staleTime: VENUE_TABS_STALE_MS,
    refetchInterval: VENUE_TABS_POLL_MS,
    queryFn: () => fetchVenueTabs(brandId, venueId),
  };
}

export function useVenueTabs(
  brandId: string | null,
  venueId: string | null = null,
): UseQueryResult<OrderPadTab[]> {
  const { isAuthReady } = useAuth();
  const enabled = isAuthReady && brandId !== null && brandId.length > 0;
  return useQuery<OrderPadTab[]>({
    ...(enabled
      ? venueTabsQueryOptions(brandId, venueId)
      : {
        queryKey: ["venueTabs", "disabled"] as const,
        staleTime: VENUE_TABS_STALE_MS,
        refetchInterval: VENUE_TABS_POLL_MS,
        queryFn: () => Promise.resolve([] as OrderPadTab[]),
      }),
    enabled,
  });
}

/**
 * Issue #1792 — the tab card shows the SERVER's refusal, not a generic retry line.
 *
 * `functions.invoke` collapses every non-2xx into a `FunctionsHttpError` whose
 * message is "Edge Function returned a non-2xx status code" — true, useless, and
 * identical for "that item just came off the menu", "ordering is paused" and
 * "this tab is already closed". At a busy pass that is the difference between a
 * waiter fixing it in one tap and a waiter retrying the same doomed order.
 *
 * `venue-order-staff` already returns the exact staff-facing copy P-29 specifies
 * in the body's `message`. This reads it. It never invents one: an unreadable
 * body falls back to the SDK's own error, because a made-up explanation is worse
 * than an honest shrug.
 */
async function invokeStaff(
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const { data, error } = await supabase.functions.invoke("venue-order-staff", {
    body,
  });
  if (error !== null) throw await staffError(error);
  return (data ?? {}) as Record<string, unknown>;
}

/**
 * OPEN A TAB on a sitting that already has its first round on it.
 *
 * Deliberately a second call rather than a flag on `create`: `biz_venue_tab_open`
 * is SECURITY DEFINER and reads `auth.uid()` to enforce its own `event_manager`
 * floor, and folding it into the service-role create path would have let the
 * pad open a tab the database never agreed to. A tab is credit; credit is a
 * manager's call.
 */
export function useOpenVenueTab(
  brandId: string | null,
): UseMutationResult<void, Error, { sessionId: string }> {
  const queryClient = useQueryClient();
  return useMutation<void, Error, { sessionId: string }>({
    mutationFn: async ({ sessionId }): Promise<void> => {
      await invokeStaff({ action: "tab_open", sessionId });
    },
    onError: () => undefined,
    onSuccess: () => {
      if (brandId !== null) {
        void queryClient.invalidateQueries({ queryKey: venueTabKeys.list(brandId) });
        void queryClient.invalidateQueries({ queryKey: venueOrdersKeys.list(brandId) });
      }
    },
  });
}

export interface CloseVenueTabVars {
  sessionId: string;
  method: "bill_to_phone" | "venue_collected";
  /** issue #3380 — `phoneCountryIso` is the country the pad's picker showed. */
  buyer?: {
    name: string;
    email: string;
    phone: string;
    phoneCountryIso?: string | null;
  };
}

export interface VenueTabClosed {
  kind: string;
  tabState: string | null;
  /** Present on `bill_to_phone` — what the guest opens to pay. */
  authorizationUrl: string | null;
  buyerStatusToken: string | null;
  orderId: string | null;
  totalCents: number | null;
  currency: string | null;
}

/**
 * CLOSE A TAB.
 *
 * `venue_collected` closes immediately: every round on the tab is marked paid,
 * no provider is called, no fee is taken, no payout row is created.
 *
 * `bill_to_phone` mints ONE settlement order carrying the tab's outstanding
 * total and returns the payment the guest completes. That row is marked
 * `metadata.tab_settlement`, which is what closes the tab when it is paid and
 * what keeps a tab from being counted twice — once as its rounds and again as
 * its own bill.
 *
 * Issue #3645 — the tab list is re-read on EVERY outcome, not only on success.
 * A refused `bill_to_phone` close is not a no-op on the server: the tab moved
 * to `settling` while the bill was being sent, and when the bill is refused
 * (bad buyer details, under the provider minimum, an account that is not
 * ready) the server reopens it to `open` and returns the refusal. A refusal
 * that means another close owns the tab now (`tab_bill_not_sendable`) leaves
 * the tab as that close has it, so the card must re-read it either way (#4490). Refreshing only on success left the card on the stale
 * `settling` row ("· bill sent", rounds blocked) for a tab that is open again.
 * The orders list is refreshed for the same reason: a settlement order the
 * refusal touched must not linger in the queue's cache.
 */
export function useCloseVenueTab(
  brandId: string | null,
): UseMutationResult<VenueTabClosed, Error, CloseVenueTabVars> {
  const queryClient = useQueryClient();
  return useMutation<VenueTabClosed, Error, CloseVenueTabVars>({
    mutationFn: async (vars: CloseVenueTabVars): Promise<VenueTabClosed> => {
      const data = await invokeStaff({
        action: "tab_close",
        sessionId: vars.sessionId,
        settlementMethod: vars.method,
        buyer: vars.buyer ?? {},
      });
      return {
        kind: String(data.kind ?? ""),
        tabState: typeof data.tabState === "string" ? data.tabState : null,
        authorizationUrl: typeof data.authorizationUrl === "string"
          ? data.authorizationUrl
          : null,
        buyerStatusToken: typeof data.buyerStatusToken === "string"
          ? data.buyerStatusToken
          : null,
        orderId: typeof data.orderId === "string" ? data.orderId : null,
        totalCents: data.totalCents === undefined ? null : Number(data.totalCents),
        currency: typeof data.currency === "string" ? data.currency : null,
      };
    },
    onError: () => undefined,
    onSettled: () => {
      if (brandId !== null) {
        void queryClient.invalidateQueries({ queryKey: venueTabKeys.list(brandId) });
        void queryClient.invalidateQueries({ queryKey: venueOrdersKeys.list(brandId) });
      }
    },
  });
}
