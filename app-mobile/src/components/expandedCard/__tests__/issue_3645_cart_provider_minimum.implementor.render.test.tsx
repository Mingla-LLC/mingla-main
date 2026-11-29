/**
 * Issue #3645 (bundle C) — the Explorer ticket cart when the charge after
 * discounts is above zero but below the payment provider's minimum.
 *
 * The server's quote carries `providerMinimum: { minCents, currency }`. The
 * mounted cart must:
 *   - show the shared sentence (with or without "Remove the code"),
 *   - hold Pay (the button AND the press handler itself),
 *   - drop the notice and the hold as soon as the quote changes or errors,
 *   - do the same on the 409 review sheet when its quote carries the field.
 *
 * Red on revert of the `providerMinimumNotice` / `reviewProviderMinimumNotice`
 * block or either handler guard in TicketCartSheet.tsx.
 * Runs under app-mobile/jest.issue2774.render.cjs.
 */
import {
  makeTicketCartProps,
  mockTicketQuote,
  mountTicketCart,
  renderedText,
  TestRenderer,
  updateTicketCart,
} from "./issue_3859_ticket_cart_session_harness";
import { ticketProviderMinimumCopy } from "@mingla/offering-rendering/ticketProviderMinimum";

type Renderer = ReturnType<typeof TestRenderer.create>;

const signedIn = {
  buyerUserId: "account-3645",
  buyerName: "Seth Explorer",
  buyerEmail: "seth@example.test",
  buyerPhone: "+15555550123",
  initialQuantity: 1,
};

const FLOOR = { minCents: 10000, currency: "NGN" };

const CODE_DISCOUNT = {
  discountId: "code-3645",
  kind: "code",
  name: "FRIENDS",
  amountMinor: 94000,
};

/** ₦1,000 list, a ₦940 code: ₦60 to pay, below Paystack's ₦100 floor. */
const belowFloorQuote = (overrides: Record<string, unknown> = {}) => ({
  kind: "quote",
  currency: "NGN",
  lines: [],
  listSubtotalCents: 100000,
  discountCents: 94000,
  netSubtotalCents: 6000,
  dueTodayNetCents: 6000,
  dueTodayListCents: 100000,
  installmentSchedule: null,
  discounts: [CODE_DISCOUNT],
  codeOutcome: { status: "applied", reason: null, required: null, replaced: [] },
  notices: [],
  quoteDigest: "digest-3645",
  quoteListDigest: "list-digest-3645",
  feesCents: 0,
  taxCents: 0,
  buyerTotalCents: 6000,
  calculationId: null,
  subtotalCents: 6000,
  totalCents: 6000,
  providerMinimum: FLOOR,
  ...overrides,
});

/** The same basket priced at or above the floor: no field. */
const payableQuote = () => {
  const { providerMinimum: _dropped, ...rest } = belowFloorQuote({
    discounts: [],
    codeOutcome: { status: "none", reason: null, required: null },
    discountCents: 0,
    netSubtotalCents: 100000,
    dueTodayNetCents: 100000,
    buyerTotalCents: 100000,
    subtotalCents: 100000,
    totalCents: 100000,
    quoteDigest: "digest-3645-payable",
  });
  return rest;
};

const hostNodes = (renderer: Renderer, testID: string) =>
  renderer.root.findAll(
    (node) => typeof node.type === "string" && node.props.testID === testID,
  );

const noticeText = (renderer: Renderer, testID: string): string | null => {
  const [node] = hostNodes(renderer, testID);
  if (node === undefined) return null;
  return node
    .findAll((child) => typeof child.type === "string")
    .flatMap((child) =>
      child.children.filter((c): c is string => typeof c === "string"),
    )
    .join("");
};

const acceptTerms = (renderer: Renderer): void => {
  const terms = renderer.root
    .findAllByProps({ accessibilityRole: "checkbox" })
    .filter((node) => typeof node.type === "string")
    .find((node) => String(node.props.accessibilityLabel ?? "").length > 40);
  if (terms === undefined) throw new Error("no terms checkbox");
  TestRenderer.act(() => {
    terms.props.onPress();
  });
};

