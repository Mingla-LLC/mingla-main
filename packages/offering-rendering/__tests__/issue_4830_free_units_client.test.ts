// MINGLA-INVARIANT: I-FREE-UNITS-SERVER-OWNED | issue #4830 | Clients never compute free tickets: no buy/get arithmetic in packages/offering-rendering, app-mobile/src or mingla-business/src services; the quote line's `free` object (from issue_4830_free_units) is decoded as sent, and a malformed one reads as no offer.
// issue #4830 slice 2 — the client side of the free-ticket contract.
//
// 1. decodeTicketQuoteFree accepts the server's object exactly and refuses
//    anything malformed (null = show no offer, never a guess).
// 2. Gate 2 of I-FREE-UNITS-SERVER-OWNED: a source scan finds no buy/get
//    arithmetic (floor(paid / buy) * get, paid % buy, buy - …) on the clients.
//
// FAILS-ON-REVERT: drop the `r.quantity > r.earnedQty` or reason checks from
// decodeTicketQuoteFree -> "malformed" fails; add `Math.floor(qty / free.buy)`
// to any scanned client file -> the scan fails.

import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";

import { decodeTicketQuoteFree } from "../discountQuote.ts";

const good = {
  quantity: 1,
  earnedQty: 1,
  offerName: "Buy 2, get 1 free",
  buy: 2,
  get: 1,
  addForNext: 2,
  nextFreeQty: 1,
  blocked: false,
  reason: "none",
  outsideCapacity: false,
};

Deno.test("#4830 decodeTicketQuoteFree reads the server object as sent", () => {
  assertEquals(decodeTicketQuoteFree(good), good);
  assertEquals(
    decodeTicketQuoteFree({ ...good, quantity: 0, reason: "buyer_cap" })?.reason,
    "buyer_cap",
  );
  assertEquals(
    decodeTicketQuoteFree({ ...good, quantity: 0, blocked: true, reason: "capacity" })
      ?.blocked,
    true,
  );
});

Deno.test("#4830 decodeTicketQuoteFree refuses malformed input", () => {
  const bad: unknown[] = [
    null,
    undefined,
    "free",
    [],
    { ...good, quantity: -1 },
    { ...good, quantity: 1.5 },
    { ...good, quantity: 3, earnedQty: 1 },
    { ...good, buy: 0 },
    { ...good, get: 0 },
    { ...good, reason: "because" },
    { ...good, blocked: "no" },
    { ...good, offerName: 7 },
    { ...good, addForNext: undefined },
    { ...good, outsideCapacity: undefined },
  ];
  for (const raw of bad) assertEquals(decodeTicketQuoteFree(raw), null, JSON.stringify(raw));
});

// Buy/get arithmetic shapes the scan refuses (self-tested below).
const ARITHMETIC = [
  /\b(?:buy|buyQty|buy_qty)\s*[%*/-]\s*[\w(]/,
  /[\w)]\s*[%*/]\s*(?:free\.)?(?:buy|buyQty|buy_qty|get|getQty|get_qty)\b/,
  /Math\.floor\([^)]*\b(?:buy|buyQty|buy_qty)\b/,
];
const hasArithmetic = (src: string): boolean =>
  ARITHMETIC.some((re) => re.test(src));

