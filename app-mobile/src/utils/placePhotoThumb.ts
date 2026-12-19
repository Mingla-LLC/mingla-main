/**
 * Issue #1636 — the thumb derivation now lives in `packages/place-photo-thumb`
 * so Explorer, Host and Admin share ONE implementation. This file keeps the
 * original import path (and its tests) working. Do not add logic here.
 */
export * from "../../../packages/place-photo-thumb/src/index.ts";
