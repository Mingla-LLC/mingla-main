// MINGLA-INVARIANT: I-4888-ORDERS-FEED-SINGLE | issue #4888 | Business code opens a realtime channel bound to table "orders" only in src/realtime/ordersFeed.ts, and the orders feed and stripe-status channels are named without Date.now() or Math.random().
/**
 * I-4888-ORDERS-FEED-SINGLE (declared on the line above).
 *
 * @why  About 17 Home hook instances each opened their own unfiltered orders
 *       channel with a unique name; every order change fanned out into ~17
 *       invalidations that cancelled and restarted reads until Postgres
 *       statement timeouts took Host Home down.
 * @enforced-by this test (greps every non-test .ts/.tsx under src/ and app/).
 *
 * Scope note: other tables' channels are out of #4888's scope (spec §2) and
 * are not checked for unique names here.
 */

import { readdirSync, readFileSync, statSync } from "fs";
import path from "path";

import { describe, expect, test } from "@jest/globals";

const ROOT = path.resolve(__dirname, "../../..");
const FEED = path.join("src", "realtime", "ordersFeed.ts");
const STABLE_NAME_FILES = [
  FEED,
  path.join("src", "realtime", "stripeStatusChannel.ts"),
  path.join("src", "hooks", "useBrandStripeStatus.ts"),
];

const walk = (dir: string, out: string[] = []): string[] => {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "__tests__" || name.startsWith(".")) continue;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(full);
  }
  return out;
};

/** Drop // and block comments so prose about the old bug cannot trip the grep. */
const stripComments = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

/** True when the source opens a channel AND binds postgres_changes to orders. */
const opensOrdersChannel = (src: string): boolean => {
  const code = stripComments(src);
  return /\.channel\(/.test(code) && /table:\s*["'`]orders["'`]/.test(code);
};

const usesUniqueNonce = (src: string): boolean =>
  /Date\.now\(\)|Math\.random\(\)/.test(stripComments(src));

describe("I-4888-ORDERS-FEED-SINGLE", () => {
  test("detector self-test: it flags a per-hook orders channel and ignores comments", () => {
    expect(
      opensOrdersChannel(
        'supabase.channel(`x-${Date.now()}`).on("postgres_changes", { table: "orders" }, f)',
      ),
    ).toBe(true);
    expect(opensOrdersChannel('// supabase.channel(x) table: "orders"')).toBe(false);
    expect(usesUniqueNonce("const n = `a-${Date.now()}`;")).toBe(true);
    expect(usesUniqueNonce("/* Date.now() */ const n = 'a';")).toBe(false);
  });

  test("only src/realtime/ordersFeed.ts opens an orders channel", () => {
    const files = [...walk(path.join(ROOT, "src")), ...walk(path.join(ROOT, "app"))];
    expect(files.length).toBeGreaterThan(100); // the walk really saw the app
    const offenders = files
      .filter((f) => opensOrdersChannel(readFileSync(f, "utf8")))
      .map((f) => path.relative(ROOT, f));
    expect(offenders).toEqual([FEED]);
  });

  test.each(STABLE_NAME_FILES)("%s names its channel without Date.now()/Math.random()", (rel) => {
    expect(usesUniqueNonce(readFileSync(path.join(ROOT, rel), "utf8"))).toBe(false);
  });
});
