/**
 * issue #4271 — the host's "Scan to pay" screen hooks for one door pay code.
 *
 * `useDoorPayCode` reads the `door_pay_codes` row and keeps it live: a realtime
 * UPDATE subscription on that one row (same channel pattern as
 * useOrderRealtimeSubscription) writes each new row straight into the query
 * cache, so the host's screen turns green the moment the guest pays.
 *
 * Keys, quote, permission and create are shared with the door sale sheet and
 * stay in useEventDoorSales.ts.
 */
import { useEffect, useRef } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { useAuth } from "../context/AuthContext";
import { supabase } from "../services/supabase";
import {
  cancelDoorPayCode,
  fetchDoorPayCode,
  fetchDoorPayGuestName,
  fetchDoorPayLatePayment,
  mapDoorPayCodeRow,
  settleDoorPayCode,
  textDoorPayLink,
  type DoorPayCodeCreated,
  type DoorPayCodeRow,
} from "../services/doorPayCodeService";
import { doorPayCodeKeys } from "./useEventDoorSales";
import { joinHostRealtime } from "../realtime/lazyRealtime";
import type { DoorLive } from "../realtime/doorLive";

/** #4943 B13 — one door code state: its status and the moments that change with it. */
export const doorPayCodeVersion = (row: Pick<DoorPayCodeRow, "status" | "openedAt" | "paidAt" | "orderId" | "failureReason">): string =>
  [row.status, row.openedAt ?? "", row.paidAt ?? "", row.orderId ?? "", row.failureReason ?? ""].join("|");

/** A late payment on a closed code, and whether its refund has landed. */
export function useDoorPayLatePayment(codeId: string | null, enabled: boolean) {
  const { isAuthReady } = useAuth();
  return useQuery({
    queryKey: doorPayCodeKeys.latePayment(codeId ?? ""),
    queryFn: () => fetchDoorPayLatePayment(codeId as string),
    enabled: enabled && isAuthReady && codeId !== null && codeId.length > 0,
    staleTime: 15_000,
    refetchInterval: enabled ? 30_000 : false,
  });
}

/** The paid code's guest name; `data === null` is a real walk-up. */
export function useDoorPayGuestName(codeId: string | null, enabled: boolean) {
  const { isAuthReady } = useAuth();
  return useQuery({
    queryKey: doorPayCodeKeys.guestName(codeId ?? ""),
    queryFn: () => fetchDoorPayGuestName(codeId as string),
    enabled: enabled && isAuthReady && codeId !== null && codeId.length > 0,
    staleTime: 60_000,
  });
}