/** The sticky Pay / continue button (the only one with a busy state). */
const payButton = (renderer: Renderer) => {
  const [cta] = renderer.root.findAll(
    (node) =>
      typeof node.type === "string" &&
      (node.props.accessibilityState as { busy?: unknown } | undefined)
        ?.busy !== undefined,
  );
  if (cta === undefined) throw new Error("no pay button");
  return cta;
};

/**
 * Whether the button DRAWS disabled: the sheet adds `ctaButtonDisabled`
 * (opacity 0.5) from `ctaDisabled`, separately from the press-disabled state.
 */
const looksDisabled = (node: { props: { style?: unknown } }): boolean => {
  const raw =
    typeof node.props.style === "function"
      ? (node.props.style as (state: { pressed: boolean }) => unknown)({
          pressed: false,
        })
      : node.props.style;
  const flat = (value: unknown): unknown[] =>
    Array.isArray(value) ? value.flatMap(flat) : [value];
  return flat(raw).some(
    (entry) =>
      entry !== null &&
      typeof entry === "object" &&
      (entry as { opacity?: unknown }).opacity === 0.5,
  );
};

const press = (node: { props: { onPress: () => void } }): void => {
  TestRenderer.act(() => {
    node.props.onPress();
  });
};

afterEach(() => {
  mockTicketQuote.data = null;
  mockTicketQuote.error = null;
});

describe("issue #3645 — cart below the payment provider's minimum", () => {
  test("a code quote below the floor shows the code sentence and holds Pay", () => {
    mockTicketQuote.data = belowFloorQuote();
    const onCheckout = jest.fn();
    const renderer = mountTicketCart(
      makeTicketCartProps({ ...signedIn, onCheckout }),
    );
    acceptTerms(renderer);

    const expected = ticketProviderMinimumCopy(FLOOR, { withCode: true });
    expect(noticeText(renderer, "cart-provider-minimum-notice")).toBe(expected);
    expect(expected).toContain("100.00");
    expect(expected).toContain("Remove the code or add more tickets.");
    const [notice] = hostNodes(renderer, "cart-provider-minimum-notice");
    expect(
      notice!.findAll(
        (node) =>
          typeof node.type === "string" &&
          node.props.accessibilityRole === "alert",
      ),
    ).toHaveLength(1);

    const cta = payButton(renderer);
    expect(cta.props.disabled).toBe(true);
    expect(cta.props.accessibilityState.disabled).toBe(true);
    // ...and it draws disabled, not as a live Pay button.
    expect(looksDisabled(cta)).toBe(true);
    // The handler itself refuses, not only the button.
    press(cta);
    expect(onCheckout).not.toHaveBeenCalled();
  });

  test("control: the same cart at or above the floor has no notice and pays", () => {
    mockTicketQuote.data = payableQuote();
    const onCheckout = jest.fn();
    const renderer = mountTicketCart(
      makeTicketCartProps({ ...signedIn, onCheckout }),
    );
    acceptTerms(renderer);

    expect(hostNodes(renderer, "cart-provider-minimum-notice")).toHaveLength(0);
    const cta = payButton(renderer);
    expect(cta.props.disabled).toBe(false);
    expect(cta.props.accessibilityState.disabled).toBe(false);
    expect(looksDisabled(cta)).toBe(false);
    press(cta);
    expect(onCheckout).toHaveBeenCalledTimes(1);
  });

  test("a sale or automatic discount (no code) says only to add tickets", () => {
    mockTicketQuote.data = belowFloorQuote({
      discounts: [{ ...CODE_DISCOUNT, kind: "automatic", name: "Early bird" }],
      codeOutcome: { status: "none", reason: null, required: null },
    });
    const renderer = mountTicketCart(makeTicketCartProps(signedIn));

    const text = noticeText(renderer, "cart-provider-minimum-notice");
    expect(text).toBe(ticketProviderMinimumCopy(FLOOR, { withCode: false }));
    expect(text).toContain("Add more tickets to continue.");
    expect(text).not.toContain("code");
  });

  test("the notice and the hold follow the quote: removing the code clears both", () => {
    mockTicketQuote.data = belowFloorQuote();
    const onCheckout = jest.fn();
    const props = makeTicketCartProps({ ...signedIn, onCheckout });
    const renderer = mountTicketCart(props);
    acceptTerms(renderer);
    expect(hostNodes(renderer, "cart-provider-minimum-notice")).toHaveLength(1);
    expect(looksDisabled(payButton(renderer))).toBe(true);
    expect(payButton(renderer).props.accessibilityState.disabled).toBe(true);

    // Code removed (or tickets added): the new quote has no floor.
    mockTicketQuote.data = payableQuote();
    updateTicketCart(renderer, { ...props });

    expect(hostNodes(renderer, "cart-provider-minimum-notice")).toHaveLength(0);
    expect(
      renderedText(renderer).some((line) => line.includes("payment provider")),
    ).toBe(false);
    const cta = payButton(renderer);
    expect(cta.props.disabled).toBe(false);
    expect(cta.props.accessibilityState.disabled).toBe(false);
    expect(looksDisabled(cta)).toBe(false);
    press(cta);
    expect(onCheckout).toHaveBeenCalledTimes(1);
  });

  test("an errored quote never keeps a stale floor on screen", () => {
    mockTicketQuote.data = belowFloorQuote();
    const props = makeTicketCartProps(signedIn);
    const renderer = mountTicketCart(props);
    expect(hostNodes(renderer, "cart-provider-minimum-notice")).toHaveLength(1);

    // react-query keeps the last data on an errored refetch.
    mockTicketQuote.error = new Error("quote_failed");
    updateTicketCart(renderer, { ...props });

    expect(hostNodes(renderer, "cart-provider-minimum-notice")).toHaveLength(0);
    expect(
      renderedText(renderer).some((line) => line.includes("payment provider")),
    ).toBe(false);
  });

  test("a malformed floor is dropped, never shown as a made-up amount", () => {
    for (const providerMinimum of [
      { minCents: "10000", currency: "NGN" },
      { minCents: -1, currency: "NGN" },
      { minCents: 10000, currency: "naira" },
      null,
      [],
    ]) {
      mockTicketQuote.data = belowFloorQuote({ providerMinimum });
      const renderer = mountTicketCart(makeTicketCartProps(signedIn));
      expect(hostNodes(renderer, "cart-provider-minimum-notice")).toHaveLength(0);
    }
  });
});

