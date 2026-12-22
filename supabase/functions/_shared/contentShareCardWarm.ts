/**
 * #4969 live check (21 Dec 2026) — draw the link card when the share is made,
 * not while the share sheet waits for it.
 *
 * The share sheet's readiness check used to be the FIRST thing that ever asked
 * for a share version's card, so it waited on the whole build: Host web drew
 * the card from scratch (cover download, compose, JPEG) before the check could
 * answer. A first share took 1.6–2.9 s and sometimes passed the 4 s limit
 * (seven failures in a row at 10:07–10:08 UTC that day). The drawn card is
 * cached immutably at its versioned address, so asking for it once, in the
 * background, right after create turns every later request for it (the
 * readiness check, a chat app's preview fetch) into a cache hit.
 *
 * Fire-and-forget: the create response never waits for this, and a failure
 * here changes nothing (the card is still drawn on first request, as before).
 */

export const CONTENT_SHARE_CARD_ORIGIN = "https://usemingla.com";
/** Mirrors SHARE_PORTRAIT_REVISION in packages/sharing (parity-tested). */
export const CONTENT_SHARE_CARD_REVISION = 2;
const CODE_RE = /^[0-9A-Za-z]{16}$/;

type WaitUntil = (promise: Promise<unknown>) => void;

/**
 * The card's public address. Byte-for-byte the same as
 * `buildSharePortraitUrl` in packages/sharing, which edge code cannot import;
 * a test holds the two together.
 */
export function contentShareCardUrl(code: string, version: number): string | null {
  if (!CODE_RE.test(code) || !Number.isSafeInteger(version) || version < 1) return null;
  return `${CONTENT_SHARE_CARD_ORIGIN}/og/s/${code}/v${version}-r${CONTENT_SHARE_CARD_REVISION}.jpg`;
}

function edgeWaitUntil(): WaitUntil | null {
  const runtime = (globalThis as { EdgeRuntime?: { waitUntil?: WaitUntil } }).EdgeRuntime;
  return typeof runtime?.waitUntil === "function" ? runtime.waitUntil.bind(runtime) : null;
}

/**
 * Ask for the card once so it is drawn and cached. Returns whether a warm was
 * started. Never throws and never delays the caller.
 */
export function warmContentShareCard(
  code: unknown,
  version: unknown,
  fetchImpl: typeof fetch = fetch,
  waitUntil: WaitUntil | null = edgeWaitUntil(),
): boolean {
  if (typeof code !== "string" || typeof version !== "number") return false;
  const url = contentShareCardUrl(code, version);
  if (!url) return false;
  let task: Promise<void>;
  try {
    task = Promise.resolve(fetchImpl(url, { method: "GET", redirect: "manual" }))
      .then((response) => response.arrayBuffer())
      .then(() => undefined)
      .catch(() => undefined);
  } catch {
    return false;
  }
  if (waitUntil) {
    try { waitUntil(task); } catch { /* the task still runs on its own */ }
  }
  return true;
}
