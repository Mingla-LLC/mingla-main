// @ts-nocheck — Deno runtime suite (the package tsc sweep has no Deno globals).
//
// issue #4921 (delta A) — the first launch on the new bundle deletes the OLD
// cover-video disk cache (up to 1 GB), silently, once. The disk is the flag:
// under 1 MiB nothing runs. The clear STARTS in the same tick, before a player
// can exist (Android refuses while any VideoPlayer exists). iOS deletes the whole
// folder through the injected deleter; Android calls the native clear. A failure
// never stops startup and is reported once per install.
//
// MINGLA-INVARIANT: I-4921-NO-VIDEO-DISK-CACHE-WHILE-CLEANUP | issue #4921 | no app code or package turns on useCaching for video while the one-time legacy cache clear exists
// While the one-time clear exists, nothing may write to that cache again: no
// `useCaching: true` in app-mobile/src, mingla-business/src or packages.
//
// FAILS-ON-REVERT: await before starting the clear -> "synchronously" fails; read
// a storage flag first -> "synchronously" fails; run under 1 MiB -> "under 1 MiB"
// fails; report on every launch -> "once" fails; add useCaching:true anywhere ->
// the invariant fails.
//
// Run: deno test --allow-read --no-check packages/offering-rendering/__tests__/issue_4921_legacy_video_cache_cleanup.implementor.test.ts
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";

import {
  LEGACY_VIDEO_CACHE_MIN_BYTES,
  LEGACY_VIDEO_CACHE_REPORT_KEY,
  startLegacyVideoCacheCleanupCore,
} from "../legacyVideoCacheCleanupCore.ts";

const read = (rel: string): string => Deno.readTextFileSync(new URL(rel, import.meta.url));
const strip = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

const MIB = 1024 * 1024;

function rig(opts: {
  platform: string;
  size: number | (() => number);
  clear?: () => Promise<unknown>;
  del?: () => Promise<unknown>;
  report?: (e: unknown, c: Record<string, string>) => void;
  store?: Map<string, string>;
}) {
  const calls: string[] = [];
  const reports: { error: unknown; context: Record<string, string> }[] = [];
  const store = opts.store ?? new Map<string, string>();
  const deps = {
    app: "explorer" as const,
    platform: opts.platform,
    getCacheSizeBytes: typeof opts.size === "function" ? opts.size : () => opts.size as number,
    clearNativeCache: () => {
      calls.push("clearNative");
      return opts.clear ? opts.clear() : Promise.resolve();
    },
    deleteIosCacheDirectory: () => {
      calls.push("deleteIos");
      return opts.del ? opts.del() : Promise.resolve();
    },
    report: (error: unknown, context: Record<string, string>) => {
      if (opts.report) opts.report(error, context);
      reports.push({ error, context });
    },
    storage: {
      getItem: (k: string) => Promise.resolve(store.get(k) ?? null),
      setItem: (k: string, v: string) => {
        store.set(k, v);
        return Promise.resolve();
      },
    },
  };
  return { deps, calls, reports, store };
}

Deno.test("happy: iOS at or above 1 MiB runs only the folder deleter", async () => {
  const r = rig({ platform: "ios", size: 300 * MIB });
  assertEquals(startLegacyVideoCacheCleanupCore(r.deps), "started");
  await flush();
  assertEquals(r.calls, ["deleteIos"]);
});

Deno.test("happy: Android runs only the native clearVideoCacheAsync", async () => {
  const r = rig({ platform: "android", size: 5 * MIB });
  startLegacyVideoCacheCleanupCore(r.deps);
  await flush();
  assertEquals(r.calls, ["clearNative"]);
});

Deno.test("adversarial: the clear is called SYNCHRONOUSLY, before start() returns", () => {
  const ios = rig({ platform: "ios", size: 2 * MIB });
  startLegacyVideoCacheCleanupCore(ios.deps);
  assertEquals(ios.calls, ["deleteIos"], "no await before the call");
  const android = rig({ platform: "android", size: 2 * MIB });
  startLegacyVideoCacheCleanupCore(android.deps);
  assertEquals(android.calls, ["clearNative"]);
});

Deno.test("adversarial: under 1 MiB (the cache library's marker files) nothing is called", async () => {
  assertEquals(LEGACY_VIDEO_CACHE_MIN_BYTES, MIB);
  for (const size of [0, 4096, MIB - 1, NaN]) {
    const r = rig({ platform: "ios", size });
    assertEquals(startLegacyVideoCacheCleanupCore(r.deps), "skip");
    await flush();
    assertEquals(r.calls, []);
    assertEquals(r.reports.length, 0);
  }
  assertEquals(rig({ platform: "android", size: MIB }).deps.getCacheSizeBytes(), MIB);
});

Deno.test("adversarial: a rejection is reported once, and never again once the key is set", async () => {
  const store = new Map<string, string>();
  const boom = () => Promise.reject(new Error("disk busy"));
  const first = rig({ platform: "ios", size: 9 * MIB, del: boom, store });
  startLegacyVideoCacheCleanupCore(first.deps);
  await flush();
  assertEquals(first.reports.length, 1);
  assertEquals(first.reports[0].context.app, "explorer");
  assertEquals(first.reports[0].context.platform, "ios");
  assertEquals(first.reports[0].context.reason, "clear_rejected");
  assertEquals(store.get(LEGACY_VIDEO_CACHE_REPORT_KEY), "1");
  // next launch: the clear is tried again, but the failure is not reported again
  const second = rig({ platform: "ios", size: 9 * MIB, del: boom, store });
  startLegacyVideoCacheCleanupCore(second.deps);
  await flush();
  assertEquals(second.calls, ["deleteIos"], "the next launch retries");
  assertEquals(second.reports.length, 0, "no second report");
});

