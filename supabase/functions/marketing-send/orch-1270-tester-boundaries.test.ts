// A text the old night rule had held when it was removed (#4931) is picked up and sent, however many
// times it had waited; one that is finished, or that already reached a provider, is not.
import { assertEquals } from "jsr:@std/assert@1";
import { shouldSkipDispatchedRecipient } from "./index.ts";

Deno.test({ name: "only finished or already sent rows are skipped", sanitizeResources: false, sanitizeOps: false, fn: () => {
  const row = (status: string, provider_message_id: string | null = null, attempt_count = 0) => ({ status, provider_message_id, attempt_count });
  assertEquals(shouldSkipDispatchedRecipient(row("deferred", null, 99)), false);
  assertEquals(shouldSkipDispatchedRecipient(row("queued", "SM1")), true);
  for (const done of ["sent", "delivered", "failed", "unsubscribed"]) assertEquals(shouldSkipDispatchedRecipient(row(done)), true, done);
} });
