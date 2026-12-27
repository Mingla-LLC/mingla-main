import { supabase } from "./supabase";

/**
 * #4931: the one conversation with Mingla about this payment dispute, made on the server if it is not
 * there yet. null: there is none to open (the dispute is over, or its money is not this person's to see).
 */
export async function openDisputeTicket(disputeId: string): Promise<string | null> {
  const { data, error } = await supabase.rpc("dispute_ticket_open_v1", { p_dispute: disputeId });
  if (error) throw new Error(error.message);
  return typeof data === "string" ? data : null;
}
