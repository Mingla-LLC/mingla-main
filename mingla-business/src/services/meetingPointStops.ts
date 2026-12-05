/**
 * issue #3281 3e — which of an experience's stops are "I'll send it" (the
 * brand team reads every stop row). Loaded on demand by useMeetingPointStops,
 * so neither the orders list nor the order screen carries it at boot.
 */
import { supabase } from "./supabase";

export interface HostSendsStop {
  id: string;
  stopOrder: number;
  placeName: string;
}

/**
 * The experience's "I'll send it" stops, in order (the brand team reads every
 * stop row). Empty → the experience needs no meeting point. Throws on error.
 */
export const fetchHostSendsStops = async (eventId: string): Promise<HostSendsStop[]> => {
  const { data, error } = await supabase
    .from("experience_stops")
    .select("id, stop_order, place_name")
    .eq("event_id", eventId)
    .eq("address_visibility", "host_sends")
    .order("stop_order", { ascending: true });
  if (error) throw error;
  return ((data ?? []) as Array<{ id: string; stop_order: number; place_name: string | null }>).map(
    (row) => ({
      id: row.id,
      stopOrder: row.stop_order,
      placeName: (row.place_name ?? "").trim(),
    }),
  );
};
