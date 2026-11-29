// MINGLA-INVARIANT: I-4656-ONE-SECURE-ID-OWNER-EXPLORER | issue #4656 | In the Explorer app, secure random IDs come only from lib/secureId (installed at app entry); no other non-web file calls crypto.randomUUID or getRandomValues or hand-builds a UUID, and every generator yields a strict v4 UUID with crypto removed.
// @ts-nocheck — Deno-runtime suite; app-mobile's tsc sweep has no Deno globals.
//
// #4656 — Hermes has no crypto.randomUUID; Deno (like Node) always has it, so
// the phone branch of every ID maker never ran in CI. These cases remove
// `globalThis.crypto`, serve `require("react-native-get-random-values")` from a
// fake that installs only getRandomValues (what the real polyfill does), and
// check every importable generator against the strict v4 pattern. The source
// scan covers the generators whose modules need React Native to load.
//
// FAILS-ON-REVERT: drop the v4 bit setting in lib/secureId and SC-1 fails;
// restore mergeMessages' Math.random fallback and the no-source case fails;
// re-add a hand-built UUID or a randomUUID/getRandomValues call anywhere under
// src/ or app/ and the scan fails; drop the entry install and the entry case fails.

const STRICT_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const ROOT = new URL("../../../", import.meta.url);
const realCrypto = globalThis.crypto;
const realGetRandomValues = realCrypto.getRandomValues.bind(realCrypto);
const realWarn = console.warn;

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function setCrypto(value: unknown): void {
  Object.defineProperty(globalThis, "crypto", { configurable: true, writable: true, value });
}

/** Hermes profile: no crypto; the polyfill (if present) installs getRandomValues only. */
function hermes(polyfill: "installs" | "missing"): () => void {
  setCrypto(undefined);
  console.warn = () => undefined;
  globalThis.require = (spec: string) => {
    if (spec !== "react-native-get-random-values") throw new Error(`unexpected require(${spec})`);
    if (polyfill === "missing") throw new Error("NativeModule.RNGetRandomValues is null");
    setCrypto({ getRandomValues: realGetRandomValues });
    return {};
  };
  return () => {
    setCrypto(realCrypto);
    delete globalThis.require;
    console.warn = realWarn;
  };
}

/** Run `mint` and count Math.random calls made by it alone. */
function withoutMathRandom<T>(mint: () => T): T {
  const original = Math.random;
  let calls = 0;
  Math.random = () => {
    calls += 1;
    return original();
  };
  try {
    return mint();
  } finally {
    Math.random = original;
    assert(calls === 0, `Math.random was called ${calls} times`);
  }
}

function expectStrictDistinct(mint: () => string, count: number): void {
  const seen = new Set<string>();
  for (let i = 0; i < count; i += 1) {
    const value = mint();
    assert(STRICT_V4.test(value), `not a strict v4 uuid: ${value}`);
    seen.add(value);
  }
  assert(seen.size === count, `expected ${count} distinct ids, got ${seen.size}`);
}

function throwsUnavailable(mint: () => unknown): void {
  let caught: unknown = null;
  try {
    withoutMathRandom(mint);
  } catch (error) {
    caught = error;
  }
  assert(String(caught).includes("secure_random_unavailable"), `expected secure_random_unavailable, got ${caught}`);
}

Deno.test("#4656 SC-1 Hermes + polyfill: 1,000 distinct strict v4 UUIDs, never Math.random", async () => {
  const restore = hermes("installs");
  try {
    const owner = await import("../secureId.ts");
    withoutMathRandom(() => expectStrictDistinct(owner.newUuid, 1000));
    assert(owner.secureRandomBytes(32).length === 32, "32 secure bytes");
    assert(owner.UUID_V4_PATTERN.source === STRICT_V4.source, "exported pattern is the strict one");
  } finally {
    restore();
  }
});

Deno.test("#4656 SC-1 getRandomValues only (no randomUUID): strict v4 UUIDs", async () => {
  setCrypto({ getRandomValues: realGetRandomValues });
  try {
    const owner = await import("../secureId.ts");
    withoutMathRandom(() => expectStrictDistinct(owner.newUuid, 1000));
  } finally {
    setCrypto(realCrypto);
  }
});

Deno.test("#4656 SC-1 no secure source: throws secure_random_unavailable, never a value", async () => {
  const restore = hermes("missing");
  try {
    const owner = await import("../secureId.ts");
    throwsUnavailable(owner.newUuid);
    throwsUnavailable(() => owner.secureRandomBytes(16));
  } finally {
    restore();
  }
});

Deno.test("#4656 SC-2 importable Explorer generators yield strict v4 UUIDs on the phone path", async () => {
  const { createClientMessageId } = await import("../../utils/mergeMessages.ts");
  const { venueCheckoutUuid, venueCheckoutCartKey } = await import("../../payments/venueOfferCheckoutFlow.ts");
  setCrypto({ getRandomValues: realGetRandomValues });
  try {
    withoutMathRandom(() => expectStrictDistinct(createClientMessageId, 200));
    withoutMathRandom(() => expectStrictDistinct(venueCheckoutUuid, 200));
    assert(/^[A-Za-z0-9_-]{32,64}$/.test(venueCheckoutCartKey()), "cart key still matches the server pattern");
  } finally {
    setCrypto(realCrypto);
  }
  const restore = hermes("missing");
  try {
    throwsUnavailable(createClientMessageId);
    throwsUnavailable(venueCheckoutUuid);
  } finally {
    restore();
  }
});

