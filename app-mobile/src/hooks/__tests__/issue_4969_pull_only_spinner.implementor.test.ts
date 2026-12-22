// @ts-nocheck — Deno-runtime suite (deno2-discovered lane); app-mobile's tsc sweep has no Deno globals.
/* eslint-disable import/no-unresolved -- Deno-discovered suite; Expo ESLint does not resolve URL imports. */
// MINGLA-INVARIANT: I-4969-PULL-ONLY-SPINNER | issue #4969 | in app-mobile a RefreshControl's refreshing is true only between a user's pull and that refresh settling (usePullToRefresh); no refreshing={...isFetching/isRefetching/isLoading...} anywhere, and ProgramScreen has no refreshing prop.
/**
 * Issue #4969 (item 8) — Purchases (and Earnings, Creator, Offer, Creator
 * setup, Stays, Help, Local, Trip balance) opened with a big empty gap: the
 * iOS refresh spinner was bound to a background refetch, so it started "on"
 * at first layout and left its inset behind.
 *
 *   deno test --allow-read --no-check app-mobile/src/hooks/__tests__/issue_4969_pull_only_spinner.implementor.test.ts
 *
 * FAILS-ON-REVERT: bind any of the nine screens' spinner to isFetching /
 * isRefetching again, give ProgramScreen back a `refreshing` prop, or drop
 * the unmount / reject handling in the core.
 */
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";

import { runPullRefresh } from "../pullToRefreshCore.ts";

Deno.test("#4969 the spinner is on only from the pull until the refresh settles", async () => {
  const states: boolean[] = [];
  let finish!: () => void;
  const refresh = () => new Promise<void>((resolve) => (finish = resolve));
  const done = runPullRefresh(refresh, (v) => states.push(v), () => true, () => {});
  assertEquals(states, [true]);
  finish();
  await done;
  assertEquals(states, [true, false]);
});

Deno.test("#4969 a failed or throwing refresh still stops the spinner", async () => {
  const states: boolean[] = [];
  const errors: unknown[] = [];
  await runPullRefresh(() => Promise.reject(new Error("offline")), (v) => states.push(v), () => true, (e) => errors.push(e));
  assertEquals(states, [true, false]);
  assertEquals(errors.length, 1);
  const states2: boolean[] = [];
  await runPullRefresh(() => { throw new Error("sync"); }, (v) => states2.push(v), () => true, () => {});
  assertEquals(states2, [true, false]);
});

Deno.test("#4969 nothing is written after unmount", async () => {
  const states: boolean[] = [];
  let mounted = true;
  let finish!: () => void;
  const done = runPullRefresh(() => new Promise<void>((r) => (finish = r)), (v) => states.push(v), () => mounted, () => {});
  mounted = false;
  finish();
  await done;
  assertEquals(states, [true]);
});

const read = (rel: string) => Deno.readTextFileSync(new URL(rel, import.meta.url));
const NINE = {
  purchases: "../../../app/purchases/index.tsx",
  earnings: "../../components/wallet/EarningsWalletScreen.tsx",
  creatorHome: "../../../app/creator/index.tsx",
  contract: "../../../app/creator/contract/[contractId].tsx",
  creatorSetup: "../../../app/creator/setup/index.tsx",
  stays: "../../components/discover/StaysContent.tsx",
  help: "../../components/support/HelpSupportScreen.tsx",
  local: "../../../app/local/index.tsx",
  tripBalance: "../../../app/trip-balance/[orderId].tsx",
};
const BOUND_TO_BACKGROUND = /refreshing=\{[^}]*(isFetching|isRefetching|isLoading)/;

Deno.test("#4969 none of the nine screens binds the spinner to a background fetch", () => {
  for (const [name, rel] of Object.entries(NINE)) {
    const src = read(rel);
    assert(!BOUND_TO_BACKGROUND.test(src), `${name}: refreshing bound to a background fetch`);
    assert(!/refreshing=\{(?!pull\.refreshing\})/.test(src), `${name}: refreshing not from usePullToRefresh`);
  }
});

Deno.test("#4969 ProgramScreen owns the pull spinner and has no refreshing prop", () => {
  const src = read("../../components/programs/ProgramUi.tsx");
  assert(src.includes("usePullToRefresh(onRefresh ?? noRefresh)"));
  assert(src.includes("refreshing={pull.refreshing} onRefresh={pull.onRefresh}"));
  assert(!/^\s*refreshing\?: boolean;/m.test(src));
  assert(/onRefresh\?: \(\) => Promise<unknown>;/.test(src));
});

Deno.test("#4969 Purchases adds no automatic inset of its own", () => {
  const src = read("../../../app/purchases/index.tsx");
  assert(src.includes('contentInsetAdjustmentBehavior="never"'));
  assert(src.includes("paddingTop: insets.top + 18"));
});

function walk(dir: URL, out: string[]) {
  for (const entry of Deno.readDirSync(dir)) {
    if (entry.name === "node_modules" || entry.name === "__tests__") continue;
    const child = new URL(entry.name + (entry.isDirectory ? "/" : ""), dir);
    if (entry.isDirectory) walk(child, out);
    else if (/\.(tsx?|jsx?)$/.test(entry.name) && !/\.test\./.test(entry.name)) out.push(child.pathname);
  }
}

Deno.test("#4969 app-wide: no RefreshControl spinner bound to a background fetch", () => {
  const files: string[] = [];
  walk(new URL("../../", import.meta.url), files);
  walk(new URL("../../../app/", import.meta.url), files);
  const offenders = files.filter((f) => BOUND_TO_BACKGROUND.test(Deno.readTextFileSync(f)));
  assertEquals(offenders, []);
});
