// #4847 S10: the follow-on answer from growth-tools-report (no imports, so the node tests load it alone).

/** The only shape trusted from the server: available, and (when issued) a same-site /apply link. */
export function readFollowOnAnswer(body: unknown): { available: boolean; url: string | null } {
  const f = body && typeof body === 'object' ? (body as { follow_on?: unknown }).follow_on : null
  if (!f || typeof f !== 'object' || (f as { available?: unknown }).available !== true) return { available: false, url: null }
  const url = (f as { url?: unknown }).url
  return {
    available: true,
    url: typeof url === 'string' && /^\/apply\/[a-z0-9-]{1,80}\?t=[A-Za-z0-9_-]{43}&ep=tool_report$/.test(url) ? url : null,
  }
}
