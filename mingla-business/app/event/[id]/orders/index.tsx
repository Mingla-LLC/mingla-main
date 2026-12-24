/**
 * /event/[id]/orders — J-M1 Orders list (Cycle 9c).
 *
 * Founder ledger of every order for the event. Filter pills (All / Paid /
 * Refunded / Cancelled), search bar (buyer name + order ID substring),
 * EmptyState when zero, OrderListCard rows newest-first.
 *
 * Per Cycle 9c spec §3.4.1.
 */

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import {
  color,
  space,
} from "../../../../src/constants/designSystem";
import {
  type OrderRecord,
} from "../../../../src/store/orderStore";
import { useManagedEventRoute } from "../../../../src/hooks/useManagedEventRoute";
import { useOrderMoney } from "../../../../src/hooks/useOrderMoney";
import { useEventOrders } from "../../../../src/hooks/useEventOrders";
import { withoutCompOrders } from "../../../../src/utils/compOrders";
import {
  capitalizeNoun,
  offeringKindConfig,
  offeringKindFromEventType,
} from "../../../../src/components/offering/offeringKind";

import { EmptyState } from "../../../../src/components/ui/EmptyState";
import { Pill } from "../../../../src/components/ui/Pill";
// #4928 S3 — "After reminder" on orders that came back after a reminder.
import { useCurrentBrandRole } from "../../../../src/hooks/useCurrentBrandRole";
import { canReadUnfinished, useRecoveredOrderIds } from "../../../../src/hooks/useRecoveredOrderIds";
import { IconChrome } from "../../../../src/components/ui/IconChrome";
import { Input } from "../../../../src/components/ui/Input";
import { OrderListCard } from "../../../../src/components/orders/OrderListCard";
import {
  orderNeedsMeetingPoint,
  orderTakesMeetingPoint,
  useHostSendsStops,
} from "../../../../src/hooks/useMeetingPointStops";

type FilterKey = "all" | "paid" | "refunded" | "cancelled";

const FILTERS: ReadonlyArray<{ key: FilterKey; label: string }> = [
  { key: "all", label: "All" },
  { key: "paid", label: "Paid" },
  { key: "refunded", label: "Refunded" },
  { key: "cancelled", label: "Cancelled" },
];

const matchesFilter = (
  order: OrderRecord,
  filter: FilterKey,
): boolean => {
  if (filter === "all") return true;
  if (filter === "paid") return order.status === "paid";
  if (filter === "refunded") {
    return (
      order.status === "refunded_full" || order.status === "refunded_partial"
    );
  }
  if (filter === "cancelled") return order.status === "cancelled";
  return false;
};

const matchesSearch = (order: OrderRecord, query: string): boolean => {
  if (query.trim().length === 0) return true;
  const lower = query.trim().toLowerCase();
  return (
    order.buyer.name.toLowerCase().includes(lower) ||
    order.id.toLowerCase().includes(lower)
  );
};

const countForFilter = (
  orders: OrderRecord[],
  filter: FilterKey,
): number => {
  if (filter === "all") return orders.length;
  return orders.filter((o) => matchesFilter(o, filter)).length;
};

