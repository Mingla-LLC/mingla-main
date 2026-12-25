/**
 * #5022 — Loyalty: guests who say a stamp is missing.
 * Thin route: the screen lives behind the program's one lazy owner
 * (src/components/programs/creatorProgramOwner.ts), so none of it is in the
 * eager web chunk until a host opens it.
 */
// orch-strict-grep-allow safearea-on-fullscreen-routes — thin lazy route; the loaded program screen pads its own safe area (ProgramScreen).
import React, { Suspense } from "react";

const Screen = React.lazy(async () => {
  const mod = await import("../../../../src/components/programs/creatorProgramOwner");
  return { default: mod.LoyaltyRequestsScreen };
});

export default function LoyaltyRequestsRoute(): React.ReactElement {
  return (
    <Suspense fallback={null}>
      <Screen />
    </Suspense>
  );
}