Deno.test("#4830 the arithmetic scan catches the shapes it guards", () => {
  assertEquals(hasArithmetic("const n = Math.floor(qty / free.buy) * free.get;"), true);
  assertEquals(hasArithmetic("const left = paid % buy;"), true);
  assertEquals(hasArithmetic("const add = buyQty - (paid % buyQty);"), true);
  assertEquals(hasArithmetic("const add = line.free.addForNext;"), false);
  assertEquals(hasArithmetic('label = `Buy ${free.buy}, get ${free.get} free`;'), false);
  assertEquals(hasArithmetic("x = `Buy ${buy * 2} now`;".replace(/`[^`]*`/g, (t) =>
    [...t.matchAll(/\$\{([^}]*)\}/g)].map((m) => m[1]).join(" ; "))), true);
});

async function* sourceFiles(dir: URL): AsyncGenerator<URL> {
  for await (const entry of Deno.readDir(dir)) {
    if (entry.name === "node_modules" || entry.name === "__tests__" || entry.name.startsWith(".")) {
      continue;
    }
    const child = new URL(entry.name + (entry.isDirectory ? "/" : ""), dir);
    if (entry.isDirectory) yield* sourceFiles(child);
    else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) yield child;
  }
}

Deno.test("#4830 no client computes free tickets (I-FREE-UNITS-SERVER-OWNED gate 2)", async () => {
  const root = new URL("../../../", import.meta.url);
  // Pass 2 widened the scan to every Host and buyer-web source (components,
  // screens, hooks, utils), not only services.
  const dirs = [
    "packages/offering-rendering/",
    "app-mobile/src/",
    "mingla-business/src/",
    "mingla-business/app/",
  ];
  // The one named exemption: the Host editor restates the host's own rule
  // ("Buy 2, get 1 free. Buy 4, get 2 free.") from the numbers being typed.
  // It never decides a buyer's free tickets.
  const EXEMPT = new Set(["mingla-business/src/components/discounts/offerEditorCopy.ts"]);
  const offenders: string[] = [];
  for (const rel of dirs) {
    for await (const file of sourceFiles(new URL(rel, root))) {
      if (EXEMPT.has(file.pathname.slice(root.pathname.length))) continue;
      const src = await Deno.readTextFile(file);
      // Only files that talk about the offer can hold offer arithmetic.
      if (!/\b(?:free|buyQty|getQty|buy_x_get_y)\b/.test(src)) continue;
      for (const raw of src.split("\n")) {
        if (/^\s*(?:\/\/|\/\*|\*)/.test(raw)) continue;
        // Strings, template text and trailing comments are not arithmetic.
        // Template text is dropped but its ${…} expressions are kept: a sum
        // hidden inside a template literal is still arithmetic (pass 2).
        const line = raw
          .replace(/`[^`]*`/g, (tpl) =>
            [...tpl.matchAll(/\$\{([^}]*)\}/g)].map((m) => m[1]).join(" ; "))
          .replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, '""')
          .replace(/\/\/.*$/, "")
          .replace(/\/\*.*?\*\//g, "");
        if (hasArithmetic(line) && /\b(?:free|offer)\b/i.test(src)) {
          if (/\bbuy\b|\bbuyQty\b|\bbuy_qty\b|\bgetQty\b|\bget_qty\b|free\.get\b/.test(line)) {
            offenders.push(`${file.pathname.split("/").slice(-3).join("/")}: ${line.trim()}`);
          }
        }
      }
    }
  }
  assertEquals(offenders, []);
});

// Pass 2: the device-side money sums the spec (§2.2) replaced stay gone.
Deno.test("#4830 §2.2 client money sums read the server", async () => {
  const root = new URL("../../../", import.meta.url);
  const read = (rel: string) => Deno.readTextFile(new URL(rel, root));
  const cart = await read("app-mobile/src/hooks/useTicketCart.ts");
  assertEquals(/unitPriceCents\s*\*\s*\w*\.?quantity/.test(cart), false, "Explorer cart multiplies a price");
  const door = await read("mingla-business/src/components/door/DoorModeScreen.tsx");
  assertEquals(/doorTierUnitPrice\(tier\)\s*\*/.test(door), false, "door screen sums tier prices");
  assertEquals(door.includes("useDoorCashQuote("), true, "door cash reads biz_door_sale_quote");
  const refund = await read("mingla-business/src/services/orderRefundService.ts");
  assertEquals(refund.includes("freeWithOrderLineItemId"), true, "bulk refund sends a free line");
  const detail = await read("mingla-business/app/event/[id]/orders/[oid]/index.tsx");
  assertEquals(detail.includes("line.lineTotalCents"), true, "order detail derives line totals");
  // Pass 3: the door refund amount is the server's quote, never qty x price.
  const doorRefund = await read("mingla-business/src/components/door/DoorRefundSheet.tsx");
  assertEquals(/selectedQty\s*\*/.test(doorRefund), false, "door refund multiplies a price");
  assertEquals(doorRefund.includes("useDoorRefundQuote("), true, "door refund reads issue_4830_door_refund_quote");
});
