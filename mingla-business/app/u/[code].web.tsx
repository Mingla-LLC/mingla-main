// orch-strict-grep-allow safearea-on-fullscreen-routes — web-only page on host.usemingla.com (#4847 B3); it never renders in the native stack (the native sibling renders not-found), so there is no status bar to clear.
/**
 * /u/{code} — #4847 B3 a host's upload page (spec Part 3 § T): staff send this link in their own WhatsApp or email
 * when they only want files. ANON ROUTE: `/u/` is on PUBLIC_BUYER_ROUTE_PREFIXES (coldLoadAuthGates.ts), so the root
 * layout never sends the host to sign-in. NO useAuth here: the 12-character code in the path is the only key, checked
 * by its hash in the database (host-setup-upload). Upload only: the page never lists files.
 */
import React from "react";
import { useLocalSearchParams } from "expo-router";

import { UploadLinkPage } from "../../src/components/upload/UploadLinkPage";

const CODE = /^[A-Za-z0-9]{12}$/;

export default function HostUploadLinkRoute(): React.ReactElement {
  const params = useLocalSearchParams<{ code?: string | string[] }>();
  const raw = Array.isArray(params.code) ? params.code[0] ?? "" : params.code ?? "";
  return <UploadLinkPage code={CODE.test(raw) ? raw : null} />;
}
