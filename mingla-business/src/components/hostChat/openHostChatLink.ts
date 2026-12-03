/**
 * #4734 SC-6, SC-7 — opens a link from a Host chat kit message (kit chunk only;
 * the brand thread keeps components/messages/openMessageLink until wave 3).
 *
 *   - A mappable mingla-business:// link and a host.usemingla.com page open the
 *     in-app screen (`deps.push`, the router's push).
 *   - A mingla-business:// link the app cannot map opens the same path on the
 *     web app (host.usemingla.com).
 *   - A store page (apps.apple.com, play.google.com) opens the store on phones
 *     (expo-linking, loaded on tap) and a new tab on web.
 *   - Any other web page (usemingla.com included, #4734 D9) opens in the in-app
 *     browser on phones (expo-web-browser, loaded on tap) and a new tab on web.
 *   - Anything else is refused (throws "unsafe_link"): the caller says so.
 *
 * Every native or heavy module is loaded on tap so none joins a boot chunk.
 */
import { Platform } from "react-native";

import { HOST_WEB_HOST, classifyMessageLink } from "./hostChatLinks";

export interface OpenHostChatLinkDeps {
  /** The router's push. Without it an in-app link opens on the web app instead. */
  push?: (path: string) => void;
}

async function openInBrowser(url: string): Promise<void> {
  if (Platform.OS === "web") {
    // The one owner of web opens (no feature string, opener severed, popup
    // block degrades to a same-tab navigation). Loaded on tap.
    const { openExternal } = await import("../../services/guestFunnelLink");
    openExternal(url);
    return;
  }
  const WebBrowser = await import("expo-web-browser");
  await WebBrowser.openBrowserAsync(url);
}

export async function openHostChatLink(url: string, deps: OpenHostChatLinkDeps = {}): Promise<void> {
  const target = classifyMessageLink(url);
  switch (target.kind) {
    case "refused":
      throw new Error("unsafe_link");
    case "host_web":
      if (deps.push) {
        deps.push(target.path);
        return;
      }
      return openInBrowser(url);
    case "mingla_deep_link": {
      const { parseBusinessDeepLink } = await import("../../services/businessNotificationRouting");
      const mapped = parseBusinessDeepLink(target.url);
      if (mapped !== null && deps.push) {
        deps.push(mapped);
        return;
      }
      return openInBrowser(`https://${HOST_WEB_HOST}${target.webPath}`);
    }
    case "store": {
      if (Platform.OS === "web") return openInBrowser(target.url);
      const Linking = await import("expo-linking");
      await Linking.openURL(target.url);
      return;
    }
    case "browser":
      return openInBrowser(target.url);
    default: {
      const unreachable: never = target;
      throw new Error(`unhandled link target ${String(unreachable)}`);
    }
  }
}
