/**
 * #5022: every word about a refund on the Till, in Checks and on Close the day
 * (the approved wording). A leaf, so Close the day can load it on its own.
 */
export const REFUND_COPY = {
  // The last two words hold together (\u00a0), so none is left alone on a line.
  sentToast: "Refund sent. It can take a few days to reach the\u00a0guest.",
  sent: (amount: string): string => `Refund sent, ${amount}`,
  sentShort: "Refund sent",
  sentBody: "It can take a few days to reach the guest.",
  done: (amount: string): string => `Refunded, ${amount}`,
  doneShort: "Refunded",
  failed: "Refund didn’t go through",
  failedBody: (amount: string): string => `The guest still needs their ${amount} back.`,
  // The provider was asked and has not answered: the money may still reach the guest.
  checking: (provider: "stripe" | "paystack"): string =>
    `We’re still checking this refund with ${provider === "paystack" ? "Paystack" : "Stripe"}. Don’t pay the guest again\u00a0yet.`,
  giveBack: "Give it back another way",
  tryAgain: "Try the card again",
  // Orders, under failedBody: word for word what the server answers to a try.
  tooSmall: "This is too small to go back on the card. Give it to the guest another way, then contact Mingla support to close it.",
  // The same, once Stripe takes no more refunds of the payment.
  cardClosed: "This can’t go back on the card. Give it to the guest another way, then contact Mingla support to close it.",
  giveBackTitle: (amount: string): string => `Give ${amount} back`,
  giveBackBody: "This stops the card refund for good, so the guest can’t be paid twice.",
  chosen: "Chosen",
  gaveBack: (amount: string): string => `I gave ${amount} back`,
  gaveBackToast: "Saved. The guest has been paid\u00a0back.",
  toSort: (n: number): string => `${n} ${n === 1 ? "refund" : "refunds"} to sort out`,
  // Close the day's export: the card refund was paid after the money was given back another way.
  paidAfter: "Card refund also went through",
  // Close the day
  cardRefunds: "Card refunds",
  returned: "Refunds that didn’t go\u00a0through",
  cashRefunds: "Cash refunds",
  machineRefunds: "Card machine refunds",
  stillClose: "You can still close the day.",
} as const;
