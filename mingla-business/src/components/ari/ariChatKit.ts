/**
 * #4734 (D7) — Ari's copy of the Host chat kit, for links only: Ari keeps its
 * own look, and a link in an Ari answer or your own message becomes tappable
 * through the kit's link rule (linkifyMessageText) and opener (openHostChatLink).
 *
 * Ari's chat is one on-demand chunk reached from four loaders
 * (I-ARI-CHAT-ONE-CHUNK), so the kit is not added to each of them: this module,
 * inside Ari's chunk, loads it once with its own import() when a bubble first
 * draws and hands it to the bubbles. Until it arrives (a moment) a message is
 * plain text. The kit is never imported statically, so neither it nor its link
 * rule joins the boot bundle or `__common` (I-HOST-CHAT-ONE-KIT).
 */
import { useEffect, useSyncExternalStore } from "react";

import type { HostChatKit } from "../hostChat/hostChatKitType";
import { showAlert } from "../ui/showAlert";

let loaded: HostChatKit | null = null;
let pending: Promise<HostChatKit> | null = null;
const listeners = new Set<() => void>();

export function installAriChatKit(kit: HostChatKit): void {
  loaded = kit;
  listeners.forEach((listener) => listener());
}

/** One request per session; a failed load is retried on the next call. */
export function loadAriChatKit(): Promise<HostChatKit> {
  pending ??= import("../hostChat/kit").then(
    (kit) => {
      installAriChatKit(kit);
      return kit;
    },
    (cause: unknown) => {
      pending = null;
      throw cause;
    },
  );
  return pending;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const snapshot = (): HostChatKit | null => loaded;

/** The kit once loaded (null before); the first bubble that asks starts the load. */
export function useAriChatKit(): HostChatKit | null {
  const kit = useSyncExternalStore(subscribe, snapshot, snapshot);
  useEffect(() => {
    if (loaded !== null) return;
    loadAriChatKit().catch((cause: unknown) => {
      // Not silent: logged, and the message stays readable as plain text.
      console.warn("[Ari] chat links failed to load; links show as plain text", cause);
    });
  }, []);
  return kit;
}

/** Opens a link from an Ari bubble (#4734 SC-6); a failed open says so (SC-7). */
export function openAriChatLink(kit: HostChatKit, url: string, failedText: string): void {
  const failed = (): void => showAlert(failedText, undefined, undefined, { kind: "warn" });
  void kit
    .openHostChatLink(url, {
      // The router loads on tap: no module-scope expo-router import on Ari's
      // bubble path (dormant render suites mock it away).
      push: (path) => {
        void import("expo-router").then(({ router }) => router.push(path as never)).catch(failed);
      },
    })
    .catch(failed);
}

/**
 * #4599 one card — opens a Host route a linked name in Ari's prose points at
 * (`structured.links`). Same lazy router as openAriChatLink: the pushed screen
 * sits on top of the Ari tab, so Back returns to the same chat.
 */
export function openAriRoute(path: string, failedText: string): void {
  const failed = (): void => showAlert(failedText, undefined, undefined, { kind: "warn" });
  void import("expo-router")
    .then(({ router }) => router.push(path as never))
    .catch(failed);
}
