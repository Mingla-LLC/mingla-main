/**
 * #4931: the ticket a message is on, tried three times. All its columns, not a list: money_only does not
 * exist before 20290325174931, and without it there is no money ticket either.
 */
export async function readTicket(
  // deno-lint-ignore no-explicit-any
  admin: { from(table: string): any },
  ticketId: string,
  waitMs = 300,
  // deno-lint-ignore no-explicit-any
): Promise<{ ticket: Record<string, any> | null; error: string | null }> {
  for (let attempt = 1;; attempt++) {
    const { data, error } = await admin.from("support_tickets").select("*").eq("id", ticketId).maybeSingle();
    if (!error) return { ticket: data ?? null, error: null };
    if (attempt === 3) return { ticket: null, error: String(error.message) };
    await new Promise((resolve) => setTimeout(resolve, waitMs * attempt));
  }
}
