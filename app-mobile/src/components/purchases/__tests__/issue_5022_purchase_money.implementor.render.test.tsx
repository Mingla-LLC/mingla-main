/**
 * #5022: a guest's own purchase shows the server's money lines, in their own
 * language. Runs under app-mobile/jest.issue2774.render.cjs.
 * FAILS ON REVERT: write the words in English here, or take the discount off
 * a line that is already discounted.
 */
import React from "react";
import examples from "@mingla/offering-rendering/orderMoneyLines.examples.json";
import { readOrderMoneyLines } from "@mingla/offering-rendering/orderMoneyLines";

let mockLanguage = "en";
jest.mock("react-i18next", () => ({
  useTranslation: () => ({
    i18n: { language: mockLanguage },
    t: (key: string, options: Record<string, string> = {}) => {
      const file = jest.requireActual(`../../../i18n/locales/${mockLanguage}/discounts.json`);
      const text = key.split(".").reduce<unknown>((node, part) => (node as Record<string, unknown>)?.[part], file);
      if (typeof text !== "string") throw new Error(`missing words: ${key}`);
      return text.replace(/\{\{(\w+)\}\}/g, (_all, name: string) => options[name] ?? "");
    },
  }),
}));

import { PurchaseMoneyLines } from "../PurchaseMoneyLines";

const TestRenderer =
  // @ts-expect-error react-test-renderer ships without declarations here.
  require("react-test-renderer") as typeof import("react-test-renderer");

const show = (raw: unknown): string => {
  const money = readOrderMoneyLines(raw);
  if (money === null) throw new Error("not readable");
  let tree!: import("react-test-renderer").ReactTestRenderer;
  TestRenderer.act(() => { tree = TestRenderer.create(<PurchaseMoneyLines money={money} />); });
  const out = JSON.stringify(tree.toJSON()).replaceAll("US$", "$"); // some locales name the dollar
  TestRenderer.act(() => tree.unmount());
  return out;
};

describe("#5022 purchase money lines", () => {
  afterEach(() => { mockLanguage = "en"; });

  it("shows paid prices, each discount once and the order total", () => {
    const out = show(examples.ticket);
    for (const part of ["$70.00", "$100.00", "Full price", "Harmattan ten (HARMA10)", "−$10.00", "You paid", "$92.69", "Refunded", "−$20.00"]) {
      expect(out).toContain(part);
    }
    expect(out.split("Happy hour: ").length).toBe(2);
  });

  it("a part-paid plan never says it is paid", () => {
    const out = show(examples.paymentPlan);
    expect(out).toContain("Order total");
    expect(out).toContain("Still to pay");
    expect(out).not.toContain("You paid");
  });

  it("speaks the guest's language, with no English left in the labels", () => {
    mockLanguage = "fr";
    const out = show(examples.ticket);
    expect(out).toContain("Plein tarif");
    expect(out).toContain("Tu as payé");
    for (const english of ["Full price", "You paid", "Refunded", "Fees and tax"]) expect(out).not.toContain(english);
  });

  it("shows naira for a naira order", () => {
    expect(show({ ...examples.ticket, currency: "NGN" })).toMatch(/₦\s?92\.69/);
  });
});