Deno.test("adversarial: a size read that throws, a deleter that throws and a reporter that throws are contained", async () => {
  const a = rig({ platform: "ios", size: () => { throw new Error("native gone"); } });
  assertEquals(startLegacyVideoCacheCleanupCore(a.deps), "skip");
  await flush();
  assertEquals(a.reports[0].context.reason, "size_read_failed");

  const b = rig({ platform: "android", size: 3 * MIB, clear: () => { throw new Error("sync throw"); } });
  startLegacyVideoCacheCleanupCore(b.deps);
  await flush();
  assertEquals(b.reports[0].context.reason, "clear_threw");

  const c = rig({
    platform: "ios",
    size: 3 * MIB,
    del: () => Promise.reject(new Error("x")),
    report: () => { throw new Error("sentry down"); },
  });
  startLegacyVideoCacheCleanupCore(c.deps); // must not throw
  await flush();
});

Deno.test("the web file is a no-op that imports nothing (no expo-video in a web bundle)", () => {
  const web = strip(read("../legacyVideoCacheCleanup.ts"));
  assert(!/\bimport\b/.test(web), "no imports at all");
  assert(!/expo-video/.test(web));
  const native = strip(read("../legacyVideoCacheCleanup.native.ts"));
  assert(/clearVideoCacheAsync/.test(native) && /getCurrentVideoCacheSize/.test(native));
  // F-1 (I-MOR-0827): AsyncStorage is never a module-scope import of the package;
  // it is loaded lazily on the failure path, like themeMotionPauseStore.ts.
  assert(!/^\s*import\s[^;]*["']@react-native-async-storage\/async-storage["']/m.test(native), "no top-level AsyncStorage import");
  assert(/await import\("@react-native-async-storage\/async-storage"\)/.test(native), "loaded lazily");
  assert(/storage: lazyStorage,/.test(native));
  const core = strip(read("../legacyVideoCacheCleanupCore.ts"));
  assert(!/\bimport\b/.test(core), "the core is import-free");
});

Deno.test("source gate: both _layout files start the cleanup at module scope, after Sentry.init", () => {
  for (const [rel, app] of [
    ["../../../app-mobile/app/_layout.tsx", "explorer"],
    ["../../../mingla-business/app/_layout.tsx", "host"],
  ] as const) {
    const src = strip(read(rel));
    const initAt = src.indexOf("Sentry.init(");
    const callAt = src.indexOf("startLegacyVideoCacheCleanup({");
    assert(initAt > 0 && callAt > initAt, `${rel}: after Sentry.init`);
    // module scope: the call starts a line and sits before the first component
    assert(/\nstartLegacyVideoCacheCleanup\(\{/.test(src), `${rel}: top-level statement`);
    assert(callAt < src.indexOf("function RootLayout"), `${rel}: before any component`);
    assert(src.includes(`app: "${app}"`));
    // [TEST-MOD #4921] Host keeps the iOS folder delete behind its platform
    // split (src/utils/platformFileSystem.native.ts) so expo-file-system never
    // reaches the eager web chunk; _layout hands that function over by name.
    const deleterSrc = app === "host"
      ? strip(read("../../../mingla-business/src/utils/platformFileSystem.native.ts"))
      : src;
    if (app === "host") {
      assert(/deleteIosCacheDirectory: deleteLegacyExpoVideoCacheAsync,/.test(src), `${rel}: hands over the native deleter`);
      assert(!/expo-file-system/.test(src), `${rel}: no expo-file-system in the web boot path`);
    }
    assert(/deleteAsync\(`\$\{cacheDirectory\}expo-video-cache`,\s*\{\s*idempotent: true,?\s*\}\)/.test(deleterSrc), `${rel}: iOS folder delete`);
    assert(/reportNonFatal\("legacy-video-cache", error, context\)/.test(src));
  }
});

// ── invariant: nothing writes to the cache again ────────────────────────────
function walk(dir: URL, out: string[]): void {
  for (const entry of Deno.readDirSync(dir)) {
    if (entry.name === "node_modules" || entry.name === "__tests__" || entry.name.startsWith(".")) continue;
    const child = new URL(entry.name + (entry.isDirectory ? "/" : ""), dir);
    if (entry.isDirectory) walk(child, out);
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(child.pathname);
  }
}

Deno.test("I-4921-NO-VIDEO-DISK-CACHE-WHILE-CLEANUP: no useCaching:true anywhere in app code or packages", () => {
  const files: string[] = [];
  for (const root of ["../../../app-mobile/src/", "../../../mingla-business/src/", "../../"]) {
    walk(new URL(root, import.meta.url), files);
  }
  assert(files.length > 100, "the scan really walked the trees");
  // Line-based comment removal: a `/*` inside a line comment must not hide code.
  const code = (text: string): string =>
    text.split("\n").filter((line) => !/^\s*(\/\/|\{\/\*|\*|\/\*)/.test(line)).join("\n");
  const offenders = files.filter((f) => /useCaching\s*:\s*true/.test(code(Deno.readTextFileSync(f))));
  assertEquals(offenders, []);
});
