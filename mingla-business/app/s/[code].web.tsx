// orch-strict-grep-allow safearea-on-fullscreen-routes — web-only page on host.usemingla.com (#4847 B2); it never renders in the native stack (the native sibling renders not-found), so there is no status bar to clear.
/**
 * /s/{code} — #4847 B2 the host's setup page (spec Part 2 § M), opened from the setup email or
 * WhatsApp. ANON ROUTE: `/s/` is on PUBLIC_BUYER_ROUTE_PREFIXES (coldLoadAuthGates.ts), so the root
 * layout never sends the host to sign-in. NO useAuth here: the 12-character code in the path is the
 * only key, checked by its hash in the database (host-setup-upload). The page itself lives in
 * src/components/setup/SetupPackPage.tsx (shared with /setup/{token} for version-2 links).
 */
import React from "react";
import { useLocalSearchParams } from "expo-router";

import { SetupPackPage } from "../../src/components/setup/SetupPackPage";

const CODE = /^[A-Za-z0-9]{12}$/;

export default function HostSetupLinkRoute(): React.ReactElement {
  const params = useLocalSearchParams<{ code?: string | string[] }>();
  const raw = Array.isArray(params.code) ? params.code[0] ?? "" : params.code ?? "";
  return <SetupPackPage code={CODE.test(raw) ? raw : null} />;
}
