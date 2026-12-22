/**
 * #4972 — on-intent entries for the deliverability UI that several screens share (the email
 * health banner on Blast, Campaigns and the composer; the sending meta on campaign rows; the
 * report's progress bar; People's list-health card and the person note). A static import from
 * more than one screen puts a module in the boot bundle every guest downloads; these load the
 * one deliverabilityUi chunk on first render instead. Each renders nothing until loaded, which
 * is what it renders anyway while its data loads.
 */
import React, { Suspense } from "react";

import type { BrandEmailHealthBannerProps } from "./BrandEmailHealthBanner";
import type { CampaignSendingMetaProps } from "./CampaignSendingMeta";
import type { PeopleEmailHealthCardProps } from "./PeopleEmailHealthCard";
import type { SendProgressBarProps } from "./SendProgressBar";

const loadUi = () => import("./deliverabilityUi");

const BannerImpl = React.lazy(() => loadUi().then((m) => ({ default: m.BrandEmailHealthBanner })));
const SendingMetaImpl = React.lazy(() => loadUi().then((m) => ({ default: m.CampaignSendingMeta })));
const ProgressBarImpl = React.lazy(() => loadUi().then((m) => ({ default: m.SendProgressBar })));
const ListHealthImpl = React.lazy(() => loadUi().then((m) => ({ default: m.PeopleEmailHealthCard })));
const PacedBlockImpl = React.lazy(() => loadUi().then((m) => ({ default: m.PacedSendReviewBlock })));
const PersonNoteImpl = React.lazy(() => loadUi().then((m) => ({ default: m.PersonEmailStatusNote })));

type PacedSendReviewBlockProps = React.ComponentProps<
  typeof import("./PacedSendReviewBlock").PacedSendReviewBlock
>;
type PersonEmailStatusNoteProps = React.ComponentProps<
  typeof import("./PersonEmailStatusNote").PersonEmailStatusNote
>;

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

export function LazySendProgressBar(props: SendProgressBarProps): React.ReactElement {
  return (
    <Suspense fallback={null}>
      <ProgressBarImpl {...props} />
    </Suspense>
  );
}

export function LazyPeopleEmailHealthCard(props: PeopleEmailHealthCardProps): React.ReactElement {
  return (
    <Suspense fallback={null}>
      <ListHealthImpl {...props} />
    </Suspense>
  );
}

export function LazyPersonEmailStatusNote(props: PersonEmailStatusNoteProps): React.ReactElement {
  return (
    <Suspense fallback={null}>
      <PersonNoteImpl {...props} />
    </Suspense>
  );
}

export function LazyPacedSendReviewBlock(props: PacedSendReviewBlockProps): React.ReactElement {
  return (
    <Suspense fallback={null}>
      <PacedBlockImpl {...props} />
    </Suspense>
  );
}
