/**
 * #4656 — web twin of installRuntimePolyfills.native.ts. Browsers provide
 * `crypto.randomUUID` and `Intl.Segmenter`, so nothing is installed and
 * neither polyfill enters the web entry.
 */
export {};
