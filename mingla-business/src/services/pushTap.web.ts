/** WEB SHIM for pushTap (#4931): no push on web. Keep the export names in step. */

export function openHostPush(_data: unknown, _router: unknown): void {}

export function holdHostPush(_data: unknown, _userId: string | null): void {}

export function replayHeldHostPush(_userId: string, _open: (data: never) => void): void {}

export const HELD_PUSH_TTL_MS = 24 * 60 * 60 * 1000;
