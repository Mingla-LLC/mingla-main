// Issue #4931: before a friend or pair alert goes out, ask whether either person
// has blocked the other. If the question cannot be answered, nothing is sent and
// it is logged.
// Every sender gives its caller one fixed answer, sent or not, so the answer never
// says there is a block. What really happened is only in the log.

interface BlockReader {
  rpc(
    name: string,
    args: Record<string, unknown>,
  ): PromiseLike<{ data: unknown; error: unknown }>;
}

/** True only when the check ran and there is no block either way. */
export async function mayAlertEachOther(
  // deno-lint-ignore no-explicit-any
  client: any,
  user1: string,
  user2: string,
  sender: string,
): Promise<boolean> {
  try {
    const { data, error } = await (client as BlockReader)
      .rpc("has_block_between", { user1, user2 });
    if (error || typeof data !== "boolean") {
      console.error(`[${sender}] block check failed, nothing sent:`, error ?? "no answer");
      return false;
    }
    if (data) console.log(`[${sender}] blocked, nothing sent`);
    return !data;
  } catch (err) {
    console.error(`[${sender}] block check failed, nothing sent:`, err);
    return false;
  }
}
