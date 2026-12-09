// @ts-nocheck — Deno-runtime source-contract suite; mingla-business's tsc has no Deno globals.
//
// Issue #4832 E6 — Host's share sheet and the Explorer share sheet are a
// mirrored pair. Their failure vocabulary (copy, kind-aware final line, which
// causes may Retry, how a rejection is read) and their status → reason mapping
// must stay byte-identical, so a 400 is final and a 429 says "too many shares"
// in both apps.
//
//   deno test --no-check --allow-read mingla-business/src/components/ui/__tests__/issue_4832_share_failure_mirror.test.ts
//
// FAILS-ON-REVERT: edit either sheet's block between the SHARE-FAILURE-MIRROR
// markers, or either adapter's `reasonForStatus`, without the other.

const root = new URL("../../../../../", import.meta.url);
const read = (path: string) => Deno.readTextFile(new URL(path, root));

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function between(source: string, start: string, end: string): string {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  assert(from !== -1 && to !== -1, `missing ${start} … ${end}`);
  return source.slice(from, to + end.length);
}

Deno.test("#4832 the two share sheets carry the same failure block", async () => {
  const explorer = between(await read("app-mobile/src/components/share/UnifiedShareProvider.tsx"), "// SHARE-FAILURE-MIRROR:start", "// SHARE-FAILURE-MIRROR:end");
  const host = between(await read("mingla-business/src/components/ui/ShareModalContent.tsx"), "// SHARE-FAILURE-MIRROR:start", "// SHARE-FAILURE-MIRROR:end");
  assert(explorer === host, "the failure blocks differ between Explorer and Host");
  assert(/invalid: "This one can't be shared right now\."/.test(host), "the final 400 line");
  assert(/rate_limited: "You've shared a lot in a short time\. Try again in a few minutes\."/.test(host), "the 429 line");
  assert(/new Set<ShareFailureReason>\(\['unavailable', 'timeout', 'network', 'unknown'\]\)/.test(host), "only changeable causes retry");
});

Deno.test("#4832 the two adapters map statuses to reasons identically", async () => {
  const block = (source: string) => between(source, "const reasonForStatus = (status: number | null): ShareFailureReason =>", "    : 'unknown';");
  const network = (source: string) => between(source, "const isNetworkFailure = (error: unknown): boolean => {", "\n};");
  const explorer = await read("app-mobile/src/services/contentShareAdapter.ts");
  const host = await read("mingla-business/src/services/contentShareAdapter.ts");
  assert(block(explorer) === block(host), "reasonForStatus differs");
  assert(network(explorer) === network(host), "isNetworkFailure differs");
  assert(/status === 400 \? 'invalid'/.test(block(host)) && /status === 429 \? 'rate_limited'/.test(block(host)), "400 and 429 have their own reasons");
});

Deno.test("#4832 Host stops waiting at 8 s and offers the link-only fallback only for an outage", async () => {
  const host = await read("mingla-business/src/components/ui/ShareModalContent.tsx");
  assert(/const SHARE_PREPARE_TIMEOUT_MS = 8000;/.test(host), "8 s prepare timeout");
  assert(/reject\(Object\.assign\(new Error\('share_create_failed:timeout'\), \{ reason: 'timeout' \}\)\), SHARE_PREPARE_TIMEOUT_MS\)/.test(host), "the timer rejects as timeout");
  assert(/const LINK_FALLBACK_FAILURES = new Set<ShareFailureReason>\(\['unavailable', 'unknown'\]\);/.test(host), "fallback only for unavailable/unknown");
  assert(/if \(LINK_FALLBACK_FAILURES\.has\(reason\)\) \{/.test(host), "the fallback reads that set");
});
