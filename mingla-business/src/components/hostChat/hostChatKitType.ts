/**
 * #4734 — the kit's type only (no run-time code). Screens and holders import it
 * with `import type`, so the kit never joins a route chunk or `__common`.
 */
export type HostChatKit = typeof import("./kit");
