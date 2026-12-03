/**
 * #4734 — the kit's ONE dynamic import (I-HOST-CHAT-ONE-KIT). Every chat
 * screen's lazy loader runs Promise.all([screen, loadHostChatKit()]); the
 * screen then reads the loaded kit with hostChatKit(). Screens import the kit
 * with `import type` only, so it never joins a route chunk or `__common`.
 *
 * Keep this file tiny and free of expo-* and AsyncStorage: it is the one piece
 * of the kit several chunks import statically.
 */
import type * as Kit from "./kit";

export type HostChatKit = typeof Kit;

let loaded: HostChatKit | null = null;
let pending: Promise<HostChatKit> | null = null;

/** One request per session; a failed load is retried on the next call. */
export function loadHostChatKit(): Promise<HostChatKit> {
  pending ??= import("./kit").then(
    (module) => {
      loaded = module;
      return module;
    },
    (cause: unknown) => {
      pending = null;
      throw cause;
    },
  );
  return pending;
}

/** The loaded kit. A screen is only mounted after its loader resolved. */
export function hostChatKit(): HostChatKit {
  if (loaded === null) throw new Error("hostChatKit() read before loadHostChatKit() resolved");
  return loaded;
}
