/**
 * #4734 SC-18: the old support inbox link. Support is now the Support tab of
 * the Mingla team chat home, so this only forwards there (old links, pushes
 * and bookmarks keep working). One way in: no console screen of its own.
 *
 * I-21: operator-side route. NEVER imported by anon-tolerant buyer routes.
 */
// orch-strict-grep-allow safearea-on-fullscreen-routes — a redirect only; it renders no screen.
import React from "react";
import { Redirect } from "expo-router";

export default function SupportInboxRoute(): React.ReactElement {
  return <Redirect href={"/team?tab=support" as never} />;
}
