/**
 * issue #4934 (conductor review) — one failure, one message.
 *
 * On the tickets step the discount-code field used to print its own
 * "Couldn't get your price. Try again." line while the shared price-check
 * notice printed "Couldn't check the price." with Try again: two error lines
 * for one failure. Mounts the REAL cart-bound code field (open, as on desktop)
 * beside the REAL notice, gated exactly as the three tickets screens gate it,
 * and asserts the buyer reads exactly one failure message. The field's
 * code-specific messages are untouched, and the field used on its own (no
 * shared notice) still says the price failed.
 */
import React from "react";
import { Text } from "react-native";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

jest.mock("../../../analytics/discountAnalytics", () => ({
  captureDiscountEvent: jest.fn(),
}));
jest.mock("../../ui/Button", () => {
  const { Pressable } = require("react-native");
  return {
    Button: (props: { label: string; onPress: () => void }) => (
      <Pressable
        testID={`btn-${props.label}`}
        accessibilityRole="button"
        accessibilityLabel={props.label}
        onPress={props.onPress}
      />
    ),
  };
});

type Node = { props: Record<string, unknown>; children: Array<Node | string> };
type Renderer = {
  root: { findAllByType: (type: unknown) => Node[] };
  unmount: () => void;
};
const TestRenderer = require("react-test-renderer") as {
  create: (node: React.ReactElement) => Renderer;
  act: (fn: () => Promise<void> | void) => Promise<void>;
};
const { act } = TestRenderer;

import { CartProvider, useCart } from "../CartContext";
import {
  CheckoutDiscountCodeField,
  DiscountCodeField,
} from "../DiscountCodeField";
import QuoteFailureNotice from "../QuoteFailureNotice";
import { useQuoteFailureNoticeWanted } from "../useSteadyQuote";

const textOf = (node: Node | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");
const texts = (tree: Renderer): string[] =>
  tree.root.findAllByType(Text).map(textOf);
const FAILURE = /couldn.t (check|get) (the|your) price/i;

let cart: ReturnType<typeof useCart> | null = null;

/** The tickets screen's order summary: code field open, notice on intent. */
const TicketsSummary: React.FC = () => {
  cart = useCart();
  const wanted = useQuoteFailureNoticeWanted();
  return (
    <>
      <CheckoutDiscountCodeField collapsible={false} surface="web_event" />
      {wanted ? <QuoteFailureNotice /> : null}
    </>
  );
};

const mount = async (): Promise<Renderer> => {
  let tree!: Renderer;
  await act(async () => {
    tree = TestRenderer.create(
      <CartProvider>
        <TicketsSummary />
      </CartProvider>,
    );
  });
  await act(async () => {
    cart!.setLineQuantity({
      ticketTypeId: "tt-1",
      ticketName: "General admission",
      unitPrice: 50,
      unitPriceAllIn: 50,
      currency: "NGN",
      isFree: false,
      quantity: 1,
    });
  });
  return tree;
};

describe("#4934 a failed price check with the code field open", () => {
  it.each(["network", "timeout", "refused"] as const)(
    "a %s failure shows exactly one failure message, with Try again",
    async (kind) => {
      const tree = await mount();
      await act(async () => cart!.setQuoteState(null, "error", null, kind));
      const failures = texts(tree).filter((t) => FAILURE.test(t));
      expect(failures).toEqual(["Couldn't check the price."]);
      expect(texts(tree).join(" | ")).not.toMatch(/couldn.t get your price/i);
      tree.unmount();
    },
  );

  it("too many code tries shows exactly one rate-limit sentence, with Try again", async () => {
    const tree = await mount();
    await act(async () =>
      cart!.setQuoteState(null, "error", "rate_limited", "rate_limited"),
    );
    const all = texts(tree);
    expect(all.filter((t) => /too many (code )?tries/i.test(t))).toEqual([
      "Too many code tries. Wait a few minutes.",
    ]);
    expect(all.filter((t) => FAILURE.test(t))).toEqual([]);
    const retry = (tree.root as unknown as {
      findAll: (p: (n: Node) => boolean) => Node[];
    }).findAll((n) => n.props.testID === "btn-Try again");
    expect(retry.length).toBeGreaterThan(0);
    tree.unmount();
  });

  it("the field on its own (no shared notice) still says the price failed", async () => {
    let tree!: Renderer;
    await act(async () => {
      tree = TestRenderer.create(
        <DiscountCodeField
          surface="web_event"
          value={null}
          quote={null}
          quoteStatus="error"
          onApply={() => undefined}
          onRemove={() => undefined}
        />,
      );
    });
    expect(texts(tree).filter((t) => FAILURE.test(t))).toEqual([
      "Couldn't get your price. Try again.",
    ]);
    tree.unmount();
  });

  it("the field on its own still says too many tries", async () => {
    let tree!: Renderer;
    await act(async () => {
      tree = TestRenderer.create(
        <DiscountCodeField
          surface="web_event"
          value={null}
          quote={null}
          quoteStatus="error"
          quoteErrorCode="rate_limited"
          onApply={() => undefined}
          onRemove={() => undefined}
        />,
      );
    });
    expect(texts(tree)).toContain("Too many tries. Wait a few minutes.");
    tree.unmount();
  });
});
