/**
 * META-ORCH-1148 sub-ORCH 2.1b — reservations list + realtime + lifecycle.
 *
 * Reads the brand's reservations (server state in React Query — Const #5), keeps
 * the list live via a brand-scoped postgres_changes subscription (locked Q4;
 * filters by brand_id, NOT a PK, so no ORCH-0931 silent-drop), and exposes the
 * guarded create + transition mutations (both call the SECURITY DEFINER RPCs —
 * legal transitions enforced server-side). Manual bookings are FREE.
 */

import { useEffect } from "react";
import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";

import { useAuth } from "../context/AuthContext";
import { supabase } from "../services/supabase";
import { postHogService } from "../services/postHogService";
import type {
  Reservation,
  ReservationCreateInput,
  SourceRefundSummary,
} from "../types/venueReservation";
import {
  cancelPaidVenueReservation,
  listSourceRefundSummaries,
} from "../services/sourceRefundService";

interface ReservationRow {
  id: string;
  brand_id: string;
  venue_id: string;
  place_pool_id: string | null;
  table_id: string | null;
  joined_table_ids: string[] | null;
  reserved_for: string;
  party_size: number;
  status: Reservation["status"];
  source: Reservation["source"];
  created_via: Reservation["createdVia"];
  guest_name: string | null;
  guest_phone_e164: string | null;
  guest_email: string | null;
  consumer_user_id: string | null;
  occasion: string | null;
  guest_notes: string | null;
  tags: string[] | null;
  fee_cents: number | null;
  fee_currency: string | null;
  payment_status: Reservation["paymentStatus"];
  created_at: string;
}

const RESERVATION_COLUMNS =
  "id, brand_id, venue_id, place_pool_id, table_id, joined_table_ids, reserved_for, party_size, status, source, created_via, guest_name, guest_phone_e164, guest_email, consumer_user_id, occasion, guest_notes, tags, fee_cents, fee_currency, payment_status, created_at";

const mapRow = (row: ReservationRow): Reservation => ({
  id: row.id,
  brandId: row.brand_id,
  venueId: row.venue_id,
  placePoolId: row.place_pool_id,
  tableId: row.table_id,
  joinedTableIds: row.joined_table_ids ?? [],
  reservedFor: row.reserved_for,
  partySize: row.party_size,
  status: row.status,
  source: row.source,
  createdVia: row.created_via,
  guestName: row.guest_name,
  guestPhoneE164: row.guest_phone_e164,
  guestEmail: row.guest_email,
  consumerUserId: row.consumer_user_id,
  occasion: row.occasion,
  guestNotes: row.guest_notes,
  tags: row.tags ?? [],
  feeCents: row.fee_cents,
  feeCurrency: row.fee_currency,
  paymentStatus: row.payment_status,
  createdAt: row.created_at,
});

export const venueReservationsKeys = {
  // META-ORCH-1255 — venue-scoped, brandId-first (brand-prefix invalidation safe).
  list: (
    brandId: string,
    venueId: string,
  ): readonly ["venueReservations", string, string] =>
    ["venueReservations", brandId, venueId] as const,
};

export const fetchVenueReservations = async (
  brandId: string,
  venueId: string,
): Promise<Reservation[]> => {
  const { data, error } = await supabase
    .from("reservations")
    .select(RESERVATION_COLUMNS)
    .eq("brand_id", brandId)
    .eq("venue_id", venueId)
    .order("reserved_for", { ascending: true })
    .returns<ReservationRow[]>();
  if (error !== null) throw error;
  const reservations = (data ?? []).map(mapRow);
  const refunds = await listSourceRefundSummaries({
    brandId,
    sourceType: "venue_reservation",
    subjectIds: reservations.map((reservation) => reservation.id),
  });
  const bySubject = new Map(refunds.map((refund) => [refund.subjectId, refund]));
  return reservations.map((reservation) => ({
    ...reservation,
    refund: bySubject.get(reservation.id) ?? null,
  }));
};

