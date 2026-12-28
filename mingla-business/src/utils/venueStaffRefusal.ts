/**
 * What `venue-order-staff` said when it refused.
 *
 * `functions.invoke` turns every refusal into the same "non-2xx status code"
 * error. The function already sends the exact staff-facing sentence in the
 * body's `message`, so this reads it. It never invents one: an unreadable body
 * falls back to the SDK's own error.
 */
interface StaffRefusal extends Error {
  /** True only when `message` is the server's own sentence. */
  serverWords?: boolean;
}

export async function staffError(error: unknown): Promise<Error> {
  const context = (error as { context?: unknown } | null)?.context;
  if (context !== null && typeof context === "object") {
    const response = context as { json?: () => Promise<unknown> };
    if (typeof response.json === "function") {
      try {
        const parsed = (await response.json()) as {
          message?: unknown;
          error?: unknown;
        };
        const message = typeof parsed.message === "string" && parsed.message.trim()
          ? parsed.message.trim()
          : null;
        if (message !== null) {
          const surfaced: StaffRefusal = new Error(message);
          surfaced.name = typeof parsed.error === "string" ? parsed.error : "Error";
          surfaced.serverWords = true;
          return surfaced;
        }
      } catch {
        // Body already read, or not JSON. Fall through to the SDK's error.
      }
    }
  }
  return error as Error;
}

/** The server's sentence, or `fallback` when the server did not send one. */
export function staffRefusalWords(error: Error | null, fallback: string): string {
  return (error as StaffRefusal | null)?.serverWords === true && error !== null
    ? error.message
    : fallback;
}

/**
 * Words for money that was sent for closing and came back as an error. A
 * refusal is a refusal. With no answer nobody knows, so it says so (#5022).
 */
export function staffMoneyErrorWords(error: Error | null): string {
  const status = (error as { context?: { status?: unknown } } | null)?.context?.status;
  return staffRefusalWords(
    error,
    typeof status === "number" && status >= 400 && status < 500
      ? "That didn't go through. Try it again."
      : "We didn't hear back, so that may have gone through. Check the tab before you try again.",
  );
}
