/**
 * #4656 — web twin of installSecureRandom.native.ts. Browsers already provide
 * `crypto.randomUUID`, so nothing is installed and the polyfill stays out of
 * the web entry.
 */
export {};