describe("issue #3645 — the 409 review sheet below the floor", () => {
  const reviewOutcome = (quote: unknown) => ({
    outcome: "review" as const,
    review: {
      kind: "review_required" as const,
      detail: "price_changed" as const,
      quote: quote as never,
      previousTotalCents: 100000,
    },
  });

  test("a review quote below the floor says why and refuses accept", () => {
    mockTicketQuote.data = payableQuote();
    const onCheckout = jest.fn();
    const renderer = mountTicketCart(
      makeTicketCartProps({
        ...signedIn,
        onCheckout,
        terminalOutcome: reviewOutcome(belowFloorQuote()),
      }),
    );

    expect(noticeText(renderer, "cart-review-provider-minimum-notice")).toBe(
      ticketProviderMinimumCopy(FLOOR, { withCode: true }),
    );
    const [accept] = hostNodes(renderer, "cart-review-accept");
    expect(accept!.props.disabled).toBe(true);
    expect(accept!.props.accessibilityState.disabled).toBe(true);
    expect(looksDisabled(accept!)).toBe(true);
    press(accept!);
    expect(onCheckout).not.toHaveBeenCalled();
  });

  test("control: a payable review quote accepts", () => {
    mockTicketQuote.data = payableQuote();
    const onCheckout = jest.fn();
    const renderer = mountTicketCart(
      makeTicketCartProps({
        ...signedIn,
        onCheckout,
        terminalOutcome: reviewOutcome(payableQuote()),
      }),
    );

    expect(
      hostNodes(renderer, "cart-review-provider-minimum-notice"),
    ).toHaveLength(0);
    const [accept] = hostNodes(renderer, "cart-review-accept");
    expect(accept!.props.disabled).toBe(false);
    expect(looksDisabled(accept!)).toBe(false);
    press(accept!);
    expect(onCheckout).toHaveBeenCalledTimes(1);
  });
});