export function useDoorPayCode(codeId: string | null) {
  const { isAuthReady } = useAuth();
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: doorPayCodeKeys.detail(codeId ?? ""),
    queryFn: () => fetchDoorPayCode(codeId as string),
    enabled: isAuthReady && codeId !== null && codeId.length > 0,
    staleTime: 5_000,
    // Backstop for a dropped realtime socket while the guest is paying.
    refetchInterval: 15_000,
  });

  // The realtime filter is the code's UNIQUE `code` column, never the primary
  // key: Supabase realtime silently drops `id=eq.*` bindings on RLS-gated
  // tables (I-PROPOSED-ORCH-0931). The code is known once the first read lands.
  const code = query.data?.code ?? null;
  const eventId = query.data?.eventId ?? null;

  // #4943 B13 group 4 — the private event:<id>:door broadcast beside postgres_changes (see
  // ../realtime/doorLive.ts). It carries ids only: a code this app already holds is re-read
  // through the RLS'd read, an unknown code is ignored, and every (re)join re-reads this one.
  // The manager loads on intent with the Host realtime chunk (#4888, ../realtime/lazyRealtime.ts),
  // so the door code stays out of the eager web bundle; until it loads, postgres rows apply as before.
  const doorLiveRef = useRef<DoorLive | null>(null);
  // The state the screen shows, so a postgres row in that same state is known as an echo.
  const shownVersion = query.data ? doorPayCodeVersion(query.data) : null;
  const shownId = query.data?.id ?? null;
  const shownRef = useRef<{ id: string; version: string } | null>(null);
  shownRef.current = shownId !== null && shownVersion !== null ? { id: shownId, version: shownVersion } : null;
  useEffect(() => {
    if (codeId === null || codeId.length === 0 || eventId === null || eventId.length === 0) return;
    return joinHostRealtime((rt) => {
      const { live, release } = rt.startDoorLive({
        eventId,
        kind: "door",
        onChange: (changedId) => {
          const key = doorPayCodeKeys.detail(changedId);
          if (queryClient.getQueryState(key) === undefined) return;
          void queryClient.invalidateQueries({ queryKey: key, exact: true });
        },
        onCatchUp: () => {
          void queryClient.invalidateQueries({ queryKey: doorPayCodeKeys.detail(codeId), exact: true });
        },
      });
      doorLiveRef.current = live;
      // A state shown before the chunk loaded is noted now.
      const shown = shownRef.current;
      if (shown !== null) live.noteShown(shown.id, shown.version);
      return (): void => {
        if (doorLiveRef.current === live) doorLiveRef.current = null;
        release();
      };
    });
  }, [codeId, eventId, queryClient]);

  useEffect(() => {
    if (shownId !== null && shownVersion !== null) doorLiveRef.current?.noteShown(shownId, shownVersion);
  }, [shownId, shownVersion, eventId]);

  useEffect(() => {
    if (codeId === null || codeId.length === 0 || code === null || code.length === 0) return;
    const channelName = `door-pay-code-${codeId}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    let cancelled = false;
    const channel = supabase
      .channel(`feed:${channelName}`, { config: { private: true } })
      .on(
        "postgres_changes",
        {
          event: "UPDATE",
          schema: "public",
          table: "door_pay_codes",
          filter: `code=eq.${code}`,
        },
        (payload) => {
          if (cancelled) return;
          const row = payload.new as Parameters<typeof mapDoorPayCodeRow>[0] | null;
          if (row === null || row.id !== codeId) return;
          // #4943 B13 — a change the broadcast already re-read is not applied twice; a later
          // state of the same code (opened, then paid) is always applied.
          const mapped = mapDoorPayCodeRow(row);
          const live = doorLiveRef.current;
          if (live !== null && !live.notePostgres(row.id, doorPayCodeVersion(mapped))) return;
          queryClient.setQueryData<DoorPayCodeRow>(doorPayCodeKeys.detail(codeId), mapped);
        },
      )
      .subscribe();
    return (): void => {
      cancelled = true;
      void supabase.removeChannel(channel);
    };
  }, [codeId, code, queryClient]);

  return query;
}

/**
 * Names and per-ticket prices from the create answer, kept in the cache by
 * useCreateDoorPayCode for the screen that made the code. Null on a cold load
 * (the screen then names tickets from the event's own tiers).
 */
export function useCreatedDoorPayCode(codeId: string | null): DoorPayCodeCreated | null {
  const queryClient = useQueryClient();
  if (codeId === null) return null;
  return queryClient.getQueryData<DoorPayCodeCreated>(doorPayCodeKeys.created(codeId)) ?? null;
}

export function useCancelDoorPayCode(codeId: string | null) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => cancelDoorPayCode(codeId as string),
    onSuccess: () => {
      if (codeId !== null) {
        void queryClient.invalidateQueries({ queryKey: doorPayCodeKeys.detail(codeId) });
      }
    },
  });
}

/** The server's answer once the host's clock passes the code's time. */
export function useSettleDoorPayCode(codeId: string | null) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => settleDoorPayCode(codeId as string),
    onSuccess: () => {
      if (codeId !== null) {
        void queryClient.invalidateQueries({ queryKey: doorPayCodeKeys.detail(codeId) });
      }
    },
  });
}

export function useTextDoorPayLink(codeId: string | null) {
  return useMutation({
    mutationFn: (input: { phone: string; phoneCountryIso: string | null }) =>
      textDoorPayLink({ codeId: codeId as string, ...input }),
  });
}
