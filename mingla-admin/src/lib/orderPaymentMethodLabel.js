// #4830 — how an order was paid, for the order drawer. `orders.payment_method`
// is the sales channel ("online_card" for every online payment, Paystack bank
// transfers included); `stripe_payment_method_type` is the instrument the
// provider reported, so it wins when it names a non-card instrument.
// Mirrors mingla-business `orderPaymentMethodLabel` (Admin cannot import it).
const INSTRUMENT_LABELS = {
  bank_transfer: "Bank transfer",
  bank: "Bank account",
  ussd: "USSD",
  direct_debit: "Direct debit",
  card: "Card",
  card_present: "Card",
};

export function orderPaymentMethodLabel(order) {
  const instrument = order?.stripe_payment_method_type;
  if (instrument && Object.hasOwn(INSTRUMENT_LABELS, instrument)) return INSTRUMENT_LABELS[instrument];
  if (order?.payment_method === "online_card") return "Card";
  return order?.payment_method ?? null;
}
