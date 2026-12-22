/**
 * #4972 — on-intent entries for the deliverability UI that several screens share (the email
 * health banner on Blast, Campaigns and the composer; the sending meta on campaign rows). A
 * static import from more than one screen puts a module in the boot bundle every guest
 * downloads; loading these on first render keeps them in their own chunks. Both render nothing
 * until loaded, which is what they render anyway while their data loads.
 */
import React, { Suspense } from "react";

import type { BrandEmailHealthBannerProps } from "./BrandEmailHealthBanner";
import type { CampaignSendingMetaProps } from "./CampaignSendingMeta";

const BannerImpl = React.lazy(() =>
  import("./BrandEmailHealthBanner").then((m) => ({ default: m.BrandEmailHealthBanner })),
);
const SendingMetaImpl = React.lazy(() =>
  import("./CampaignSendingMeta").then((m) => ({ default: m.CampaignSendingMeta })),
);

export function LazyBrandEmailHealthBanner(props: BrandEmailHealthBannerProps): React.ReactElement {
  return (
    <Suspense fallback={null}>
      <BannerImpl {...props} />
    </Suspense>
  );
}

export function LazyCampaignSendingMeta(props: CampaignSendingMetaProps): React.ReactElement {
  return (
    <Suspense fallback={null}>
      <SendingMetaImpl {...props} />
    </Suspense>
  );
}