export function useVenueReservations(
  brandId: string | null,
  venueId: string | null,
): UseQueryResult<Reservation[]> {
  const { isAuthReady } = useAuth();
  const queryClient = useQueryClient();
  const enabled =
    isAuthReady &&
    brandId !== null &&
    brandId.length > 0 &&
    venueId !== null &&
    venueId.length > 0;

  const query = useQuery<Reservation[]>({
    queryKey:
      enabled
        ? venueReservationsKeys.list(brandId, venueId)
        : (["venueReservations", "disabled"] as const),
    enabled,
    staleTime: 15_000,
    queryFn: () =>
      enabled ? fetchVenueReservations(brandId, venueId) : Promise.resolve([]),
  });

  // Realtime (locked Q4): a brand-scoped postgres_changes subscription so an
  // inbound source='mingla' booking (2.2) and any operator change land live.
  // Filter on brand_id (NOT a PK) — avoids the ORCH-0931 PK-filter silent-drop;
  // event:'*' catches insert/update/delete. Cleanup on unmount.
  useEffect(() => {
    if (!enabled) return;
    // META-ORCH-1255 — venue-scoped realtime (still a non-PK filter — no
    // ORCH-0931 silent-drop).
    const channel = supabase
      .channel(`venue:reservations:${venueId}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "reservations",
          filter: `venue_id=eq.${venueId}`,
        },
        () => {
          void queryClient.invalidateQueries({
            queryKey: venueReservationsKeys.list(brandId, venueId),
          });
        },
      )
      .subscribe();
    return () => {
      void supabase.removeChannel(channel);
    };
  }, [enabled, brandId, venueId, queryClient]);

  return query;
}

/** Manual create via the guarded RPC (FREE; created_via='operator'). */
export function useCreateReservation(
  brandId: string | null,
  venueId: string | null,
): UseMutationResult<void, Error, ReservationCreateInput> {
  const queryClient = useQueryClient();
  return useMutation<void, Error, ReservationCreateInput>({
    mutationFn: async (input: ReservationCreateInput): Promise<void> => {
      if (brandId === null) throw new Error("brand_required");
      if (venueId === null) throw new Error("venue_required");
      // META-ORCH-1255 — biz_reservation_create is venue-keyed (Leg A as-built).
      const { error } = await supabase.rpc("biz_reservation_create", {
        p_venue_id: venueId,
        p_reserved_for: input.reservedFor,
        p_party_size: input.partySize,
        p_source: input.source,
        p_guest_name: input.guestName,
        p_guest_phone_e164: input.guestPhoneE164,
        p_guest_email: input.guestEmail,
        p_table_id: input.tableId,
        p_occasion: input.occasion,
        p_guest_notes: input.guestNotes,
        p_tags: input.tags,
        p_status: "confirmed",
      });
      if (error !== null) throw error as unknown as Error;
    },
    onSuccess: (_data, input) => {
      postHogService.capture("reservation_created_by_host", {
        has_phone: true,
        source: input.source,
      });
      if (brandId !== null && venueId !== null) {
        void queryClient.invalidateQueries({
          queryKey: venueReservationsKeys.list(brandId, venueId),
        });
      }
    },
  });
}

export interface ReservationTransitionVars {
  reservationId: string;
  toStatus: Reservation["status"];
  tableId?: string | null;
  reason?: string | null;
  /**
   * #3391 — the booking is paid, unrefunded and not seated, so a venue cancel
   * refunds the guest in full. Routes through the refunding edge action.
   */
  refundsGuest?: boolean;
}

export interface ReservationTransitionResult {
  /** #3391 — the refund a paid venue cancel created (or replayed). */
  refund: SourceRefundSummary | null;
}

/** Lifecycle transition via the guarded RPC (legal transitions enforced server-side). */
export function useTransitionReservation(
  brandId: string | null,
  venueId: string | null,
): UseMutationResult<
  ReservationTransitionResult,
  Error,
  ReservationTransitionVars
> {
  const queryClient = useQueryClient();
  return useMutation<
    ReservationTransitionResult,
    Error,
    ReservationTransitionVars
  >({
    // Offline, fail now with words; never hold the change and send it later.
    networkMode: "always",
    mutationFn: async (
      vars: ReservationTransitionVars,
    ): Promise<ReservationTransitionResult> => {
      // #3391 — a paid venue cancel refunds. The server would refund through
      // the plain RPC too (it delegates), but the edge action also runs the
      // refund straight away and hands back the refund to show.
      if (vars.toStatus === "cancelled_by_venue" && vars.refundsGuest === true) {
        const { refund } = await cancelPaidVenueReservation({
          reservationId: vars.reservationId,
          reason: vars.reason ?? null,
        });
        return { refund };
      }
      const { error } = await supabase.rpc("biz_reservation_transition", {
        p_reservation_id: vars.reservationId,
        p_to_status: vars.toStatus,
        p_table_id: vars.tableId ?? null,
        p_reason: vars.reason ?? null,
      });
      if (error !== null) throw error as unknown as Error;
      return { refund: null };
    },
    // #5022: the server has said yes, so a booking opened from the list before
    // it re-reads already shows the new status, not a live Cancel.
    onSuccess: ({ refund }, vars) => {
      if (brandId === null || venueId === null) return;
      queryClient.setQueryData<Reservation[]>(
        venueReservationsKeys.list(brandId, venueId),
        (rows) =>
          rows?.map((row) =>
            row.id === vars.reservationId
              ? { ...row, status: vars.toStatus, refund: refund ?? row.refund }
              : row,
          ),
      );
    },
    // Settled, not success: a refused or timed-out cancel may still have
    // committed server-side, so the list re-reads either way.
    onSettled: () => {
      if (brandId !== null && venueId !== null) {
        void queryClient.invalidateQueries({
          queryKey: venueReservationsKeys.list(brandId, venueId),
        });
      }
    },
  });
}
