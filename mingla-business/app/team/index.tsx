// orch-strict-grep-allow safearea-on-fullscreen-routes — the Mingla team screen it loads renders its own SafeScreen.
import React from "react";
import { StyleSheet, View } from "react-native";

import { createRetryableLazyErrorBoundary } from "../../src/components/ui/RetryableLazyBoundary";
import { color } from "../../src/constants/designSystem";

/**
 * #4255 W5 — Mingla team: the chat list and Mentions, a chat (?thread=<id>)
 * and new chats (?compose=…), all on this one route (staff only; not a bottom tab: staff is not a brand
 * role, the same reason as support/inbox.tsx). Every team route loads the
 * Brand group route's lazy chunk (app/messages/[conversationId].tsx re-exports
 * the team screens), so none of team chat joins the bundle every Host app
 * screen loads, and nothing it shares with Brand groups is hoisted there. A host who is not staff sees "This space is for the Mingla
 * team" there.
 *
 * #4734: a team chat draws with the Host chat kit, which loads here with the
 * screen (never imported statically) and is handed to the team screens
 * (teamChatKit.ts), so it stays out of the boot bundle and `__common`.
 */
const LazyTeamScreen = createRetryableLazyErrorBoundary<Record<string, never>>(
  async () => {
    const [module, kit] = await Promise.all([import("../messages/[conversationId]"), import("../../src/components/hostChat/kit")]);
    module.installTeamChatKit(kit);
    return { default: module.TeamScreen };
  },
  { loadingLabel: "Loading Mingla team", style: { flex: 1 } },
);

export default function TeamRoute(): React.ReactElement {
  return (
    <View style={styles.screen} testID="team-route">
      <LazyTeamScreen />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: color.canvas },
});