export default function EventOrdersListRoute(): React.ReactElement {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const params = useLocalSearchParams<{ id: string | string[] }>();
  const eventId = Array.isArray(params.id) ? params.id[0] : params.id;

  const routeEvent = useManagedEventRoute(
    typeof eventId === "string" ? eventId : null,
  );
  const event = routeEvent.event;
  // META-ORCH-1059 — kind-aware copy lens. The shared orders screen is reused
  // by trips + experiences; read the per-kind noun from the loaded row's
  // event_type so user-facing strings say "trip"/"experience" not "event".
  const kindCfg = offeringKindConfig(
    offeringKindFromEventType(event?.event_type),
  );
  const ordersQuery = useEventOrders(typeof eventId === "string" ? eventId : null);
  // issue #3827 — Orders is the sales ledger. Guest-list tickets live in Guests.
  const orders = useMemo<OrderRecord[]>(
    () => withoutCompOrders(ordersQuery.data ?? []),
    [ordersQuery.data],
  );

  // issue #5022 — every row's money in one call, never one call per row.
  const moneyQuery = useOrderMoney({
    kind: "ticket",
    ids: useMemo(() => orders.map((order) => order.id), [orders]),
    withItems: false,
    version: useMemo(
      () => orders.map((order) => `${order.status}:${order.refundedAmountGbp}`).join(","),
      [orders],
    ),
  });

  // issue #3281 3e — an "I'll send it" experience's rows carry the meeting
  // point pill. Other offerings never ask (the query stays disabled).
  const hostSendsStops = useHostSendsStops(
    typeof eventId === "string" ? eventId : null,
    event?.event_type === "experience",
  );
  const hostSendsCount = hostSendsStops.data?.length ?? 0;
  const meetingPointPill = useCallback(
    (order: OrderRecord): "needs" | "sent" | null =>
      !orderTakesMeetingPoint(order, hostSendsCount)
        ? null
        : orderNeedsMeetingPoint(order, hostSendsCount)
          ? "needs"
          : "sent",
    [hostSendsCount],
  );

  // #4928 S3 — orders paid within 7 days of a reminder carry "After reminder" (SC-E4). Read by
  // the ranks the server answers (marketing manager and up); nobody else asks.
  const ordersRole = useCurrentBrandRole(event?.brandId ?? null);
  const recoveredQuery = useRecoveredOrderIds(
    event !== null ? (event.serverEventId ?? event.id) : null,
    !ordersRole.isLoading && !ordersRole.isError && ordersRole.role !== null && canReadUnfinished(ordersRole.rank),
  );
  const recoveredIds = useMemo<ReadonlySet<string>>(
    () => new Set(recoveredQuery.data ?? []),
    [recoveredQuery.data],
  );

  const [filter, setFilter] = useState<FilterKey>("all");
  const [searchOpen, setSearchOpen] = useState<boolean>(false);
  const [search, setSearch] = useState<string>("");

  const filtered = useMemo<OrderRecord[]>(() => {
    return orders
      .filter((o) => matchesFilter(o, filter))
      .filter((o) => matchesSearch(o, search))
      .sort((a, b) => {
        // Newest first by paidAt
        return new Date(b.paidAt).getTime() - new Date(a.paidAt).getTime();
      });
  }, [orders, filter, search]);

  const handleBack = useCallback((): void => {
    if (router.canGoBack()) {
      router.back();
    } else if (typeof eventId === "string") {
      router.replace(`/event/${eventId}` as never);
    }
  }, [router, eventId]);

  const handleOpenOrder = useCallback(
    (orderId: string): void => {
      if (typeof eventId !== "string") return;
      router.push(`/event/${eventId}/orders/${orderId}` as never);
    },
    [router, eventId],
  );

  const totalCount = orders.length;

  useEffect(() => {
    if (routeEvent.replacementEventId !== null) {
      router.replace(`/event/${routeEvent.replacementEventId}/orders` as never);
    }
  }, [routeEvent.replacementEventId, router]);

  if (event === null && routeEvent.isLoading && typeof eventId === "string") {
    return (
      <View
        style={[
          styles.host,
          { paddingTop: insets.top, backgroundColor: color.canvas },
        ]}
      >
        <View style={styles.chromeRow}>
          <IconChrome
            icon="close"
            size={36}
            onPress={handleBack}
            accessibilityLabel="Back"
          />
          <Text style={styles.chromeTitle}>Orders</Text>
          <View style={styles.chromeRightSlot} />
        </View>
        <View style={styles.emptyHost}>
          {/* META-ORCH-1059 — kept generic "Loading event..." on purpose: this
              loader renders while the row is still resolving (event === null),
              so the offering kind is not yet known. It is also the locked
              shared-route-recovery marker (serverDraftLifecycleGuards). The
              kind-aware copy applies on every steady-state string below. */}
          <Text style={styles.emptyLoadingText}>Loading event...</Text>
        </View>
      </View>
    );
  }

  if (ordersQuery.status === "loading" || ordersQuery.status === "disabled") {
    return (
      <View
        style={[
          styles.host,
          { paddingTop: insets.top, backgroundColor: color.canvas },
        ]}
      >
        <View style={styles.chromeRow}>
          <IconChrome
            icon="close"
            size={36}
            onPress={handleBack}
            accessibilityLabel="Back"
          />
          <Text style={styles.chromeTitle}>Orders</Text>
          <View style={styles.chromeRightSlot} />
        </View>
        <View style={styles.emptyHost} accessibilityRole="progressbar">
          <Text style={styles.emptyLoadingText}>Loading orders...</Text>
        </View>
      </View>
    );
  }

  if (ordersQuery.status === "error") {
    return (
      <View
        style={[
          styles.host,
          { paddingTop: insets.top, backgroundColor: color.canvas },
        ]}
      >
        <View style={styles.chromeRow}>
          <IconChrome
            icon="close"
            size={36}
            onPress={handleBack}
            accessibilityLabel="Back"
          />
          <Text style={styles.chromeTitle}>Orders</Text>
          <View style={styles.chromeRightSlot} />
        </View>
        <View style={styles.emptyHost}>
          <EmptyState
            illustration="ticket"
            title="Couldn't load orders"
            description="No order totals are shown until the order list loads."
            cta={{
              label: "Try again",
              onPress: () => { void ordersQuery.refetch(); },
              variant: "primary",
            }}
          />
        </View>
      </View>
    );
  }

  if (event === null || typeof eventId !== "string") {
    return (
      <View
        style={[
          styles.host,
          { paddingTop: insets.top, backgroundColor: color.canvas },
        ]}
      >
        <View style={styles.chromeRow}>
          <IconChrome
            icon="close"
            size={36}
            onPress={handleBack}
            accessibilityLabel="Back"
          />
          <Text style={styles.chromeTitle}>Orders</Text>
          <View style={styles.chromeRightSlot} />
        </View>
        <View style={styles.emptyHost}>
          <EmptyState
            illustration="ticket"
            title={`${capitalizeNoun(kindCfg.noun)} not found`}
            description="It may have been deleted."
          />
        </View>
      </View>
    );
  }

  return (
    <View
      style={[
        styles.host,
        { paddingTop: insets.top, backgroundColor: color.canvas },
      ]}
    >
      {/* Chrome */}
      <View style={styles.chromeRow}>
        <IconChrome
          icon="close"
          size={36}
          onPress={handleBack}
          accessibilityLabel="Back"
        />
        <Text style={styles.chromeTitle}>Orders</Text>
        <View style={styles.chromeRight}>
          <IconChrome
            icon="search"
            size={36}
            onPress={() => setSearchOpen((v) => !v)}
            accessibilityLabel="Search orders"
          />
        </View>
      </View>

      {/* Search bar (collapsible) */}
      {searchOpen ? (
        <View style={styles.searchWrap}>
          <Input
            value={search}
            onChangeText={setSearch}
            placeholder="Buyer name or order ID"
            variant="text"
          />
        </View>
      ) : null}

      {/* Filter pills */}
      <ScrollView
        horizontal
        style={styles.filtersScroll}
        contentContainerStyle={styles.filtersContent}
        showsHorizontalScrollIndicator={false}
      >
        {FILTERS.map((f) => {
          const active = filter === f.key;
          const count = countForFilter(orders, f.key);
          return (
            <Pressable
              key={f.key}
              onPress={() => setFilter(f.key)}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              accessibilityLabel={`${f.label} filter, ${count} orders`}
              style={[
                styles.filterPill,
                active ? styles.filterPillActive : styles.filterPillInactive,
              ]}
            >
              <Text
                style={[
                  styles.filterPillLabel,
                  active && styles.filterPillLabelActive,
                ]}
              >
                {f.label}
                {count > 0 ? ` · ${count}` : ""}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>

      {/* issue #3281 3e — the pills could not be worked out: say so, offer a retry. */}
      {hostSendsStops.isError ? (
        <Pressable
          onPress={() => {
            void hostSendsStops.refetch();
          }}
          accessibilityRole="button"
          accessibilityLabel="Couldn't check which bookings need a meeting point. Try again"
          style={styles.meetingPointError}
          testID="orders-meeting-point-error"
        >
          <Text style={styles.meetingPointErrorText}>
            Couldn&apos;t check which bookings need a meeting point. Try again
          </Text>
        </Pressable>
      ) : null}

      {/* Orders list */}
      <ScrollView
        style={styles.listScroll}
        contentContainerStyle={[
          styles.listContent,
          { paddingBottom: insets.bottom + 120 },
        ]}
        showsVerticalScrollIndicator={false}
      >
        {totalCount === 0 ? (
          <View style={styles.emptyHost}>
            <EmptyState
              illustration="ticket"
              title="No orders yet"
              description="Once buyers start checking out, their orders appear here."
              cta={{
                label: `Share ${kindCfg.noun} link`,
                onPress: () => {
                  router.push(
                    `/e/${event.brandSlug}/${event.eventSlug}` as never,
                  );
                },
                variant: "primary",
              }}
            />
          </View>
        ) : filtered.length === 0 ? (
          <View style={styles.emptyHost}>
            <EmptyState
              illustration="search"
              title="No matches"
              description={
                search.trim().length > 0
                  ? `No orders match "${search.trim()}".`
                  : `No ${filter} orders for this ${kindCfg.noun}.`
              }
            />
          </View>
        ) : (
          <View style={styles.list}>
            {filtered.map((order) => (
              <View key={order.id} style={styles.orderItem}>
                <OrderListCard
                  order={order}
                  onPress={() => handleOpenOrder(order.id)}
                  meetingPoint={meetingPointPill(order)}
                  money={moneyQuery.data?.get(order.id) ?? null}
                />
                {recoveredIds.has(order.id) ? (
                  <View style={styles.afterReminder} testID={`order-${order.id}-after-reminder`}>
                    <Pill variant="accent">After reminder</Pill>
                  </View>
                ) : null}
              </View>
            ))}
          </View>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  host: {
    flex: 1,
  },
  chromeRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: space[4],
    paddingTop: space[2],
    paddingBottom: space[2],
    gap: space[2],
  },
  chromeTitle: {
    flex: 1,
    fontSize: 17,
    fontWeight: "600",
    color: color.text1,
    letterSpacing: -0.2,
    textAlign: "center",
  },
  chromeRight: {
    flexDirection: "row",
    gap: space[1],
  },
  chromeRightSlot: {
    width: 36,
  },
  searchWrap: {
    paddingHorizontal: space[4],
    paddingBottom: space[2],
  },
  filtersScroll: {
    flexGrow: 0,
  },
  filtersContent: {
    paddingHorizontal: space[4],
    paddingVertical: space[2],
    gap: space[1] + 2,
  },
  filterPill: {
    height: 32,
    paddingHorizontal: 14,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
  },
  filterPillActive: {
    backgroundColor: color.fill.tabOn,
    borderColor: color.lineStrong,
  },
  filterPillInactive: {
    backgroundColor: color.fill.inset,
    borderColor: color.line,
  },
  filterPillLabel: {
    fontSize: 13,
    fontWeight: "500",
    color: color.text1,
  },
  filterPillLabelActive: {
    fontWeight: "600",
  },
  listScroll: {
    flex: 1,
  },
  listContent: {
    paddingHorizontal: space[4],
    paddingTop: space[2],
  },
  list: {
    gap: space[2],
  },
  orderItem: {
    gap: space[1],
  },
  afterReminder: {
    flexDirection: "row",
    paddingLeft: space[3],
  },
  emptyHost: {
    paddingTop: space[7],
  },
  meetingPointError: {
    marginHorizontal: space[4],
    marginBottom: space[2],
    minHeight: 44,
    justifyContent: "center",
  },
  meetingPointErrorText: {
    fontSize: 13,
    color: color.warningText,
  },
  emptyLoadingText: {
    fontSize: 14,
    color: color.text2,
    textAlign: "center",
  },
});
