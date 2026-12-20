/**
 * A Stripe Charge id. Cards produce `ch_…`; Link, Cash App, Klarna, bank
 * debits and other non-card methods produce `py_…`. Both are Charge objects
 * (`object: "charge"`) and are retrieved and refunded the same way.
 * Mirrors the SQL shape `^(ch|py)_[A-Za-z0-9]+$` used by the paid-identity
 * functions (migration 20290309100000).
 */
const STRIPE_CHARGE_ID = /^(ch|py)_[A-Za-z0-9]+$/;

export function isStripeChargeId(value: unknown): boolean {
  return typeof value === "string" && STRIPE_CHARGE_ID.test(value);
}

/**
 * Prefix-only routing test, for code that routes a stored provider reference
 * by its kind rather than validating it (the payout fee reader).
 */
export function hasStripeChargePrefix(value: string): boolean {
  return value.startsWith("ch_") || value.startsWith("py_");
}
