/**
 * #4931 — tell Mingla's server about this phone, for our own push sender.
 * OneSignal still shows and opens pushes; this only reports the address.
 *
 * Silent by rule: the server functions may not exist when an update arrives, so
 * no call here throws, blocks start-up or blocks sign-out.
 */

import AsyncStorage from "@react-native-async-storage/async-storage";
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
/** Whose phone the server thinks this is. Outlives sign-out, so a failed removal is tried again. */
const REGISTERED_KEY = "push_registered_phone_v1";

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

async function recorded(): Promise<{ userId: string; token: string } | null> {
  try {
    const value = JSON.parse((await AsyncStorage.getItem(REGISTERED_KEY)) ?? "null") as { userId?: unknown; token?: unknown } | null;
    return typeof value?.userId === "string" && typeof value.token === "string" ? { userId: value.userId, token: value.token } : null;
  } catch {
    return null;
  }
}

/** Needs no session. What fails (no signal) is tried again at the next launch or return. */
async function release(): Promise<void> {
  const os = platform();
  const phone = await recorded();
  if (os === null || phone === null || userId === phone.userId) return;
  if (!unavailable) {
    const { error } = await supabase.rpc("unregister_push_device", {
      p_app: "business", p_platform: os, p_token: phone.token, p_user_id: phone.userId,
    });
    if (error && error.code !== "PGRST202") return;
    if (error) unavailable = true;
  }
  await AsyncStorage.removeItem(REGISTERED_KEY);
}

/** Nobody is signed in on this phone, not even a session still being restored. */
async function releaseIfSignedOut(): Promise<void> {
  if (userId !== null || (await supabase.auth.getSession()).data.session) return;
  await release();
}

function enqueue(work: () => Promise<void>): Promise<void> {
  queue = queue.then(work).catch(() => {});
  return queue;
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
  // Written first: if the answer is lost, sign-out still knows there may be something to remove.
  await AsyncStorage.setItem(REGISTERED_KEY, JSON.stringify({ userId: me, token: address }));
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
  if (userId === me) last = { ...next, at: Date.now() };
}

/** One report at a time; never rejects. */
export function syncPushDevice(_reason: RegisterReason): Promise<void> {
  return enqueue(() => (userId === null ? releaseIfSignedOut() : register()));
}

/** The signed-in person changed. */
export function setPushDeviceUser(next: string | null): void {
  userId = next;
  if (next === null) {
    last = null;
    void enqueue(releaseIfSignedOut);
    return;
  }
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

/** Before sign-out. Never hangs it and never throws; what fails is tried again (see `release`). */
export async function unregisterPushDevice(): Promise<void> {
  userId = null; // a register not yet sent gives up
  last = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    // After a registration still on its way, or that would undo this.
    enqueue(async () => {
      if (userId === null) await release();
    }),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, UNREGISTER_TIMEOUT_MS);
    }),
  ]);
  clearTimeout(timer);
}

export function __resetPushDeviceRegistrationForTests(): void {
  token = null;
  userId = null;
  last = null;
  unavailable = false;
  watching = false;
  queue = Promise.resolve();
}
