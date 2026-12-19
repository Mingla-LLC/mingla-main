// #4959 Admin texts (D3, D4) — what the SMS provider actually answered, seen without changing the adapter.
//
// The shared SMS adapter reports every provider trouble as one code (provider_unavailable), whether the request
// never left, was refused, or may already have been accepted. A retry is only safe for the first two, so this module
// passes every provider HTTP call straight through and only writes down, per destination number, what came back:
// the HTTP status and body, or the error the call threw. The text drain reads it once per send (takeObservation).
// Nothing is changed on the way: the request, the response and any thrown error reach the adapter as they were.

export type ProviderObservation =
  | { kind: "threw"; message: string }
  | { kind: "http"; status: number; body: string };

const seen = new Map<string, ProviderObservation>();

/** Tests (and the fetch wrapper below) record what a provider answered for one number. */
export function recordObservation(phone: string, observation: ProviderObservation): void {
  seen.set(phone, observation);
}

/** The last answer for this number, read once (a later send never sees a stale one). */
export function takeObservation(phone: string): ProviderObservation | null {
  const observation = seen.get(phone) ?? null;
  seen.delete(phone);
  return observation;
}

/** Forget any answer for this number before a send starts. */
export function clearObservation(phone: string): void {
  seen.delete(phone);
}

function smsRecipient(url: string, body: unknown): string | null {
  try {
    if (/api\.twilio\.com\/.+\/Messages\.json$/.test(url)) {
      const params = body instanceof URLSearchParams ? body : new URLSearchParams(String(body ?? ""));
      return params.get("To");
    }
    if (/\/api\/sms\/send$/.test(url) && typeof body === "string") {
      const to = (JSON.parse(body) as { to?: unknown }).to;
      return typeof to === "string" ? to : null;
    }
  } catch {
    return null;
  }
  return null;
}

/** A fetch that passes SMS provider calls through to `inner` and records their answer; everything else untouched. */
export function observeSmsFetch(inner: typeof fetch): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const to = smsRecipient(url, init?.body);
    if (to === null) return await inner(input, init);
    try {
      const response = await inner(input, init);
      const body = await response.clone().text().catch(() => "");
      recordObservation(to, { kind: "http", status: response.status, body: body.slice(0, 2000) });
      return response;
    } catch (error) {
      recordObservation(to, { kind: "threw", message: error instanceof Error ? error.message : String(error) });
      throw error;
    }
  }) as typeof fetch;
}

let installed = false;

/** Wrap the global fetch once, so the SMS adapter's provider calls are observed. */
export function installSmsFetchObserver(): void {
  if (installed) return;
  installed = true;
  globalThis.fetch = observeSmsFetch(globalThis.fetch.bind(globalThis));
}
