// @ts-nocheck — #4238 test helper (not a suite). app-mobile has no jest; this
// loads a REAL app-mobile source module under Deno by rewriting each import
// specifier to a data: URL fake, and serving lazy require()s from the same
// table. Each load gets a fresh module instance (unique URL).
let loadCounter = 0;

const toB64 = (text: string): string => {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
};

/**
 * Fakes every caller gets unless it passes its own. Kept to modules no #4238 /
 * #4226 case asserts on; every other import still needs an explicit fake (the
 * harness refuses an unknown import, on purpose).
 *
 * #4764: appsFlyerService remembers a Guest list only RSVP invite link from a
 * OneLink (./pendingRsvpInvite). Calls are recorded on
 * globalThis.__AF4238_PENDING_RSVP_INVITES for a case that wants to look.
 */
const DEFAULT_FAKES: Record<string, Record<string, unknown>> = {
  // #4912 — the ad-funnel module appsFlyerService requires lazily.
  "./explorerFunnelAnalytics": {
    noteInstallConversion: (...args: unknown[]) => {
      const g = globalThis as Record<string, unknown>;
      const calls = (g.__AF4912_INSTALL_NOTES ??= []) as unknown[][];
      calls.push(args);
    },
    holdLinkCity: (...args: unknown[]) => {
      const g = globalThis as Record<string, unknown>;
      const calls = (g.__AF4912_LINK_CITIES ??= []) as unknown[][];
      calls.push(args);
      return Promise.resolve();
    },
  },
  "./pendingRsvpInvite": {
    rememberPendingRsvpInvite: (...args: unknown[]) => {
      const g = globalThis as Record<string, unknown>;
      const calls = (g.__AF4238_PENDING_RSVP_INVITES ??= []) as unknown[][];
      calls.push(args);
    },
  },
};

/**
 * @param relFromAppMobile e.g. "src/services/appsFlyerService.ts"
 * @param fakes specifier → module namespace object ({ default, ...named })
 */
export async function loadWithFakes(
  relFromAppMobile: string,
  callerFakes: Record<string, Record<string, unknown>>,
): Promise<Record<string, any>> {
  const fakes = { ...DEFAULT_FAKES, ...callerFakes };
  const root = new URL("../../../", import.meta.url);
  let src = await Deno.readTextFile(new URL(relFromAppMobile, root));
  const id = ++loadCounter;
  const registry = `__AF4238_FAKES_${id}`;
  (globalThis as Record<string, unknown>)[registry] = fakes;
  (globalThis as Record<string, unknown>).__DEV__ = false;
  (globalThis as Record<string, unknown>).require = (spec: string) => {
    const fake = fakes[spec];
    if (!fake) throw new Error(`harness: no fake for require(${spec})`);
    return fake;
  };
  src = src.replace(
    /from\s+(['"])([^'"]+)\1/g,
    (_m, _q, spec: string) => {
      const fake = fakes[spec];
      if (!fake) throw new Error(`harness: no fake for import ${spec}`);
      const names = Object.keys(fake).filter((k) => k !== "default");
      const body = [
        `const m = globalThis[${JSON.stringify(registry)}][${JSON.stringify(spec)}];`,
        `export default m.default;`,
        ...names.map((n) => `export const ${n} = m[${JSON.stringify(n)}];`),
      ].join("\n");
      return `from "data:application/javascript;base64,${toB64(body)}"`;
    },
  );
  return await import(`data:application/typescript;base64,${toB64(`${src}\n// load ${id}\n`)}`);
}

export const flush = async (n = 6): Promise<void> => {
  for (let i = 0; i < n; i += 1) await Promise.resolve();
};
