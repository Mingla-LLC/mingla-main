// #4959 Admin texts (D3, D4) — what the SMS provider actually answered, seen without changing the adapter.
//
// The shared SMS adapter reports every provider trouble as one code (provider_unavailable), whether the request
// never left, was refused, or may already have been accepted. A retry is only safe for the first two, so the drain
// runs each send inside observeCall(): every provider HTTP call made during that send is passed straight through and
// its answer (status and body, or the thrown error) is written into that send's own slot. The slot belongs to the
// call (AsyncLocalStorage), never to a phone number, so two campaigns texting the same number at the same moment in
// one isolate each read their own answer. Nothing is changed on the way.
import { AsyncLocalStorage } from "node:async_hooks";

export type ProviderObservation =
  | { kind: "threw"; message: string }
  | { kind: "http"; status: number; body: string };

type Slot = { observation: ProviderObservation | null };
const slots = new AsyncLocalStorage<Slot>();

/** Run one send and return what the provider answered during it (null when no provider call was seen). */
export async function observeCall<T>(fn: () => Promise<T>): Promise<{ result: T; observation: ProviderObservation | null }> {
  const slot: Slot = { observation: null };
  const result = await slots.run(slot, fn);
  return { result, observation: slot.observation };
}

/** Write an answer into the current send's slot (the fetch wrapper below, and test fakes). Outside a send: ignored. */
export function recordObservation(observation: ProviderObservation): void {
  const slot = slots.getStore();
  if (slot) slot.observation = observation;
}

/**
 * An SMS provider call, told by its host: Twilio's API host, or a Termii host (the adapter's configured
 * TERMII_BASE_URL is a Termii host). Only the SMS adapter calls these hosts from this function.
 */
function isSmsProviderCall(url: string): boolean {
  let host = "";
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  return host === "api.twilio.com" || host.includes("termii");
}

/** A fetch that passes SMS provider calls through to `inner` and records their answer; everything else untouched. */
export function observeSmsFetch(inner: typeof fetch): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!isSmsProviderCall(url) || !slots.getStore()) return await inner(input, init);
    try {
      const response = await inner(input, init);
      const body = await response.clone().text().catch(() => "");
      recordObservation({ kind: "http", status: response.status, body: body.slice(0, 2000) });
      return response;
    } catch (error) {
      recordObservation({ kind: "threw", message: error instanceof Error ? error.message : String(error) });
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