// --- SC-14: the source scan ---------------------------------------------------

const OWNERS = new Set(["src/lib/secureId.ts", "src/lib/secureRandomSafe.ts"]);
const FORBIDDEN: Array<[string, RegExp]> = [
  ["crypto.randomUUID", /randomUUID/],
  ["crypto.getRandomValues", /getRandomValues/],
  ["hand-built v4 template", /4xxx-yxxx/],
  ["fixed -4000-8000- UUID", /-4000-8000-/],
  ["Math.random hex", /Math\.random\(\)\.toString\(16/],
];

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .filter((line) => !line.trim().startsWith("//"))
    .join("\n");
}

export function scanSource(file: string, source: string): string[] {
  if (OWNERS.has(file)) return [];
  const code = stripComments(source);
  return FORBIDDEN.filter(([, pattern]) => pattern.test(code)).map(
    ([label]) => `${file}: ${label} outside lib/secureId`,
  );
}

async function walk(relativeDir: string): Promise<string[]> {
  const out: string[] = [];
  for await (const entry of Deno.readDir(new URL(`${relativeDir}/`, ROOT))) {
    if (entry.name === "node_modules" || entry.name === "__tests__") continue;
    const child = `${relativeDir}/${entry.name}`;
    if (entry.isDirectory) out.push(...(await walk(child)));
    else if (/\.(ts|tsx|js|jsx)$/.test(entry.name) && !/\.web\.(ts|tsx|js|jsx)$/.test(entry.name)) out.push(child);
  }
  return out;
}

Deno.test("#4656 SC-14 no non-owner, non-web Explorer file mints its own id", async () => {
  const files = [...(await walk("src")), ...(await walk("app"))];
  assert(files.length > 500, `scan saw only ${files.length} files`);
  const failures: string[] = [];
  for (const file of files) {
    failures.push(...scanSource(file, await Deno.readTextFile(new URL(file, ROOT))));
  }
  assert(failures.length === 0, `hand-made ids outside lib/secureId:\n${failures.join("\n")}`);
});

Deno.test("#4656 SC-14 self-test: a planted fallback is caught", () => {
  const planted = [
    "const id = globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(16)}-0000-4000-8000-000000000000`;",
    "return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, f);",
    "crypto.getRandomValues(bytes);",
    "const r = Math.random().toString(16).slice(2);",
  ];
  for (const line of planted) {
    assert(scanSource("src/services/someNewService.ts", line).length > 0, `missed: ${line}`);
    assert(scanSource("app/new.tsx", line).length > 0, `missed in app/: ${line}`);
  }
  assert(scanSource("src/lib/secureId.ts", planted[0]).length === 0, "the owner is exempt");
});

Deno.test("#4656 SC-12 (source half) the app entry installs the polyfills before expo-router", async () => {
  const pkg = JSON.parse(await Deno.readTextFile(new URL("package.json", ROOT)));
  assert(pkg.main === "index.js", `package.json main is ${pkg.main}`);
  assert(pkg.dependencies["react-native-get-random-values"], "direct react-native-get-random-values dependency");
  assert(pkg.dependencies["@formatjs/intl-segmenter"], "direct @formatjs/intl-segmenter dependency");
  const entry = await Deno.readTextFile(new URL("index.js", ROOT));
  const install = entry.indexOf('import "./src/lib/installRuntimePolyfills"');
  assert(install >= 0 && install < entry.indexOf('import "expo-router/entry"'), "install runs before expo-router");
  const native = stripComments(await Deno.readTextFile(new URL("src/lib/installRuntimePolyfills.native.ts", ROOT)));
  assert(/ensureSecureRandom\(\)/.test(native), "native install runs ensureSecureRandom");
  assert(/@formatjs\/intl-segmenter\/polyfill-force/.test(native), "native install loads the segmenter polyfill");
  assert(/typeof[^\n]*Segmenter[^\n]*!== "function"/.test(native), "segmenter polyfill only when missing");
  const web = stripComments(await Deno.readTextFile(new URL("src/lib/installRuntimePolyfills.ts", ROOT)));
  assert(!/secureRandomSafe|react-native-get-random-values|intl-segmenter/.test(web), "web twin installs nothing");
});

Deno.test("#4656 P3 present-but-broken native module: raw 'Native module not found' maps to secure_random_unavailable", async () => {
  setCrypto({
    getRandomValues: () => {
      throw new Error("Native module not found");
    },
  });
  try {
    const owner = await import("../secureId.ts");
    throwsUnavailable(owner.newUuid);
    throwsUnavailable(() => owner.secureRandomBytes(16));
  } finally {
    setCrypto(realCrypto);
  }
});
