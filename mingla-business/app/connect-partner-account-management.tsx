// orch-strict-grep-allow safearea-on-fullscreen-routes — renders no screen: an old secure-setup link redirects (#4736)
/**
 * /connect-partner-account-management on a phone (#4736 S2). Expo Router needs this
 * non-web sibling of the .web page. A phone never opens the hosted page or a
 * browser: the link goes to the brand's Payments page (valid brand_id) or to
 * Account.
 */
import React from "react";

import { ConnectLinkRedirect } from "../src/components/stripe/ConnectLinkRedirect";

export default function ConnectLinkNativeRoute(): React.ReactElement {
  return <ConnectLinkRedirect />;
}
