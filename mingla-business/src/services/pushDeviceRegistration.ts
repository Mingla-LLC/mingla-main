/**
 * #4931 — tell Mingla's server about this phone, for our own push sender.
 * OneSignal still shows and opens pushes; this only reports the address.
 *
 * Silent by rule: the server functions may not exist when an update arrives, so
 * no call here throws, blocks start-up or blocks sign-out.
 */

import { AppState, Platform } from "react-native";

import {
  onPushSubscriptionToken,
  readPushRegistrationState,
  whenOneSignalReady,
} from "./oneSignalService";
import { supabase } from "./supabase";

const SDK_READY_TIMEOUT_MS = 20_000;
export const REGISTER_AGAIN_MS = 24 * 60 * 60 * 1000;
export const UNREGISTER_TIMEOUT_MS = 2_000;

export interface PushDevice {
  userId: string;
  platform: "ios" | "android";
  token: string;
  permission: "granted" | "denied" | "not_determined";
  build: string | null;
}

export type RegisterReason = "sign_in" | "token" | "foreground";

/** iOS addresses are lowercase hex; anything the server would refuse is dropped. */
export function normalisePushToken(platform: "ios" | "android", token: unknown): string | null {
  if (typeof token !== "string" || /\s/.test(token) || token.length < 32 || token.length > 4096) return null;
  if (platform !== "ios") return token;
  return /^[0-9a-f]{32,400}$/i.test(token) ? token.toLowerCase() : null;
}

/** Pure: something changed, or a day has passed since it was last reported. */
export function shouldRegister(
  last: (PushDevice & { at: number }) | null,
  next: PushDevice,
  now: number,
): boolean {
  if (last === null) return true;
  return (
    last.userId !== next.userId ||
    last.token !== next.token ||
    last.permission !== next.permission ||
    last.build !== next.build ||
    now - last.at >= REGISTER_AGAIN_MS
  );
}

let token: string | null = null;
let userId: string | null = null;
let last: (PushDevice & { at: number }) | null = null;
/** The server has no such function: stop asking until the next launch. */
let unavailable = false;
let watching = false;
let queue: Promise<void> = Promise.resolve();

function platform(): "ios" | "android" | null {
  return Platform.OS === "ios" || Platform.OS === "android" ? Platform.OS : null;
}

function installedBuild(): string | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const identity = require("./appVersionIdentity") as { getInstalledNativeBuildVersion: () => string | null };
    return identity.getInstalledNativeBuildVersion();
  } catch {
    return null;
  }
}

async function register(): Promise<void> {
  const os = platform();
  const me = userId;
  if (os === null || me === null || unavailable) return;
  const address = normalisePushToken(os, token);
  if (address === null || !(await whenOneSignalReady(SDK_READY_TIMEOUT_MS))) return;
  const state = await readPushRegistrationState();
  const next: PushDevice = { userId: me, platform: os, token: address, permission: state.permission, build: installedBuild() };
  if (!shouldRegister(last, next, Date.now())) return;
  const { data } = await supabase.auth.getSession();
  if (data.session?.user?.id !== me || userId !== me) return;
  const { error } = await supabase.rpc("register_push_device", {
    p_app: "business",
    p_platform: os,
    p_token: address,
    p_permission: next.permission,
    p_app_build: next.build,
  });
  if (error) {
    if (error.code === "PGRST202") unavailable = true;
    return;
  }
  last = { ...next, at: Date.now() };
}

/** One report at a time; never rejects. */
export function syncPushDevice(_reason: RegisterReason): Promise<void> {
  queue = queue.then(register).catch(() => {});
  return queue;
}

/** The signed-in person changed. */
export function setPushDeviceUser(next: string | null): void {
  userId = next;
  if (next === null) return;
  if (!watching && platform() !== null) {
    watching = true;
    try {
      onPushSubscriptionToken((value) => {
        token = value;
        void syncPushDevice("token");
      });
      AppState.addEventListener("change", (status) => {
        if (status === "active") void syncPushDevice("foreground");
      });
    } catch {
      watching = false;
    }
  }
  void syncPushDevice("sign_in");
}

/** Before sign-out, while the session is still valid. Never hangs sign-out. */
export async function unregisterPushDevice(): Promise<void> {
  const os = platform();
  const address = os === null ? null : normalisePushToken(os, token);
  userId = null;
  last = null;
  if (os === null || address === null || unavailable) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      Promise.resolve(
        supabase.rpc("unregister_push_device", { p_app: "business", p_platform: os, p_token: address }),
      ).then((result) => {
        if (result.error?.code === "PGRST202") unavailable = true;
      }),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, UNREGISTER_TIMEOUT_MS);
      }),
    ]);
  } catch {
    // Offline or refused: the server drops dead addresses on its own.
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export function __resetPushDeviceRegistrationForTests(): void {
  token = null;
  userId = null;
  last = null;
  unavailable = false;
  watching = false;
  queue = Promise.resolve();
}
