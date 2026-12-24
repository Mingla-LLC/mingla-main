/** WEB SHIM for pushDeviceRegistration (#4931): no push on web. Keep the export names in step. */

export const REGISTER_AGAIN_MS = 24 * 60 * 60 * 1000;
export const UNREGISTER_TIMEOUT_MS = 2_000;

export function normalisePushToken(_platform: "ios" | "android", _token: unknown): string | null {
  return null;
}

export function shouldRegister(_last: unknown, _next: unknown, _now: number): boolean {
  return false;
}

export async function syncPushDevice(_reason: "sign_in" | "token" | "foreground"): Promise<void> {}

export function setPushDeviceUser(_next: string | null): void {}

export async function unregisterPushDevice(): Promise<void> {}

export function __resetPushDeviceRegistrationForTests(): void {}
