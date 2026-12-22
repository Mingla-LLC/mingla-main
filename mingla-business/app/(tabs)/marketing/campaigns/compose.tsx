/**
 * Marketing → Campaigns → Composer (ORCH-0864 [Marketing Composer V2] Stage F).
 *
 * V2 route: TenTap-backed rich-text body + inline chips + floating
 * insertion bar + template preview drawer. Replaces V1 step-card layout
 * with a flex-column where the editor canvas takes the middle.
 *
 * Preserved from ORCH-0815-B Phase 2 (V1) verbatim:
 *   - ?audience= pre-fill + ensureBrand/EventBuyersAudience lazy seed
 *   - ?template= hydration (subject + body)
 *   - ?draft= rehydration from `campaigns.channel_payload`
 *   - useComposerDraft 800ms debounced auto-save (now derives
 *     embedded_events from body string via extractEmbeddedEventIds)
 *   - useScheduleCampaign (send-now = schedule for now() so cron picks up)
 *   - Dirty-state back-block per feedback_back_listener_disarm_pattern.md
 *   - Sub-sheets render INSIDE this component per
 *     feedback_rn_sub_sheet_must_render_inside_parent.md
 *
 * Removed (Stage F deletions):
 *   - <ComposerStepWhat> + <EmbeddedEventChips> + <EventCardInserter> +
 *     <EmailPreviewPane> + <Sheet> wrapper around preview
 *   - bodySelection cursor state (now lives inside useTenTapEditor)
 *   - embeddedEvents + embeddedEventDetails arrays (derived from body string)
 *   - showPreview overlay (preview now happens inline via chip render)
 *
 * # Layout — #2262 [composer-responsive-layout]. THREE BANDS. NO ARITHMETIC.
 *
 * This screen used to guess. One hand-typed number stood in for the height of
 * every bar around the message box; the screen subtracted it from the phone's
 * height, locked the box to whatever was left, and stacked the action row
 * underneath with nothing to scroll. The guess forgot the 56pt TopBar the
 * Marketing tab paints above this route, so the column was ~76pt too tall on
 * EVERY iPhone before anyone typed a character, and the action row walked off
 * the bottom edge.
 *
 *   ComposerHeader                          auto, flexShrink: 0      BAND A
 *   Toast                                   <Modal> — out of flow
 *   SmartKeyboardAvoidingView (kavHost)     flex: 1, minHeight: 0
 *     └── ComposerCanvas
 *           └── column                      flex: 1, minHeight: 0
 *                 ├── flexRegion            flex:1, minHeight:0, overflow:hidden   BAND B
 *                 │     ├── audience + channel rows            auto
 *                 │     └── the composer sheet (editor / SMS)  flex: 1
 *                 ├── ComposerCommitScrim   24pt, flexShrink: 0
 *                 └── ComposerCommitBar     auto, flexShrink: 0     BAND C
 *
 * P2 — THE ACTION ROW CANNOT BE PUSHED OUT. Band C is `flexShrink: 0` and is a
 * SIBLING of Band B, and Band B is bounded and clipped. Every region that can
 * grow — the InsertionBar's panels, the subject token rail, the SMS media
 * strip, Dynamic Type — lives INSIDE Band B, so its growth is absorbed by the
 * body shrinking, and in the pathological case Band B clips its own excess
 * rather than displacing Band C.
 *
 * Keyboard: `SmartKeyboardAvoidingView` (`View` on web, the library's
 * `KeyboardAvoidingView` on native, which interpolates off
 * `keyboard.progress.value` inside a Reanimated worklet — progress-tracked by
 * construction, never a timed animation). `keyboardVerticalOffset` reads the
 * Done-bar budget from `keyboardClearance`, never a hand-typed 42. On web the
 * compensation is the viewport-height pin in `(tabs)/marketing/_layout.tsx`,
 * because the CSS layout viewport does not shrink for a soft keyboard.
 *
 * Stage F.7's reason for having NO scroll container on native stands and is
 * unchanged: pell's WebView inside a ScrollView blocks taps on iOS.
 *
 * Cross-references:
 *   - SPEC: Mingla_Artifacts/specs/SPEC_ORCH-0864_MARKETING_COMPOSER_V2.md
 *   - #2262 SPEC + DESIGN + SPEC AMENDMENT (GitHub issue comments)
 */

import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ActivityIndicator,
  Alert,
  Keyboard,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type ViewStyle,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
// #2262: the dead `SmartScrollView` import that used to sit here is DELETED,
// not made real. `grep -c "<ScrollView"` in this file was 0 and eslint already
// reported it unused — the screen was recorded as migrated to the keyboard-aware
// container while having no keyboard-aware container at all, which is why the
// ORCH-0892 sweep showed it clean. Stage F.7's constraint (pell's WebView inside
// a ScrollView blocks taps on iOS) is separately proven and stands.
import { KeyboardAvoidingView } from "../../../../src/wrappers/SmartKeyboardAvoidingView";
import { useKeyboardIsVisible } from "../../../../src/wrappers/useKeyboardIsVisible";
// Extensionless on purpose: Metro resolves `.native` on iOS/Android and the web
// variant (all zeros) on web, exactly as #1890 intends. The Done-bar budget is
// DERIVED (53 on iOS 26+, 42 elsewhere, 0 on web) — never re-typed.
import {
  DONE_BAR_OCCUPIED,
  MIN_VISIBLE_CLEARANCE,
} from "../../../../src/wrappers/keyboardClearance";
import { useLocalSearchParams, useNavigation, useRouter } from "expo-router";

import { useOpenAfterSheetGone } from "../../../../src/components/support/useOpenAfterSheetGone";
import { Toast } from "../../../../src/components/ui/Toast";
import { ComposerHeader } from "../../../../src/components/marketing/ComposerHeader";
import { ComposerStepWho } from "../../../../src/components/marketing/ComposerStepWho";
import { composeImportHref, parseBookBefore } from "../../../../src/features/contact-import/composeImportLink";
// ComposerStepWhen removed from layout in F.9. #2262 folded Send-now and
// Schedule into ONE commit with a mode chip (both always terminated in the same
// review sheet). Keep the SendMode type import.
import { type SendMode } from "../../../../src/components/marketing/ComposerStepWhen";
import {
  ComposerCommitBar,
  ComposerCommitScrim,
} from "../../../../src/components/marketing/ComposerCommitBar";
import { ComposerCanvas } from "../../../../src/components/marketing/ComposerV2/ComposerCanvas";
import { EmailPreviewPane } from "../../../../src/components/marketing/EmailPreviewPane";
// #4962 — a big send says how it will go out; a paused brand's send waits.
import { LazyBrandEmailHealthBanner as BrandEmailHealthBanner } from "../../../../src/components/marketing/deliverability/LazyDeliverability";
import {
  useBrandEmailHealth,
  useBrandSendingAddress,
  useEmailPacingEstimate,
} from "../../../../src/hooks/marketing/useEmailDeliverability";
import { HOLD_WAITS_CAPTION, pacedFooterCaption, pacedReviewBlock, pacedSentNote } from "../../../../src/features/marketing/deliverabilityComposerCopy";
// ORCH-1281 — phone-text-bubble preview, branched in for channel === 'sms'.
import { SmsPreviewPane } from "../../../../src/components/marketing/SmsPreviewPane";
import { SchedulePickerSheet } from "../../../../src/components/marketing/ComposerV2/SchedulePickerSheet";
import {
  AudiencePickerSheet,
  type AudienceOption,
  type CircleAudiencePickerState,
} from "../../../../src/components/marketing/AudiencePickerSheet";
import { ComposerReviewSheet } from "../../../../src/components/marketing/ComposerReviewSheet";
import { ComposerSentConfirmation } from "../../../../src/components/marketing/ComposerSentConfirmation";
import {
  ComposerV2Editor,
  type ComposerV2EditorHandle,
} from "../../../../src/components/marketing/ComposerV2/ComposerV2Editor";
// F.9: InsertionBar + TemplatePreviewDrawer are now mounted INSIDE
// ComposerV2Editor (merged toolbar position requires adjacency to
// subject + body). compose.tsx no longer imports them directly.
import { color, radius, space, type } from "../../../../src/constants/designSystem";
import { UnfinishedMessageComposer } from "../../../../src/components/unfinished/UnfinishedMessageComposer";
import { parseUnfinishedComposeParams } from "../../../../src/hooks/marketing/unfinishedComposeParams";
import {
  parseAudienceParam,
  useResolveAudience,
} from "../../../../src/hooks/marketing/useResolveAudience";
import { useScheduleCampaign } from "../../../../src/hooks/marketing/useScheduleCampaign";
import { useComposerDraft } from "../../../../src/hooks/marketing/useComposerDraft";
import { unsavedWork } from "../../../../src/hooks/useUnsavedChangesGuard";
import { useStarterTemplates } from "../../../../src/hooks/marketing/useStarterTemplates";
import { useUserTemplates } from "../../../../src/hooks/marketing/useUserTemplates";
import {
  assertAudienceMatchesCampaignBrand,
  assertEventBelongsToBrand,
  AUDIENCE_BRAND_MISMATCH,
  createDraft,
  ensureBrandBuyersAudience,
  ensureEventBuyersAudience,
  getCampaign,
  MarketingBookSendError,
  updateDraft,
} from "../../../../src/services/marketing/marketingCampaignService";
import {
  getMarketingAudienceDefinition,
  getMarketingAudienceKind,
  getOrCreateMarketingCircleAudience,
} from "../../../../src/services/marketing/marketingCircleAudienceService";
// #4972 — loaded when a template is picked, so the template service stays out of the boot bundle.
const loadTemplates = () => import("../../../../src/services/marketing/marketingTemplateService");
import { listEventAudiences } from "../../../../src/services/marketing/marketingAudienceService";
import {
  INVITEES_ONLY_BANNER,
  inviteesRowName,
  inviteesSourceKey,
} from "../../../../src/features/marketing/inviteesAudience";
import { extractEmbeddedEventIds } from "../../../../src/services/marketing/tenTapTokenBridge";
import {
  BLAST_FORM_SMS_LINE,
  blastFormErrorCopy,
} from "../../../../src/utils/marketing/blastFormLink";
import { embeddedFormIdOf } from "../../../../src/utils/marketing/blastFormPayload";
// issue #2291 — the ONE payload contract, shared with the send path's Deno copy.
import {
  CAMPAIGN_DRAFT_INCOMPLETE_BANNER,
  campaignPayloadIssues,
} from "../../../../src/services/marketing/campaignPayloadContract";
import { useBrandEvents } from "../../../../src/services/marketing/brandEvents";
import {
  CHANNEL_LABEL,
  ChannelTabs,
} from "../../../../src/components/marketing/ChannelTabs";
// #3682 wave 2 — push channel + one campaign across push, email and SMS.
import {
  PushComposeCard,
  PushPreview,
  pushBodyIssue,
  type PushAudienceReason,
} from "../../../../src/components/marketing/PushComposeCard";
import { EDITED_LABEL, useAutoFilledText } from "../../../../src/features/marketing/useAutoFilledText";
import { stashComposeForImport, takeComposeImportStash } from "../../../../src/features/contact-import/composeImportStash";
import { ComposerPreviewTabs } from "../../../../src/components/marketing/ComposerPreviewTabs";
import { ComposerMethodRow } from "../../../../src/components/marketing/ComposerMethodRow";
import {
  audienceButtonName,
  audienceMethodLine,
  audienceSourceDetail,
  methodReachLabel,
  COMBINED_ZERO_REACH_COPY,
  canPickEventAudience,
  eventAudienceShape,
  eventRowName,
  leadBlastChannel,
  needsCombinedLane,
  blastFallbackSentence,
  isBuyerSourceKey,
  leadStepsAside,
  prefillPushFromEmail,
  prefillSmsFromEmail,
  smsReachNote,
  pushTitleFromSubject,
  reconcileBlastChannels,
  reviewSendHold,
  reviewTotalCostLabel,
  sendByUnavailable,
  smsCostLabel,
  sourceKeyForOption,
  sourceKeysForDefinition,
  sortBlastChannels,
  stripUnsupportedTokens,
  toggleBlastChannel,
  type BlastChannel,
} from "../../../../src/features/marketing/blastSendModel";
import {
  composerAudienceFigures,
  circleEmailEstimate,
  composerEmailRecipients,
  previewGreetingFirstName,
  resolveParamForPickedKeys,
} from "../../../../src/features/marketing/composerAudience";
import {
  BLAST_APP_PROBLEM_COPY,
  isBlastAppProblemCode,
  confirmSiblingChannels,
  discardSiblingDrafts,
  campaignPreviewInput,
  extendedPushReady,
  prepareCampaignGroupPreview,
  settleLeftoverGroupDrafts,
  draftSaveErrorMessage,
  GroupDraftInUseElsewhereError,
  GroupHeadMethodTakenError,
  type CampaignChannel,
  type SiblingChannelState,
  type SiblingSendResult,
} from "../../../../src/services/marketing/campaignChannelGroupService";
import { newUuid } from "../../../../src/lib/secureId";
import { listGroupDrafts } from "../../../../src/services/marketing/marketingBookSendService";
import {
  bookPricingErrorCopy,
  smsPhotoSplitLine,
  unpricedSmsLine,
  appendEventLink,
  type SentChannelResult,
} from "../../../../src/services/marketing/campaignSendCopy";
import {
  getCombinedAudienceReach,
  getCombinedAudienceSummary,
  getOrCreateCombinedAudience,
} from "../../../../src/services/marketing/marketingCombinedAudienceService";
import type { MarketingChannelKind } from "../../../../src/components/marketing/ChannelTabs";
import { ComposerMethodCards } from "../../../../src/components/marketing/ComposerMethodCards";
import { SmsComposeCard } from "../../../../src/components/marketing/SmsComposeCard";
import type { PreviewVariables } from "../../../../src/services/marketing/marketingRenderingService";
import type {
  CampaignChannelPayload,
  CampaignGroupFigures,
  MarketingBookQuote,
  SealedMarketingAudienceKind,
} from "../../../../src/types/marketing";
// ORCH-1282 — MMS photo attach: cross-platform pick (native picker / browser
// file input), upload to the public brand_covers bucket, verified public URL.
import {
  uploadMarketingEmailImage,
  uploadMarketingMmsImage,
} from "../../../../src/services/marketingMmsImageService";
import { prepareMarketingImageAsset } from "../../../../src/components/marketing/marketingImagePrepare";
import {
  launchImageLibraryAsync,
  requestMediaLibraryPermissionsAsync,
} from "../../../../src/utils/platformImagePicker";
import {
  pickBrowserFiles,
  revokeBrowserPickedFiles,
  type BrowserPickedFile,
} from "../../../../src/utils/browserFilePicker";
import { BrandCoverError } from "../../../../src/utils/brandCoverRules";
// ORCH-1281 — wire body (incl. STOP footer) for the review-sheet MESSAGE row.
import { smsBlastBodyWithFollow } from "../../../../src/utils/marketing/blastFollow";
import { bodyWithFooter, isGsm7, sanitizeGsm7 } from "../../../../src/utils/smsCost";
import { useCurrentBrand } from "../../../../src/hooks/useCurrentBrand";
import { useCurrentBrandRole } from "../../../../src/hooks/useCurrentBrandRole";
import { useFeatureFlag } from "../../../../src/hooks/useFeatureFlag";
import {
  getBookBlastDisabledReason,
  isBookBlastFeatureReady,
  useBookBlastPreview,
  useConfirmBookBlast,
} from "../../../../src/hooks/marketing/useBookBlastPreview";
import { useBrandPeople } from "../../../../src/hooks/marketing/useBrandPeople";
import { useBrandFollowersReach } from "../../../../src/hooks/marketing/useBrandFollowersReach";
import { useAuth } from "../../../../src/context/AuthContext";
import { useResponsiveLayout } from "../../../../src/hooks/useResponsiveLayout";
import { useShareNetworkState } from "../../../../src/components/ui/useShareNetworkState";
// ORCH-0891 M3 D-3 — wire the M2-shipped composer keyboard shortcuts.
// On native this resolves to the no-op `.ts` sibling; web picks the
// .web.ts implementation that installs the global keydown listener.
import { useComposerKeyboardShortcuts } from "../../../../src/hooks/useComposerKeyboardShortcuts";
// ORCH-1270 F-1 — SMS timing helper: the soonest global send window, used to
// label + drive the "Schedule for …" secondary CTA in the review sheet's
// always-on "How SMS timing works" info note.
import { nextGlobalSendWindowOpen } from "../../../../src/utils/marketing/smsSendWindow";
import type {
  BrandCircleAvailability,
} from "../../../../src/types/brandCircleReach";
import type { BrandCircleReachSummary } from "../../../../src/services/brandCircleReachSummaryService";

// ORCH-1289 — Twilio MMS accepts up to 10 media items per message.
const MMS_MAX_MEDIA = 10;

/**
 * #2262 10.9 — the LAST-RESORT recovery scroll, and it wraps BAND B ONLY.
 *
 * `ComposerCanvas.web.tsx` sets `overflow: "hidden"` on the desktop
 * `editorPane`; at 1024x700 that is why 77px of the composer was unreachable
 * with no scrollbar at all — a silent clip, invisible to the operator. With the
 * bands in place and the `bpShort` ladder applied this should not normally
 * trigger, but "should not normally" is not a guarantee on the surface where a
 * clip is invisible.
 *
 * BINDING: it wraps Band B and nothing else. Putting the pane's scroll around
 * the whole column would place the commit bar INSIDE a scroll container, which
 * 10.1 forbids and which is the failure mode this issue exists to end. The
 * scrim and the commit bar are Band B's SIBLINGS, so they are never scrolled.
 *
 * `overflow: "auto"` is a web-only CSS value: react-native-web's
 * `normalizeValueWithProperty` passes string values through verbatim, and Yoga
 * does not accept `auto`, so this is `Platform.OS === "web"`-gated. Native keeps
 * `overflow: "hidden"` and never scrolls the column (the pell-in-ScrollView tap
 * conflict is separately proven and stands).
 */
const WEB_FLEX_REGION_RECOVERY =
  Platform.OS === "web"
    ? ({ overflow: "auto" } as unknown as ViewStyle)
    : null;

// ORCH-1289 — one attached MMS photo. `remoteUrl` is the VERIFIED public URL
// (the only thing that ever rides the payload); `localUri` is an optimistic
// preview shown while uploading; `objectUrl` (web only) is revoked on removal so
// blob URLs don't leak. Display prefers `remoteUrl` (cross-platform-renderable
// and == what is sent) and falls back to `localUri` only pre-upload.
type MmsMediaItem = {
  key: string;
  localUri: string | null;
  objectUrl: string | null;
  remoteUrl: string | null;
  uploading: boolean;
};

let mmsKeySeq = 0;
function makeMediaKey(): string {
  mmsKeySeq += 1;
  return `mms-${Date.now().toString(36)}-${mmsKeySeq}`;
}

type CircleReachLoadState = {
  loading: boolean;
  page: BrandCircleReachSummary | null;
};

function hasFreshCircleAvailability(
  availability: BrandCircleAvailability | undefined,
): boolean {
  if (availability?.state !== "ready" || availability.expiresAt === null) {
    return false;
  }
  const expiresAt = Date.parse(availability.expiresAt);
  return Number.isFinite(expiresAt) && expiresAt > Date.now();
}

// #4273 — the composer's chunk is the one on-demand owner of the preview
// panes. The campaign screen loads its sent-view wrappers through this route's
// own chunk (import("./compose")), so the panes and everything they import are
// never shared by two lazy chunks, which would hoist them into __common.
export {
  SentMethodPreview,
  SentMethodTabs,
  SentSmsCost,
} from "../../../../src/components/marketing/SentCampaignPreviews";

// #4541 R4.2 — "+ Form": the picker and the block load through the forms
// owner, one lazy hop from this (already lazy) screen; the cards' "+ Form"
// buttons are static and only call back.
const loadFormsOwner = () => import("../../../../src/components/forms/formsOwner");
const BlastFormPicker = React.lazy(() => loadFormsOwner().then((m) => ({ default: m.BlastFormPicker })));
// #4656 — the SMS card's "+ Event" picker, loaded only when opened.
const SmsEventLinkPicker = React.lazy(() => import("../../../../src/components/marketing/SmsEventLinkPicker"));
const BlastFormBlock = React.lazy(() => loadFormsOwner().then((m) => ({ default: m.BlastFormBlock })));

/**
 * #4928 S4 — `?audience=unfinished:{eventId}[&people={id}]` (Message / Message all from the
 * Unfinished checkouts page) opens the Message composer: its audience is locked to people still
 * waiting on that event and it never reads a contact. Every other link opens the Blast composer
 * below, unchanged. The split is a whole-screen choice made once from the link, so neither
 * screen's hooks run conditionally.
 */
export default function ComposeCampaignRoute(): React.ReactElement {
  const router = useRouter();
  const routeParams = useLocalSearchParams<{ audience?: string; people?: string }>();
  const unfinished = useMemo(
    () => parseUnfinishedComposeParams({ audience: routeParams.audience, people: routeParams.people }),
    [routeParams.audience, routeParams.people],
  );
  const brand = useCurrentBrand();
  const leaveMessage = useCallback((): void => {
    if (router.canGoBack()) router.back();
    else if (unfinished !== null) router.replace(`/event/${unfinished.eventId}/unfinished` as never);
  }, [router, unfinished]);
  if (unfinished !== null) {
    return (
      <UnfinishedMessageComposer
        key={`${unfinished.eventId}:${unfinished.personId ?? "all"}`}
        eventId={unfinished.eventId}
        personId={unfinished.personId}
        brandName={brand?.displayName ?? null}
        onBack={leaveMessage}
      />
    );
  }
  return <BlastComposeScreen />;
}

function BlastComposeScreen(): React.ReactElement {
  const router = useRouter();
  const navigation = useNavigation();
  const { isWideDesktop, isShort } = useResponsiveLayout();
  // #4273 — on web, at every width, Band B is the page scroller
  // (WEB_FLEX_REGION_RECOVERY), so the method cards lie in it in flow below an editor
  // of fixed height. Sharing the height squeezed the editor under the cards. Native
  // keeps its own region: the editor's WebView stays out of any ScrollView (F.7).
  const methodCardsFlow = Platform.OS === "web";
  const params = useLocalSearchParams<{
    audience?: string;
    draft?: string;
    template?: string;
    /** #4962 — back from a CSV import started on the "Who gets this?" sheet. */
    openAudience?: string;
    bookBefore?: string;
  }>();
  // Memoize so the pre-fill useEffect's dep array doesn't re-trigger on every
  // render — parseAudienceParam returns a new object literal each call.
  const audienceParam = useMemo(
    () =>
      parseAudienceParam(
        typeof params.audience === "string" ? params.audience : null,
      ),
    [params.audience],
  );
  const draftId = typeof params.draft === "string" ? params.draft : null;
  const templateId =
    typeof params.template === "string" && params.template.length > 0
      ? params.template
      : null;

  const { user } = useAuth();
  const accountId = user?.id ?? null;
  const currentBrand = useCurrentBrand();
  const brandId = currentBrand?.id ?? null;
  const brandName = currentBrand?.displayName ?? null;
  const brandSlug = currentBrand?.slug ?? null;
  const brandAddress = currentBrand?.address ?? null;
  // #4962 — the From address the preview shows (the server's, tier-aware).
  const sendingAddress = useBrandSendingAddress(brandId);
  const importFlag = useFeatureFlag("contact_import_v1"),
    bookFlag = useFeatureFlag("brand_book_blast_v1"),
    manualGroupFlag = useFeatureFlag("manual_contact_groups_v1"),
    circleRosterFlag = useFeatureFlag("brand_circle_followers_v1"),
    followerEmailFlag = useFeatureFlag("brand_circle_followers_email_v1"),
    followerSmsFlag = useFeatureFlag("brand_circle_followers_sms_v1"),
    extendedEmailFlag = useFeatureFlag("brand_circle_extended_email_v1"),
    extendedSmsFlag = useFeatureFlag("brand_circle_extended_sms_v1"),
    extendedRosterFlag = useFeatureFlag("brand_circle_extended_v1"),
    extendedControlsIosFlag = useFeatureFlag("brand_circle_extended_controls_ios_v1"),
    extendedControlsAndroidFlag = useFeatureFlag("brand_circle_extended_controls_android_v1");
  // #3682 wave 3 — push to Friends of followers needs the same three switches
  // the server checks (roster + both guest-control builds).
  const extendedPushFlag = {
    data: extendedPushReady(
      extendedRosterFlag.data,
      extendedControlsIosFlag.data,
      extendedControlsAndroidFlag.data,
    ),
  };
  const bookBlastEnabled = isBookBlastFeatureReady(importFlag, bookFlag);
  const currentBrandRole = useCurrentBrandRole(brandId);

  // Composer state
  // #4273 — "Send by": every ticked method. The first in display order leads the
  // campaign group; at least one stays on.
  const [sendChannels, setSendChannels] = useState<ReadonlySet<CampaignChannel>>(
    () => new Set<CampaignChannel>(["email"]),
  );
  const channel = useMemo<MarketingChannelKind>(() => leadBlastChannel(sendChannels), [sendChannels]);
  const extraChannels = useMemo<ReadonlySet<CampaignChannel>>(
    () => new Set([...sendChannels].filter((kind) => kind !== channel)),
    [channel, sendChannels],
  );
  const setChannel = useCallback((next: MarketingChannelKind): void => {
    setSendChannels(new Set<CampaignChannel>([next]));
  }, []);
  // #4656 — on a phone, the method whose message is on screen. A method that
  // gets unticked falls back to the email tab.
  const [editTab, setEditTab] = useState<CampaignChannel>("email");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  // #4273 — SMS and push pre-fill from the email until the host edits them; once
  // edited, a later email change never overwrites their text.
  const smsMessage = useAutoFilledText(useMemo(
    () => prefillSmsFromEmail({ subject, bodyHtml: body, brandName }, { isGsm7, sanitizeGsm7 }),
    [body, brandName, subject],
  ));
  const pushMessage = useAutoFilledText(useMemo(
    () => prefillPushFromEmail({ bodyHtml: body, brandName }),
    [body, brandName],
  ));
  const smsBody = smsMessage.text;
  const setSmsBody = smsMessage.edit;
  const pushBody = pushMessage.text;
  const setPushBody = pushMessage.edit;
  const pushTitle = useMemo<string>(
    () => pushTitleFromSubject(subject, brandName),
    [brandName, subject],
  );
  const [previewTab, setPreviewTab] = useState<CampaignChannel>("email");
  const previewChannel: CampaignChannel = sendChannels.has(previewTab) ? previewTab : channel;
  const [groupFigures, setGroupFigures] = useState<CampaignGroupFigures | null>(null);
  const [siblings, setSiblings] = useState<SiblingChannelState[]>([]);
  const [siblingsPending, setSiblingsPending] = useState(false);
  // #3682 — Follow is useful for some campaigns but must not be forced into a
  // concise sales text. Existing drafts without the field reopen OFF.
  const [includeSmsFollowCta, setIncludeSmsFollowCta] = useState(false);
  // ORCH-1282 / ORCH-1289 — MMS photo attach (up to MMS_MAX_MEDIA). `mmsMedia`
  // holds each picked photo with its optimistic local preview + verified public
  // URL. `mmsMediaUrls` (derived) is the VERIFIED-URL-only array that rides the
  // payload — a local blob/file uri NEVER reaches it.
  const [mmsMedia, setMmsMedia] = useState<MmsMediaItem[]>([]);
  // Keep the latest media in a ref so the unmount cleanup can revoke web blob
  // URLs without re-registering the effect on every change.
  const mmsMediaRef = useRef<MmsMediaItem[]>([]);
  mmsMediaRef.current = mmsMedia;
  // Verified public URLs only — the array persisted into channel_payload.media_urls.
  const mmsMediaUrls = useMemo<string[]>(
    () =>
      mmsMedia.reduce<string[]>((acc, m) => {
        if (m.remoteUrl !== null) acc.push(m.remoteUrl);
        return acc;
      }, []),
    [mmsMedia],
  );
  // True while ANY attached photo is still uploading.
  const mmsUploading = useMemo(
    () => mmsMedia.some((m) => m.uploading),
    [mmsMedia],
  );
  // Display projections for the compose card (thumb row) + preview pane (tiles).
  const mmsComposeItems = useMemo(
    () =>
      mmsMedia.map((m) => ({
        key: m.key,
        uri: m.remoteUrl ?? m.localUri,
        uploading: m.uploading,
      })),
    [mmsMedia],
  );
  const mmsPreviewUris = useMemo<string[]>(
    () =>
      mmsMedia.reduce<string[]>((acc, m) => {
        const uri = m.remoteUrl ?? m.localUri;
        if (uri !== null) acc.push(uri);
        return acc;
      }, []),
    [mmsMedia],
  );
  const [audienceId, setAudienceId] = useState<string | null>(null);
  const [audienceName, setAudienceName] = useState<string | null>(null);
  // #4273 — the picked groups as the server's source keys, one lane decision:
  // one group by one method keeps its lane, anything wider goes combined.
  const [pickedKeys, setPickedKeys] = useState<readonly string[]>([]);
  // #4720 — rows and reach follow the PICKED group, not the ?audience= link.
  const pickedResolveParam = useMemo(
    () => resolveParamForPickedKeys(pickedKeys, brandId),
    [pickedKeys, brandId],
  );
  const resolvedAudience = useResolveAudience(pickedResolveParam);
  // #4273 — the display names of picked groups, by source key (Push hint).
  const [pickedNames, setPickedNames] = useState<Readonly<Record<string, string>>>({});
  const [combinedPeople, setCombinedPeople] = useState<number | null>(null);
  const [followersAlsoInBook, setFollowersAlsoInBook] = useState(0);
  const [audiencePending, setAudiencePending] = useState(false);
  const [sealedAudienceKind, setSealedAudienceKind] =
    useState<SealedMarketingAudienceKind | null>(null);
  const [isBookAudience, setIsBookAudience] = useState(false);
  const isManualAudience = sealedAudienceKind === "manual_group";
  // #3682 wave 2 — the receive reason every campaign push carries.
  const pushAudienceReason: PushAudienceReason = sealedAudienceKind === "brand_followers"
    ? "follower"
    : sealedAudienceKind === "brand_circle_extended"
      ? "extended"
      : "book";
  const [bookQuote, setBookQuote] = useState<MarketingBookQuote | null>(null);
  const [bookRequestId, setBookRequestId] = useState<string | null>(null);
  const [bookStaleWarning, setBookStaleWarning] = useState(false);
  const [bookStaleDetail, setBookStaleDetail] = useState<string | undefined>();
  const [bookNow, setBookNow] = useState(() => Date.now());
  const [bookPreviewError, setBookPreviewError] = useState<string | null>(null);
  const bookPreviewMutation = useBookBlastPreview(),
    bookConfirmMutation = useConfirmBookBlast();
  const bookOnline = useShareNetworkState();
  const [showAudiencePicker, setShowAudiencePicker] = useState(false);
  const roleResolved = !currentBrandRole.isLoading && !currentBrandRole.isError;
  // #3682 — Book / Personalize / follower previews need a real first name even
  // when useResolveAudience returns no buyer rows (manual / followers / book).
  const previewBookPeople = useBrandPeople(
    brandId,
    null,
    roleResolved,
    currentBrandRole.accepted,
    currentBrandRole.rank,
    bookOnline,
  );
  // #4273 — each method's switch, per Mingla-reach group. A group's row is open
  // when any ticked method can reach it; the chip of a method that cannot says so.
  const followersEnabled: Record<CampaignChannel, boolean> = {
    email: followerEmailFlag.data === true,
    sms: followerSmsFlag.data === true,
    push: circleRosterFlag.data === true,
  };
  const extendedEnabled: Record<CampaignChannel, boolean> = {
    email: extendedEmailFlag.data === true,
    sms: extendedSmsFlag.data === true,
    push: extendedPushFlag.data === true,
  };
  const followerDeliveryFlag = { data: [...sendChannels].some((kind) => followersEnabled[kind]) };
  const extendedDeliveryFlag = { data: [...sendChannels].some((kind) => extendedEnabled[kind]) };
  const circleAudienceEnabled =
    bookBlastEnabled && circleRosterFlag.data === true;
  const circleReachRequest = useRef(0);
  const [circleReachLoad, setCircleReachLoad] = useState<CircleReachLoadState>({
    loading: false,
    page: null,
  });
  const loadCircleReach = useCallback(async (): Promise<void> => {
    const request = ++circleReachRequest.current;
    setCircleReachLoad({ loading: true, page: null });
    if (
      brandId === null ||
      !circleAudienceEnabled ||
      !roleResolved ||
      !currentBrandRole.accepted ||
      currentBrandRole.rank < 20 ||
      !bookOnline
    ) {
      if (request === circleReachRequest.current) {
        setCircleReachLoad({ loading: !roleResolved, page: null });
      }
      return;
    }
    try {
      // #1778: this privacy-safe count read is needed only while the picker is
      // open. Keeping it behind this route boundary prevents the People-page
      // roster hook and query machinery from joining every web startup bundle.
      const { getBrandCircleReachSummary } = await import(
        "../../../../src/services/brandCircleReachSummaryService"
      );
      const page = await getBrandCircleReachSummary(brandId);
      if (request === circleReachRequest.current) {
        setCircleReachLoad({ loading: false, page });
      }
    } catch {
      if (request === circleReachRequest.current) {
        setCircleReachLoad({ loading: false, page: null });
      }
    }
  }, [
    bookOnline,
    brandId,
    circleAudienceEnabled,
    currentBrandRole.accepted,
    currentBrandRole.rank,
    roleResolved,
  ]);
  useEffect(() => {
    if (!showAudiencePicker) {
      circleReachRequest.current += 1;
      setCircleReachLoad({ loading: false, page: null });
      return;
    }
    void loadCircleReach();
    return () => {
      circleReachRequest.current += 1;
    };
  }, [loadCircleReach, showAudiencePicker]);
  useEffect(() => {
    if (!showAudiencePicker || circleReachLoad.page === null) return;
    const expiries = [
      circleReachLoad.page.availability.followers,
      circleReachLoad.page.availability.extended,
    ].flatMap((availability) => {
      if (availability.state !== "ready" || availability.expiresAt === null) {
        return [];
      }
      const expiry = Date.parse(availability.expiresAt);
      return Number.isFinite(expiry) && expiry > Date.now() ? [expiry] : [];
    });
    if (expiries.length === 0) return;
    const timer = setTimeout(
      () => void loadCircleReach(),
      Math.min(2_147_483_647, Math.max(0, Math.min(...expiries) - Date.now())),
    );
    return () => clearTimeout(timer);
  }, [circleReachLoad.page, loadCircleReach, showAudiencePicker]);
  const circlePickerState = useMemo<CircleAudiencePickerState>(() => {
    // #4962 — the picker words each state itself ("Counting…", Try again); it
    // needs the server's reason, or "request_failed" when the read failed.
    const page = circleReachLoad.page;
    const followerAvailability = page?.availability.followers;
    const extendedAvailability = page?.availability.extended;
    const followerReady = page?.state !== "unavailable" &&
      hasFreshCircleAvailability(followerAvailability);
    const extendedReady = page?.state !== "unavailable" &&
      hasFreshCircleAvailability(extendedAvailability);
    const reasonCode = (
      availability: typeof followerAvailability,
    ): CircleAudiencePickerState["followers"]["reasonCode"] => {
      if (page === null) return "request_failed";
      if (availability?.state === "ready") return "freshness_expired";
      return availability?.reason ?? "request_failed";
    };
    return {
      followers: {
        count: followerReady ? (page?.counts.followers ?? 0) : null,
        state: followerReady
          ? "ready" as const
          : circleReachLoad.loading
            ? "loading" as const
            : "unavailable" as const,
        enabled: followerDeliveryFlag.data === true,
        reasonCode: followerReady ? null : reasonCode(followerAvailability),
      },
      extended: {
        count: extendedReady ? (page?.counts.extended ?? 0) : null,
        state: extendedReady
          ? "ready" as const
          : circleReachLoad.loading
            ? "loading" as const
            : "unavailable" as const,
        enabled: extendedDeliveryFlag.data === true,
        reasonCode: extendedReady ? null : reasonCode(extendedAvailability),
      },
    };
  }, [
    circleReachLoad.loading,
    circleReachLoad.page,
    extendedDeliveryFlag.data,
    followerDeliveryFlag.data,
  ]);
  const [sendMode, setSendMode] = useState<SendMode>("now");
  const [scheduledForIso, setScheduledForIso] = useState("");
  const [campaignId, setCampaignId] = useState<string | null>(null);
  const [isDirty, setIsDirty] = useState(false);
  const [showReview, setShowReview] = useState(false);
  // ORCH-1270 F-1 — soonest global send window, captured at the Send-now tap
  // (no live re-render needed) to label the "Schedule for …" CTA. Only
  // meaningful for channel === 'sms'.
  const [nextWindowIso, setNextWindowIso] = useState<string | null>(null);
  // F.10b: preview modal + schedule-picker sheet — both live in compose.tsx
  // so the footer buttons can drive them directly.
  const [showPreview, setShowPreview] = useState(false);
  // #4656 — the Android preview's top spacer: the screen's status-bar height.
  const previewTopInset = useSafeAreaInsets().top;
  const [showSchedulePicker, setShowSchedulePicker] = useState(false);
  const [showSentConfirmation, setShowSentConfirmation] = useState(false);
  // #4969: the next window opens only once the closing one has really gone (iOS shows one native window at a time).
  const sentAfterReview = useOpenAfterSheetGone(() => setShowSentConfirmation(true));
  const reviewAfterSchedule = useOpenAfterSheetGone(() => {
    if (!isBookAudience) {
      setShowReview(true);
      return;
    }
    // #3682 wave 3 — a scheduled push (or multi-method) campaign previews through its own lane, every method too.
    void openReviewWithServerPreview();
  });
  // #4656 — what happened to each method, for the sent sheet's rows.
  const [sentChannelResults, setSentChannelResults] = useState<readonly SentChannelResult[]>([]);
  const [isSendNowConfirmation, setIsSendNowConfirmation] = useState(false);
  // #4972 — a send-now email the server paces: the Sent sheet says it goes out
  // gradually and when it finishes. Taken from the estimate the host confirmed
  // against (pacedSentNoteRef), never re-read after the send has used the room.
  const [sentPacedNote, setSentPacedNote] = useState<string | null>(null);
  // #4972 — the send was saved while the brand's email is paused (it waits for the pause to lift).
  const [sentHeld, setSentHeld] = useState(false);
  const pacedSentNoteRef = useRef<string | null>(null);
  const [bookDeferredConfirmationCount, setBookDeferredConfirmationCount] =
    useState(0);
  const [bookSkippedConfirmationCount, setBookSkippedConfirmationCount] =
    useState(0);
  // #3682 wave 3 — partial send-now: delivered N, failed M.
  const [bookDeliveredConfirmationCount, setBookDeliveredConfirmationCount] =
    useState(0);
  const [bookFailedConfirmationCount, setBookFailedConfirmationCount] =
    useState(0);
  // #4273 — texts skipped because Mingla can't text that country yet.
  const [bookUnpricedConfirmationCount, setBookUnpricedConfirmationCount] =
    useState(0);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  // #4541 R4.2 — the form this Blast carries (one per campaign), and its picker.
  const [embeddedForm, setEmbeddedForm] = useState<{ formId: string; name: string | null } | null>(null);
  const [formPickerOpen, setFormPickerOpen] = useState(false);
  const [eventLinkPickerOpen, setEventLinkPickerOpen] = useState(false);
  const openFormPicker = useCallback((): void => setFormPickerOpen(true), []);
  useEffect(() => {
    if (!showReview || !isBookAudience) return;
    const timer = setInterval(() => setBookNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [showReview, isBookAudience]);
  const bookDisabledReason = getBookBlastDisabledReason({
    featureReady: bookBlastEnabled,
    online: bookOnline,
    previewPending: bookPreviewMutation.isPending,
    previewError: bookPreviewError,
    quote: bookQuote,
    nowMs: bookNow,
    channel,
  });

  // #4596 — a combined audience (every event audience rides it) that reaches
  // nobody on this method: Send / Schedule stay off and say why.
  const combinedZeroReach =
    sealedAudienceKind === "combined_sources" &&
    bookQuote !== null &&
    bookQuote.reachableCount === 0 &&
    !(channel === "sms" && (bookQuote.unpricedCount ?? 0) > 0);

  const bookWeekBlastWarning =
    isBookAudience &&
    bookQuote?.allowance != null &&
    bookQuote.allowance.blastsThisWeek >= bookQuote.allowance.weekWarningAt;

  const bookPreviewFailure = (error: unknown): string => {
    const code = error instanceof Error ? error.message : "BOOK_BLAST_FAILED";
    // #4656 D3 — a bad request ID (or no secure random source) is an app problem.
    if (isBlastAppProblemCode(code)) return BLAST_APP_PROBLEM_COPY;
    if (code.includes("PREVIEW_STALE") && isManualAudience)
      return "This group changed after preview. Refresh to get the current recipients and cost.";
    // #4273 P2-a — the same words a method sent alongside this one shows.
    const pricing = bookPricingErrorCopy(code);
    if (pricing !== null) return pricing;
    if (code.includes("FORBIDDEN"))
      return "You no longer have permission to send this campaign.";
    if (code.includes("MONTHLY_CAP"))
      return "This blast would exceed your monthly send limit. Lower the audience or wait until next month.";
    const formCopy = blastFormErrorCopy(code);
    if (formCopy !== null) return formCopy;
    if (code.includes("FLAG_DISABLED") || code.includes("AUDIENCE_NOT_FOUND"))
      return "Book blasts aren't available. Your access or this feature changed.";
    return "The server preview is unavailable. Refresh it before confirming.";
  };

  // Sanctioned-exit disarm flag for back-listener.
  const sanctionedExitRef = useRef(false);
  // #4273 follow-up 1 — group drafts this composer saw (id -> updated_at), at
  // load and from its own writes. Only these may be adopted or dropped; a
  // draft another tab or device wrote is left alone.
  // Invariant I-4273-GROUP-DRAFT-CLEANUP-SEEN-ONLY (declared beside its test).
  const seenGroupDraftsRef = useRef(new Map<string, string>());

  // F.9: editor owns its own InsertionBar + TemplatePreviewDrawer state
  // internally. compose.tsx only keeps the imperative handle for
  // template-apply and (legacy) insert helpers — but the merged-toolbar
  // taps now route directly inside the editor too. Handle is retained as
  // an escape hatch for future programmatic actions.
  const editorHandleRef = useRef<ComposerV2EditorHandle>(null);

  // Brand events for the inline event scroller inside the V2 editor.
  const brandEventsQuery = useBrandEvents(brandId);
  const brandEvents = brandEventsQuery.data ?? [];

  // Templates for the V2 template preview drawer (starter + user merged).
  const starterTemplatesQuery = useStarterTemplates();
  const userTemplatesQuery = useUserTemplates(accountId);
  const templates = useMemo(() => {
    const starters = starterTemplatesQuery.data ?? [];
    const userOnes = userTemplatesQuery.data ?? [];
    return [...starters, ...userOnes];
  }, [starterTemplatesQuery.data, userTemplatesQuery.data]);

  // ORCH-1289 — revoke any web object URLs on unmount so blob previews don't
  // leak (native items carry objectUrl === null; this is a no-op there).
  useEffect(() => {
    return () => {
      revokeBrowserPickedFiles(
        mmsMediaRef.current
          .filter((m) => m.objectUrl !== null)
          .map((m) => ({ objectUrl: m.objectUrl })),
      );
    };
  }, []);

  // Hydrate audience from query param (lazy: ensures system audience row exists).
  useEffect(() => {
    if (audienceParam === null || accountId === null || brandId === null)
      return;
    if (audienceId !== null) return;
    let cancelled = false;
    (async () => {
      try {
        if (audienceParam.kind === "manual") {
          if (manualGroupFlag.data !== true) throw new Error("Manual groups aren't available.");
          const { listManualGroups } = await import("../../../../src/services/marketing/manualGroupService");
          const manual = (await listManualGroups(brandId)).find((group) => group.groupId === audienceParam.id);
          if (!manual) throw new Error("This Manual group is unavailable.");
          if (cancelled) return;
          setAudienceId(manual.groupId);
          setAudienceName(manual.name);
          setPickedKeys([`group:${manual.groupId}`]);
          setSealedAudienceKind("manual_group");
          setIsBookAudience(true);
        } else if (
          audienceParam.kind === "followers" ||
          audienceParam.kind === "extended"
        ) {
          const audienceKind = audienceParam.kind === "followers"
            ? "brand_followers"
            : "brand_circle_extended";
          const circle = await getOrCreateMarketingCircleAudience({
            actor_id: accountId,
            brand_id: brandId,
            audience_kind: audienceKind,
          });
          if (cancelled) return;
          setAudienceId(circle.audienceId);
          setAudienceName(
            audienceKind === "brand_followers" ? "Followers" : "Friends of followers",
          );
          setSealedAudienceKind(audienceKind);
          setIsBookAudience(true);
          setPickedKeys([audienceKind === "brand_followers" ? "followers" : "extended"]);
        } else if (audienceParam.kind === "invitees") {
          // #4764 C6 — the event's invitees, on the combined lane (the lane
          // effect owns audienceId). Only this event's people, never a general Blast.
          if (!bookBlastEnabled) throw new Error("Blasts to invited guests aren't available yet.");
          await assertEventBelongsToBrand({ event_id: audienceParam.id, brand_id: brandId });
          const events = await listEventAudiences({ actor_id: accountId, brand_id: brandId });
          if (cancelled) return;
          const key = inviteesSourceKey(audienceParam.id);
          const name = inviteesRowName(events.find((row) => row.eventId === audienceParam.id)?.title);
          setAudienceName(name);
          setPickedKeys([key]);
          setPickedNames({ [key]: name });
          return;
        } else if (audienceParam.kind === "brand") {
          // #3682 — refuse a deep-link that targets another brand's buyers.
          if (audienceParam.id !== brandId) {
            throw new Error(
              "That audience belongs to another brand. Pick one for this brand.",
            );
          }
          const id = await ensureBrandBuyersAudience({
            account_id: accountId,
            brand_id: brandId,
          });
          if (cancelled) return;
          setAudienceId(id);
          setAudienceName("All brand buyers");
          setSealedAudienceKind(null);
          setIsBookAudience(false);
          setPickedKeys(["brand_buyers"]);
          setPickedNames({ brand_buyers: "All brand buyers" });
        } else {
          // #3682 — event buyers must belong to the active brand.
          await assertEventBelongsToBrand({
            event_id: audienceParam.id,
            brand_id: brandId,
          });
          const eventKey = `event:${audienceParam.id}`;
          if (bookBlastEnabled) {
            // #4596 — an event audience rides the combined lane: the lane
            // effect below creates its combined audience (buyers plus going
            // RSVP guests) and owns audienceId. No event_buyers row here.
            const events = await listEventAudiences({
              actor_id: accountId,
              brand_id: brandId,
            });
            if (cancelled) return;
            const event = events.find((row) => row.eventId === audienceParam.id);
            const name = event === undefined
              ? "Event guests and buyers"
              : eventRowName(eventAudienceShape(event), event.title);
            setAudienceName(name);
            setPickedKeys([eventKey]);
            setPickedNames({ [eventKey]: name });
            return;
          }
          const id = await ensureEventBuyersAudience({
            account_id: accountId,
            brand_id: brandId,
            event_id: audienceParam.id,
          });
          if (cancelled) return;
          setAudienceId(id);
          setAudienceName("Event buyers");
          setSealedAudienceKind(null);
          setIsBookAudience(false);
          setPickedKeys([eventKey]);
          setPickedNames({ [eventKey]: "Event buyers" });
        }
      } catch (err) {
        if (!cancelled) {
          setErrorBanner(
            err instanceof Error
              ? err.message
              : "Couldn't load audience — pick one below.",
          );
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [audienceParam, accountId, brandId, audienceId, manualGroupFlag.data, bookBlastEnabled]);

  // Hydrate from ?template=[id]. Draft restore wins when both present.
  useEffect(() => {
    if (templateId === null || draftId !== null) return;
    let cancelled = false;
    (async () => {
      try {
        const tmpl = await (await loadTemplates()).getTemplate(templateId);
        if (cancelled || tmpl === null) return;
        setSubject(tmpl.subject_template ?? "");
        setBody(tmpl.body_template);
        setIsDirty(true);
      } catch (err) {
        if (!cancelled) {
          setErrorBanner(
            err instanceof Error
              ? err.message
              : "Couldn't load template — start fresh below.",
          );
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [templateId, draftId]);

  // #4962 — the picker reopens after an import only once the draft's picks are back.
  const [draftHydrated, setDraftHydrated] = useState(draftId === null);
  // Hydrate draft from ?draft=[id].
  useEffect(() => {
    if (draftId === null) return;
    let cancelled = false;
    (async () => {
      try {
        const row = await getCampaign(draftId);
        if (cancelled || row === null) return;
        setCampaignId(row.id);
        // #4273 follow-up 1 — the group drafts this composer saw at load. If
        // this read fails, nothing is marked seen: leftovers are then left
        // alone and a clash is named at review, so the draft still opens.
        try {
          const groupAtLoad = await listGroupDrafts(row.id);
          for (const draft of groupAtLoad.drafts) {
            seenGroupDraftsRef.current.set(draft.id, draft.updatedAt);
          }
        } catch (groupError) {
          console.warn("[#4273] group drafts unread at load", groupError);
        }
        setChannel(row.channel as MarketingChannelKind);
        // #3682 — clear a cross-brand audience left on a stale draft.
        let restoredAudienceId: string | null = row.audience_id;
        try {
          await assertAudienceMatchesCampaignBrand({
            audience_id: row.audience_id,
            brand_id: row.brand_id,
          });
        } catch (err) {
          if (
            err instanceof Error &&
            err.message === AUDIENCE_BRAND_MISMATCH
          ) {
            restoredAudienceId = null;
            if (!cancelled) {
              setErrorBanner(
                "That draft's audience belongs to another brand. Pick an audience for this brand.",
              );
            }
          } else {
            throw err;
          }
        }
        setAudienceId(restoredAudienceId);
        if (restoredAudienceId !== null) {
          const storedAudienceKind = await getMarketingAudienceKind(
            restoredAudienceId,
          );
          setSealedAudienceKind(storedAudienceKind);
          setIsBookAudience(storedAudienceKind !== null);
          const stored = await getMarketingAudienceDefinition(restoredAudienceId);
          if (!cancelled) {
            setPickedKeys(sourceKeysForDefinition(restoredAudienceId, stored.definition));
            if (stored.name !== null) setAudienceName(stored.name);
          }
        } else {
          setSealedAudienceKind(null);
          setIsBookAudience(false);
        }
        // issue #2291 — DEFENSIVE READS. These were bare
        // `setSubject(row.channel_payload.subject)` /
        // `setBody(row.channel_payload.body_html)` with no fallback. On a row
        // written by the `draft_campaign` agent tool (which stored `{kind,
        // body}` — one key, no `subject`, no `body_html`) both landed
        // `undefined` in state, and the screen then died during the very next
        // render at three independent sites: `subject.length` in the
        // campaignName memo, `subject.trim()`/`body.trim()` in contentReady,
        // and `bodyHtml.length` inside `bodyHtmlToTenTapDoc` on editor mount.
        // The composer did not "open empty" — it crashed before the operator
        // saw anything. A malformed row must render an editable empty
        // composer, never a dead screen.
        const storedPayload: unknown = row.channel_payload;
        const payloadIssues = campaignPayloadIssues(storedPayload);
        // #4541 R4.2: a reopened draft keeps its form (named from the brand's forms).
        const storedFormId = embeddedFormIdOf(storedPayload);
        if (storedFormId !== null) setEmbeddedForm({ formId: storedFormId, name: null });
        if (row.channel_payload.kind === "email") {
          setSubject(row.channel_payload.subject ?? "");
          setBody(row.channel_payload.body_html ?? "");
        } else if (row.channel_payload.kind === "push") {
          // A reopened draft holds the host's own text: never re-filled.
          if (row.channel_payload.body) setPushBody(row.channel_payload.body);
        } else if (row.channel_payload.kind === "sms") {
          if (row.channel_payload.body) setSmsBody(row.channel_payload.body);
          setIncludeSmsFollowCta(
            row.channel_payload.include_follow_cta === true,
          );
          // ORCH-1282 / ORCH-1289 — restore a reopened MMS draft's attachments as
          // already-verified remote items (no local preview / objectUrl needed).
          setMmsMedia(
            (row.channel_payload.media_urls ?? []).map((url) => ({
              key: makeMediaKey(),
              localUri: null,
              objectUrl: null,
              remoteUrl: url,
              uploading: false,
            })),
          );
        }
        if (row.scheduled_for !== null) {
          setScheduledForIso(row.scheduled_for);
          setSendMode("schedule");
        }
        // issue #2291 — tell the operator WHY the composer looks empty. Reuses
        // the banner already wired below; adds no UI and does NOT block
        // editing, because repairing the draft in place is the whole point.
        if (payloadIssues.length > 0) {
          setErrorBanner(CAMPAIGN_DRAFT_INCOMPLETE_BANNER);
        }
      } catch (err) {
        if (!cancelled) {
          setErrorBanner(
            err instanceof Error
              ? err.message
              : "Couldn't load draft — start fresh below.",
          );
        }
      } finally {
        if (!cancelled) setDraftHydrated(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [draftId]);

  // Auto-save draft (debounced via useComposerDraft). embedded_events is
  // derived from the body string via extractEmbeddedEventIds — Stage F
  // removed the parallel embeddedEvents state in favor of single-source body.
  // META-ORCH-1161 Sub-B — build the channel-correct payload. Email keeps its
  // HTML + embedded-events shape; SMS carries the plain body. The service derives
  // `channel` from `kind`, so the discriminated union drives everything.
  // #3682 wave 2 — the payload for ANY channel (lead or "Also send by").
  const payloadFor = useCallback((kind: CampaignChannel): CampaignChannelPayload => {
    // #4541 R4.2: the Blast's form rides on every channel's payload.
    const form = embeddedForm === null ? {} : { embedded_form: { form_id: embeddedForm.formId } };
    if (kind === "push") {
      return {
        kind: "push",
        body: stripUnsupportedTokens(pushBody, brandName),
        ...(pushTitle.length > 0 ? { title: pushTitle } : {}),
        ...form,
      };
    }
    if (kind === "sms") {
      return {
        kind: "sms",
        body: stripUnsupportedTokens(smsBody, brandName),
        include_follow_cta: includeSmsFollowCta,
        ...(mmsMediaUrls.length > 0 ? { media_urls: mmsMediaUrls } : {}),
        ...form,
      };
    }
    return {
      kind: "email",
      subject,
      body_html: body,
      body_text: stripHtml(body),
      embedded_events: extractEmbeddedEventIds(body),
      ...form,
    };
  }, [brandName, pushBody, pushTitle, smsBody, includeSmsFollowCta, mmsMediaUrls, subject, body, embeddedForm]);

  const buildPayload = useCallback(
    (): CampaignChannelPayload => payloadFor(channel),
    [channel, payloadFor],
  );

  // Campaign name — email uses the subject; SMS uses the first ~40 chars of the
  // body (SMS has no subject line).
  const campaignName = useMemo<string>(() => {
    if (channel === "push") {
      const line = pushBody.trim().slice(0, 40);
      return line.length > 0 ? line : "Untitled push";
    }
    if (channel === "sms") {
      const firstLine = smsBody.trim().split(/\r?\n/)[0]?.slice(0, 40) ?? "";
      return firstLine.length > 0 ? firstLine : "Untitled SMS blast";
    }
    return subject.length > 0 ? subject : "Untitled campaign";
  }, [channel, pushBody, smsBody, subject]);

  // #4273 — the last save was refused with its own message; the review must
  // not then tell the host to "save the draft" as if saving could succeed.
  const saveRefusedRef = useRef(false);
  const flushDraft = useCallback(async (): Promise<string | null> => {
    saveRefusedRef.current = false;
    if (accountId === null || brandId === null || audienceId === null)
      return null;
    const payload = buildPayload();
    try {
      if (campaignId === null) {
        const row = await createDraft({
          account_id: accountId,
          brand_id: brandId,
          audience_id: audienceId,
          name: campaignName,
          channel_payload: payload,
          ...(templateId !== null ? { template_id: templateId } : {}),
        });
        seenGroupDraftsRef.current.set(row.id, row.updated_at);
        setCampaignId(row.id);
        setIsDirty(false);
        return row.id;
      } else {
        const row = await updateDraft({
          campaign_id: campaignId,
          name: campaignName,
          audience_id: audienceId,
          channel_payload: payload,
        });
        seenGroupDraftsRef.current.set(row.id, row.updated_at);
      }
      setIsDirty(false);
      return campaignId;
    } catch (err) {
      // #4273 — plain words, never the database's constraint text.
      saveRefusedRef.current = true;
      setErrorBanner(draftSaveErrorMessage(err));
    }
    return null;
  }, [
    accountId,
    brandId,
    audienceId,
    campaignName,
    buildPayload,
    campaignId,
    templateId,
  ]);

  // #4453 — the draft saves a moment after the last keystroke. The brand
  // switcher asks first: what is typed is saved now, and the switch is held
  // when it could not be (refused, or nothing to save it under yet).
  const brandSwitchFlushRef = useRef<() => Promise<boolean>>(async () => true);
  brandSwitchFlushRef.current = async (): Promise<boolean> =>
    !isDirty || (await flushDraft()) !== null;
  useEffect(() => {
    const flush = (): Promise<boolean> => brandSwitchFlushRef.current();
    const flushers = (unsavedWork.flushers ??= new Set());
    flushers.add(flush);
    return (): void => {
      flushers.delete(flush);
    };
  }, []);

  useComposerDraft({
    // ORCH-1282 — include mmsMediaUrls so autosave re-fires when media changes.
    state: {
      channel,
      subject,
      body,
      smsBody,
      pushBody,
      includeSmsFollowCta,
      mmsMediaUrls,
      embeddedEvents: extractEmbeddedEventIds(body),
      audienceId,
    },
    isDirty,
    flush: async () => {
      await flushDraft();
    },
  });

  // F.10b: core validation for footer buttons — audience + subject + body
  // are the minimum needed BEFORE the user opens Schedule (date-time picker)
  // or Send Now (review sheet). The schedule-time check is enforced inside
  // the picker + review sheet, not at the footer level.
  // META-ORCH-1161 Sub-B — channel-aware content readiness. Email needs subject
  // + HTML body; SMS needs just the plain body (no subject line).
  const channelContentReady = useCallback((kind: CampaignChannel): boolean => {
    if (kind === "push") return pushBodyIssue(pushBody) === null;
    if (kind === "sms") return smsBody.trim().length > 0;
    return subject.trim().length > 0 && body.trim().length > 0;
  }, [pushBody, smsBody, subject, body]);
  const contentReady = useMemo<boolean>(
    () => channelContentReady(channel) &&
      [...extraChannels].every((kind) => channelContentReady(kind)),
    [channel, channelContentReady, extraChannels],
  );

  const coreFooterDisabled = useMemo<boolean>(() => {
    return audienceId === null || audiencePending || !contentReady;
  }, [audienceId, audiencePending, contentReady]);

  // F.10c: human-readable "what's missing" message for the toast banner
  // that fires when an operator taps Send Now / Schedule before filling
  // the required fields. Returns null when everything is filled.
  const missingFieldsLabel = useCallback((): string | null => {
    // ORCH-1289 — never fire a send while a photo is mid-upload; only VERIFIED
    // public URLs ride the payload, so a partial send would silently drop media.
    if (sendChannels.has("sms") && mmsUploading) {
      return "Photos are still uploading — try again in a moment.";
    }
    const missing: string[] = [];
    if (audienceId === null) missing.push("an audience");
    // #3682 wave 2 — every ticked channel needs its own message.
    for (const kind of [channel, ...extraChannels] as CampaignChannel[]) {
      if (kind !== channel && !channelContentReady(kind)) {
        missing.push(`a ${CHANNEL_LABEL[kind]} message`);
      }
    }
    if (channel === "push") {
      if (pushBodyIssue(pushBody) !== null) missing.push("a push message");
    } else if (channel === "sms") {
      if (smsBody.trim().length === 0) missing.push("a message");
    } else {
      if (subject.trim().length === 0) missing.push("a subject");
      if (body.trim().length === 0) missing.push("a message");
    }
    if (missing.length === 0) return null;
    if (missing.length === 1) return `Pick ${missing[0]} before sending.`;
    if (missing.length === 2)
      return `Add ${missing[0]} and ${missing[1]} first.`;
    return `Add ${missing[0]}, ${missing[1]}, and ${missing[2]} first.`;
  }, [audienceId, channel, channelContentReady, extraChannels, pushBody, sendChannels, smsBody, subject, body, mmsUploading]);

  // Validation — Review CTA disabled until required fields are present.
  const validationIssues = useMemo<string[]>(() => {
    const issues: string[] = [];
    if (audienceId === null) issues.push("Pick an audience");
    if (channel === "push") {
      const issue = pushBodyIssue(pushBody);
      if (issue !== null) issues.push(issue);
      if (!isBookAudience) {
        issues.push("Push reaches Mingla accounts: pick Your Book, Followers or a saved group");
      }
    } else if (channel === "sms") {
      if (smsBody.trim().length === 0) issues.push("Message required");
    } else {
      if (subject.trim().length === 0) issues.push("Subject required");
      if (body.trim().length === 0) issues.push("Body required");
    }
    if (sendMode === "schedule") {
      if (scheduledForIso.trim().length === 0) {
        issues.push("Pick a send time");
      } else {
        const d = new Date(scheduledForIso);
        if (Number.isNaN(d.getTime())) issues.push("Invalid date");
      }
    }
    return issues;
  }, [audienceId, channel, isBookAudience, pushBody, smsBody, subject, body, sendMode, scheduledForIso]);

  const scheduleMutation = useScheduleCampaign({
    onSuccess: () => {
      sanctionedExitRef.current = true;
      setShowReview(false);
      setSentHeld(false);
      setIsSendNowConfirmation(sendMode === "now");
      setSentPacedNote(sendMode === "now" && channel === "email" ? pacedSentNoteRef.current : null);
      setBookDeferredConfirmationCount(0);
      setBookSkippedConfirmationCount(0);
      setBookUnpricedConfirmationCount(0);
      setSentChannelResults([]);
      sentAfterReview.request();
    },
    onError: (err) => {
      setErrorBanner(
        err instanceof Error
          ? err.message
          : "Couldn't schedule. Tap Schedule again to retry.",
      );
    },
  });

  // #4273 — the SMS method's own quote, whether SMS leads or goes alongside.
  const reviewSmsQuote: MarketingBookQuote | null = channel === "sms"
    ? bookQuote
    : siblings.find((row) => row.channel === "sms")?.quote ?? null;
  // #4273 P2-a — Send waits for a priced preview of every ticked method.
  const reviewHold = isBookAudience
    ? reviewSendHold([...extraChannels].map((kind) => {
        const row = siblings.find((item) => item.channel === kind);
        return {
          channel: kind,
          priced: row?.quote != null,
          pending: siblingsPending,
        };
      }))
    : null;

  const openReviewRef = useRef<() => Promise<void>>(() => Promise.resolve());
  const handleConfirmSchedule = useCallback(() => {
    if (campaignId === null) return;
    if (isBookAudience) {
      if (bookQuote === null || bookRequestId === null || reviewHold !== null) return;
      // #4273 — a method nobody can receive on must not hold back the others.
      // Its draft stays in Campaigns; the host is told in one line.
      if (leadStepsAside(bookQuote.reachableCount, siblings.map((row) => row.quote?.reachableCount ?? null))) {
        const scheduledFor = sendMode === "now" ? null : new Date(scheduledForIso).toISOString();
        setSiblingsPending(true);
        void confirmSiblingChannels({
          siblings,
          audienceKind: sealedAudienceKind ?? "all_brand_people",
          scheduledFor,
        }).then((sent) => {
          setSiblingsPending(false);
          setSiblings([]);
          setShowReview(false);
          const failures = sent.filter((row) => !row.ok);
          const notes = [
            `${CHANNEL_LABEL[channel]}: no one in this audience can receive it, so it was not sent.`,
            ...failures.map((row) => row.message ?? `${CHANNEL_LABEL[row.channel]}: not sent.`),
            ...sent.flatMap((row) => (row.ok && row.message !== null ? [row.message] : [])),
          ];
          setErrorBanner(notes.join(" "));
          if (sent.some((row) => row.ok)) {
            const allHeld = sent.filter((row) => row.ok).every((row) => row.held === true);
            setSentHeld(allHeld);
            setIsSendNowConfirmation(scheduledFor === null && !allHeld);
            setSentPacedNote(
              scheduledFor === null && sent.some((row) => row.ok && row.channel === "email")
                ? pacedSentNoteRef.current
                : null,
            );
            setBookDeferredConfirmationCount(0);
            setBookSkippedConfirmationCount(0);
            setBookDeliveredConfirmationCount(sent.reduce((sum, row) => sum + row.delivered, 0));
            setBookFailedConfirmationCount(sent.reduce((sum, row) => sum + row.failed, 0));
            setBookUnpricedConfirmationCount(reviewSmsQuote?.unpricedCount ?? 0);
            setSentChannelResults(sentRowsFromSiblings(sent));
            sentAfterReview.request();
          }
        });
        return;
      }
      bookConfirmMutation.mutate(
        {
          campaign_id: campaignId,
          client_request_id: bookRequestId,
          quote: bookQuote,
          // #2395 keeps this exact Manual-vs-Book contract. #1778's later
          // spread overrides it only for one of the two new circle kinds.
          audience_kind: isManualAudience ? "manual_group" : "all_brand_people",
          ...(sealedAudienceKind === "brand_followers" ||
          sealedAudienceKind === "brand_circle_extended" ||
          sealedAudienceKind === "combined_sources"
            ? { audience_kind: sealedAudienceKind }
            : {}),
          channel,
          scheduled_for:
            sendMode === "now" ? null : new Date(scheduledForIso).toISOString(),
        },
        {
          onSuccess: async (result) => {
            // #3682 wave 2 — the other channels of this campaign go right
            // after the lead; a failed sibling stays a draft in Campaigns.
            let siblingSent: SiblingSendResult[] = [];
            if (siblings.length > 0) {
              setSiblingsPending(true);
              const sent = await confirmSiblingChannels({
                siblings,
                audienceKind: sealedAudienceKind ?? "all_brand_people",
                scheduledFor:
                  sendMode === "now" ? null : new Date(scheduledForIso).toISOString(),
              });
              setSiblingsPending(false);
              setSiblings([]);
              siblingSent = sent;
              const failures = sent.filter((row) => !row.ok && row.retryable !== false);
              // #4273 (tester P3) — a method that reaches nobody is not a
              // retry case: say why, never "saved in Campaigns to retry".
              const nobody = sent.filter((row) => !row.ok && row.retryable === false);
              const partial = sent.filter((row) => row.ok && row.message !== null);
              const notes: string[] = [];
              if (failures.length > 0) {
                notes.push(`Not sent: ${failures.map((row) =>
                  row.message ?? CHANNEL_LABEL[row.channel]).join(" ")} It is saved in Campaigns to retry.`);
              }
              for (const row of nobody) notes.push(`Not sent: ${row.message ?? CHANNEL_LABEL[row.channel]}`);
              // #3682 wave 3 — a channel where some people failed says so.
              for (const row of partial) notes.push(row.message as string);
              if (notes.length > 0) {
                setErrorBanner(`Sent by ${CHANNEL_LABEL[channel]}. ${notes.join(" ")}`);
              }
            }
            setShowReview(false);
            if (result.mode === "in_progress") {
              setErrorBanner(
                "This send was already confirmed and is still processing. Check Campaigns for its current status.",
              );
              return;
            }
            // #4972 — saved while the brand's email is paused: it waits like a scheduled send
            // and the sheet says it goes out once the pause is lifted.
            setSentHeld(result.mode === "held");
            setIsSendNowConfirmation(result.mode !== "scheduled" && result.mode !== "held");
            setSentPacedNote(
              result.mode !== "scheduled" && result.mode !== "held" &&
                (channel === "email" || siblingSent.some((row) => row.ok && row.channel === "email"))
                ? pacedSentNoteRef.current
                : null,
            );
            setBookDeferredConfirmationCount(result.deferred);
            setBookSkippedConfirmationCount(result.skippedAfterConfirm);
            setBookDeliveredConfirmationCount(result.delivered);
            setBookFailedConfirmationCount(result.failed);
            setBookUnpricedConfirmationCount(reviewSmsQuote?.unpricedCount ?? 0);
            setSentChannelResults([
              {
                channel,
                delivered: result.delivered,
                deferred: result.deferred,
                failed: result.failed,
                scheduled: result.mode === "scheduled",
                held: result.mode === "held",
              },
              ...sentRowsFromSiblings(siblingSent),
            ]);
            sentAfterReview.request();
          },
          onError: (error) => {
            // #3682 wave 3 — confirmed, but the provider reached nobody: say
            // exactly that instead of asking for a retry that cannot help.
            if (
              error instanceof MarketingBookSendError &&
              error.code === "BOOK_BLAST_ALL_RECIPIENTS_FAILED"
            ) {
              setShowReview(false);
              setErrorBanner(
                `The provider couldn't reach anyone by ${CHANNEL_LABEL[channel]}. Nothing was delivered; the campaign is marked Failed in Campaigns.`,
              );
              return;
            }
            if (
              error instanceof MarketingBookSendError &&
              error.refreshedPreview !== null &&
              sealedAudienceKind === "combined_sources"
            ) {
              // #4273 — the set moved: every method and the tiles refresh together.
              setBookStaleDetail(undefined);
              void openReviewRef.current().then(() => setBookStaleWarning(true));
              return;
            }
            if (
              error instanceof MarketingBookSendError &&
              error.refreshedPreview !== null
            ) {
              const next = error.refreshedPreview;
              setBookStaleDetail(
                `Reach changed from ${bookQuote.reachableCount} to ${next.reachableCount}; cost changed from ${bookQuote.estimatedCostMinor ?? "not metered"} to ${next.estimatedCostMinor ?? "not metered"}.`,
              );
              setBookQuote(next);
              let retryRequestId: string;
              try {
                retryRequestId = newUuid();
              } catch {
                // #4656 D1 — no secure random source (secure_random_unavailable):
                // say so instead of minting a weak id.
                setErrorBanner(BLAST_APP_PROBLEM_COPY);
                return;
              }
              setBookRequestId(retryRequestId);
              setBookStaleWarning(true);
              return;
            }
            // #4541 R4.3: the Blast's form is not live, or not this brand's.
            const formCopy =
              error instanceof MarketingBookSendError ? blastFormErrorCopy(error.code) : null;
            setErrorBanner(
              formCopy ?? "Confirmation failed. Refresh the preview and retry.",
            );
          },
        },
      );
      return;
    }
    Keyboard.dismiss();
    const isoForServer =
      sendMode === "now"
        ? new Date().toISOString()
        : new Date(scheduledForIso).toISOString();
    scheduleMutation.mutate({
      campaign_id: campaignId,
      scheduled_for: isoForServer,
      name: campaignName,
      // META-ORCH-1161 Sub-B — channel-correct payload (email HTML or SMS body).
      channel_payload: buildPayload(),
    });
  }, [
    campaignId,
    isBookAudience,
    isManualAudience,
    sealedAudienceKind,
    bookQuote,
    bookRequestId,
    bookConfirmMutation,
    channel,
    siblings,
    reviewSmsQuote,
    reviewHold,
    sendMode,
    scheduledForIso,
    campaignName,
    buildPayload,
    scheduleMutation,
  ]);

  // #4273 — one lane decision. A wider selection needs the server's combined
  // audience; going back to one group by one method returns to that group's lane.
  const usesCombinedLane = bookBlastEnabled &&
    needsCombinedLane(pickedKeys, sortBlastChannels(sendChannels), followersAlsoInBook);
  const combinedKey = usesCombinedLane ? pickedKeys.slice().sort().join("|") : null;
  useEffect(() => {
    // Unticking back to one lane cancels the request in flight below, and its
    // finally no longer runs: this is what clears the wait in that case.
    if (combinedKey === null || accountId === null || brandId === null) {
      setAudiencePending(false);
      return;
    }
    let cancelled = false;
    setAudiencePending(true);
    void (async () => {
      try {
        const [combined, summary] = await Promise.all([
          getOrCreateCombinedAudience({ actor_id: accountId, brand_id: brandId, sources: pickedKeys }),
          getCombinedAudienceSummary({ actor_id: accountId, brand_id: brandId, sources: pickedKeys }),
        ]);
        if (cancelled) return;
        setAudienceId(combined.audienceId);
        setSealedAudienceKind("combined_sources");
        setIsBookAudience(true);
        setCombinedPeople(summary.peopleCount);
        setBookQuote(null);
        setIsDirty(true);
      } catch (err) {
        if (!cancelled) {
          setErrorBanner(
            err instanceof Error
              ? err.message
              : "Couldn't combine these groups. Pick them again or retry.",
          );
        }
      } finally {
        if (!cancelled) setAudiencePending(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- combinedKey stands for pickedKeys
  }, [accountId, brandId, combinedKey]);

  // Every path into the review: save, then the server's locked preview.
  const openReviewWithServerPreview = useCallback(async (): Promise<void> => {
    // A method unticked since the last review must not stay in the group, or
    // clash with the lead taking over its channel.
    const staleSiblings = siblings.filter((row) => !extraChannels.has(row.channel));
    if (staleSiblings.length > 0) {
      await discardSiblingDrafts(staleSiblings.map((row) => row.campaignId), seenGroupDraftsRef.current);
    }
    // #4273 — a tab that closed with the review open leaves sibling drafts in
    // the group. Drop the one on the lead's method before saving the lead, or
    // the save collides with it; the group preview adopts or drops the rest.
    if (campaignId !== null) {
      try {
        await settleLeftoverGroupDrafts({
          leadCampaignId: campaignId,
          leadChannel: channel,
          extras: sealedAudienceKind === "combined_sources"
            ? [...extraChannels].map((kind) => ({
                channel: kind,
                existingCampaignId: siblings.find((row) => row.channel === kind)?.campaignId ?? null,
              }))
            : [],
          seen: seenGroupDraftsRef.current,
        });
      } catch (error) {
        setErrorBanner(
          error instanceof GroupHeadMethodTakenError || error instanceof GroupDraftInUseElsewhereError
            ? error.message
            : "Couldn't check this campaign's drafts. Try again.",
        );
        return;
      }
    }
    const id = await flushDraft();
    if (id === null) {
      if (!saveRefusedRef.current) setErrorBanner("Save the draft, then preview again.");
      return;
    }
    setBookPreviewError(null);
    setBookQuote(null);
    setGroupFigures(null);
    setShowReview(true);
    const newRequestId = (): string => newUuid();
    try {
      if (sealedAudienceKind === "combined_sources" && accountId !== null && brandId !== null && audienceId !== null) {
        setSiblingsPending(true);
        const prepared = await prepareCampaignGroupPreview({
          leadCampaignId: id,
          leadChannel: channel,
          accountId,
          brandId,
          audienceId,
          name: campaignName,
          extras: [...extraChannels].map((kind) => ({
            channel: kind,
            payload: payloadFor(kind),
            existingCampaignId: siblings.find((row) => row.channel === kind)?.campaignId ?? null,
          })),
          seen: seenGroupDraftsRef.current,
        });
        setSiblingsPending(false);
        setSiblings(prepared.siblings);
        setGroupFigures(prepared.group);
        if (prepared.lead === null) {
          setBookPreviewError(bookPreviewFailure(new Error(prepared.leadError ?? "BOOK_BLAST_FAILED")));
          return;
        }
        setBookQuote(prepared.lead);
      } else {
        setBookQuote(await bookPreviewMutation.mutateAsync(campaignPreviewInput(id, sealedAudienceKind, channel)));
      }
      setBookStaleWarning(false);
      setBookNow(Date.now());
      setBookRequestId(newRequestId());
    } catch (error) {
      setSiblingsPending(false);
      setBookPreviewError(
        error instanceof GroupHeadMethodTakenError || error instanceof GroupDraftInUseElsewhereError
          ? error.message
          : bookPreviewFailure(error),
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- bookPreviewFailure reads only the audience kind below
  }, [accountId, audienceId, bookPreviewMutation, brandId, campaignId, campaignName, channel, extraChannels, flushDraft, payloadFor, sealedAudienceKind, siblings]);
  openReviewRef.current = openReviewWithServerPreview;

  // Sibling drafts never outlive a review the host backed out of: the lead
  // draft's channel follows the active tab, so a stale sibling could clash.
  const closeReview = useCallback((): void => {
    setShowReview(false);
    if (siblings.length > 0) {
      void discardSiblingDrafts(siblings.map((row) => row.campaignId), seenGroupDraftsRef.current);
      setSiblings([]);
    }
    setGroupFigures(null);
  }, [siblings]);

  // ORCH-1270 F-1 — capture the soonest global send window at the moment the
  // operator taps Send now (SMS only), to label the review sheet's "Schedule
  // for …" secondary CTA. The info note itself is always shown for an SMS
  // send-now — it's informational (off-hours recipients are held, not lost),
  // not a conditional warning.
  const captureSmsSendWindow = useCallback((): void => {
    if (!sendChannels.has("sms")) {
      setNextWindowIso(null);
      return;
    }
    setNextWindowIso(nextGlobalSendWindowOpen(new Date()).toISOString());
  }, [sendChannels]);

  // ORCH-1270 RC-3 — "Schedule for {next window}" secondary CTA. Schedules the
  // blast for the soonest sending window instead of firing into a currently
  // out-of-hours send. Uses the freshly-computed ISO directly (not the async
  // state) so there's no stale-closure race with handleConfirmSchedule.
  const handleScheduleForNextWindow = useCallback((): void => {
    if (campaignId === null) return;
    const iso = nextGlobalSendWindowOpen(new Date()).toISOString();
    setSendMode("schedule");
    setScheduledForIso(iso);
    setShowReview(false);
    Keyboard.dismiss();
    scheduleMutation.mutate({
      campaign_id: campaignId,
      scheduled_for: iso,
      name: campaignName,
      channel_payload: buildPayload(),
    });
  }, [campaignId, campaignName, buildPayload, scheduleMutation]);

  // Back-block — intercept exits if dirty.
  //
  // ORCH-1100 RC-3: `Alert.alert` is a NO-OP on react-native-web. On web the
  // old path would `preventDefault()` the navigation and then call
  // `Alert.alert(...)`, which never renders a dialog — so Back stayed cancelled
  // forever (the button looked dead). On web we instead rely on the existing
  // debounced autosave (`useComposerDraft` + `flushDraft`): fire a final flush
  // and let the navigation proceed, so the draft is preserved without a
  // no-op dialog. The native Alert.alert dirty-guard below is unchanged.
  useEffect(() => {
    const unsubscribe = navigation.addListener(
      "beforeRemove" as never,
      (event: unknown) => {
        const ev = event as {
          preventDefault: () => void;
          data?: { action?: unknown };
        };
        if (sanctionedExitRef.current) return;
        if (!isDirty) return;
        if (Platform.OS === "web") {
          // Don't block the exit — autosave already persists edits. Fire one last
          // flush (fire-and-forget) in case the debounced save hasn't run yet.
          void flushDraft();
          return;
        }
        ev.preventDefault?.();
        // I-4420-NO-RAW-ALERT native-only: web returns above (autosave keeps the draft); this guard runs on a phone only.
        Alert.alert(
          "Save your draft?",
          "You've got unsaved edits. Save them so you can pick up later — or discard.",
          [
            { text: "Cancel", style: "cancel" },
            {
              text: "Discard",
              style: "destructive",
              onPress: () => {
                sanctionedExitRef.current = true;
                if (router.canGoBack()) router.back();
                else router.replace("/(tabs)/marketing/campaigns" as never);
              },
            },
            {
              text: "Save draft",
              onPress: async () => {
                await flushDraft();
                sanctionedExitRef.current = true;
                if (router.canGoBack()) router.back();
                else router.replace("/(tabs)/marketing/campaigns" as never);
              },
            },
          ],
        );
      },
    );
    return unsubscribe;
  }, [navigation, isDirty, campaignId, flushDraft, router]);

  // Audience preview variables — fed to the V2 editor's template-drawer
  // live-preview pane via the editor's props.
  const previewVariables = useMemo<PreviewVariables>(() => {
    // #4720 — the picked audience's first person, else "[first name]".
    const firstName = previewGreetingFirstName({
      pickedKeys,
      firstAudienceName: resolvedAudience.data?.rows[0]?.display_name ?? null,
      firstBookName: previewBookPeople.rows[0]?.displayName ?? null,
    });
    return {
      first_name: firstName,
      brand_name: brandName,
      event_name: resolvedAudience.data?.rows[0]?.last_event_name ?? null,
      event_date: null,
      event_date_short: null,
      event_time: null,
      doors_open: null,
      event_url: null,
      spots_left: null,
      previous_event_name: null,
      next_event_name: null,
      event_id: null,
    };
  }, [resolvedAudience.data, brandName, previewBookPeople.rows, pickedKeys]);

  const reach = resolvedAudience.data?.reach ?? null;

  // #4273 — "Send by": tick any mix, at least one stays on. Marks dirty so the
  // lead method persists to the draft.
  const handleToggleChannel = useCallback(
    (kind: MarketingChannelKind): void => {
      const next = toggleBlastChannel(sortBlastChannels(sendChannels), kind);
      if (next === null) return;
      setSendChannels(new Set(next));
      setIsDirty(true);
      // ORCH-1282 / ORCH-1289 — attached photos are meaningless without SMS;
      // clear them (and revoke any web blob URLs first).
      if (!next.includes("sms")) {
        revokeBrowserPickedFiles(
          mmsMedia
            .filter((m) => m.objectUrl !== null)
            .map((m) => ({ objectUrl: m.objectUrl })),
        );
        setMmsMedia([]);
      }
    },
    [mmsMedia, sendChannels],
  );

  // #4273 — why a chip is off for the picked groups. The Push rule is unchanged:
  // a buyer list turns Push off for the whole selection, never for a subset.
  // The Push hint names the picked buyer lists; if any name is unknown (a
  // restored draft), it says "a buyer list" rather than name only some.
  const buyerListNames = useMemo<readonly string[]>(() => {
    const keys = pickedKeys.filter(isBuyerSourceKey);
    const names = keys.map((key) => pickedNames[key]).filter((name): name is string => typeof name === "string");
    return names.length === keys.length ? names : [];
  }, [pickedKeys, pickedNames]);
  const channelUnavailable = useMemo(
    () => sendByUnavailable({
      sourceKeys: pickedKeys,
      combinedAllowed: bookBlastEnabled,
      sealedAudience: isBookAudience,
      lead: channel,
      followersEnabled,
      extendedEnabled,
      buyerListNames,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the two maps are read from flags
    [bookBlastEnabled, buyerListNames, channel, isBookAudience, pickedKeys, followerEmailFlag.data, followerSmsFlag.data, circleRosterFlag.data, extendedEmailFlag.data, extendedSmsFlag.data, extendedPushFlag.data],
  );
  // #4273 P3-d — keep the automatic change, not its sentence: the sentence is
  // read from what is ticked now, so it never names a method since unticked.
  const [fallbackChange, setFallbackChange] = useState<
    { before: BlastChannel[]; after: BlastChannel[] } | null
  >(null);
  useEffect(() => {
    const current = sortBlastChannels(sendChannels);
    const next = reconcileBlastChannels(current, channelUnavailable);
    if (next.join() !== current.join()) {
      setFallbackChange(
        blastFallbackSentence(current, next, pickedKeys) === null
          ? null
          : { before: current, after: next },
      );
      setSendChannels(new Set(next));
    }
  }, [channelUnavailable, pickedKeys, sendChannels]);
  const fallbackSentence = fallbackChange === null
    ? null
    : blastFallbackSentence(
        fallbackChange.before,
        fallbackChange.after,
        pickedKeys,
        sortBlastChannels(sendChannels),
      );
  // The sentence belongs to the picks that caused it.
  const fallbackKey = pickedKeys.slice().sort().join("|");
  const lastFallbackKey = useRef(fallbackKey);
  useEffect(() => {
    if (lastFallbackKey.current === fallbackKey) return;
    lastFallbackKey.current = fallbackKey;
    if (!pickedKeys.some(isBuyerSourceKey)) setFallbackChange(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fallbackKey stands for pickedKeys
  }, [fallbackKey]);

  // ORCH-1282 / ORCH-1289 — pick + upload up to MMS_MAX_MEDIA photos. Mirrors
  // ExperienceStopPhotoSheet.pickFromLibrary cross-platform acquisition (native
  // picker / browser file input) so web parity follows the shipped pattern.
  // Each picked photo is added optimistically (uploading), then swapped to its
  // VERIFIED public URL as its upload resolves. The local blob is kept alive for
  // the optimistic preview and revoked on removal / channel-change / unmount —
  // NOT immediately after upload (the old finally-revoke killed the web preview).
  const handlePickMms = useCallback(async (): Promise<void> => {
    if (brandId === null) return;
    const remaining = MMS_MAX_MEDIA - mmsMedia.length;
    if (remaining <= 0) {
      setErrorBanner(
        `A picture message can carry up to ${MMS_MAX_MEDIA} photos.`,
      );
      return;
    }
    type PickedAsset = {
      uri: string;
      mimeType?: string | null;
      fileName?: string | null;
      fileSize?: number | null;
      objectUrl: string | null;
    };
    try {
      let assets: PickedAsset[] = [];
      if (Platform.OS === "web") {
        const result = await pickBrowserFiles({
          accept: "image/jpeg,image/png,image/gif",
          maxFiles: remaining,
          multiple: true,
          validate: false,
        });
        if (result.canceled || result.files.length === 0) return;
        assets = result.files.map((f: BrowserPickedFile) => ({
          uri: f.uri,
          mimeType: f.mimeType,
          fileName: f.name,
          fileSize: f.size,
          objectUrl: f.objectUrl,
        }));
      } else {
        const permission = await requestMediaLibraryPermissionsAsync();
        if (!permission.granted) {
          setErrorBanner("Photo library permission is needed to add a photo.");
          return;
        }
        const result = await launchImageLibraryAsync({
          mediaTypes: ["images"],
          allowsEditing: false,
          quality: 1,
          allowsMultipleSelection: true,
          selectionLimit: remaining,
        });
        if (result.canceled || result.assets.length === 0) return;
        // #4656 — iPhone photos are HEIC (no carrier shows them) and camera
        // photos can pass 5 MB: re-save each as a JPEG before upload.
        assets = await Promise.all(
          result.assets.map(async (picked) => ({
            ...(await prepareMarketingImageAsset({
              uri: picked.uri,
              mimeType: picked.mimeType,
              fileName: picked.fileName,
              fileSize: picked.fileSize,
            })),
            objectUrl: null,
          })),
        );
      }

      // Clamp to the remaining slots (selectionLimit / maxFiles clamp already,
      // but defend + revoke any dropped web blobs so they don't leak).
      let overflow = false;
      if (assets.length > remaining) {
        const dropped = assets.slice(remaining);
        revokeBrowserPickedFiles(
          dropped
            .filter((a) => a.objectUrl !== null)
            .map((a) => ({ objectUrl: a.objectUrl })),
        );
        assets = assets.slice(0, remaining);
        overflow = true;
      }

      // Add all picked photos optimistically (uploading), then upload in parallel.
      const newItems: MmsMediaItem[] = assets.map((a) => ({
        key: makeMediaKey(),
        localUri: a.uri,
        objectUrl: a.objectUrl,
        remoteUrl: null,
        uploading: true,
      }));
      setMmsMedia((prev) => [...prev, ...newItems]);
      setIsDirty(true);
      if (overflow) {
        setErrorBanner(
          `Added the first ${remaining} — a picture message can carry up to ${MMS_MAX_MEDIA} photos.`,
        );
      }

      await Promise.all(
        newItems.map(async (item, i) => {
          const a = assets[i];
          try {
            const url = await uploadMarketingMmsImage(brandId, {
              uri: a.uri,
              mimeType: a.mimeType,
              fileName: a.fileName,
              fileSize: a.fileSize,
            });
            // Swap this item to its verified public URL — display now prefers it.
            setMmsMedia((prev) =>
              prev.map((m) =>
                m.key === item.key
                  ? { ...m, remoteUrl: url, uploading: false }
                  : m,
              ),
            );
            setIsDirty(true);
          } catch (err) {
            // Drop the failed item + revoke its blob; surface the reason.
            setMmsMedia((prev) => prev.filter((m) => m.key !== item.key));
            if (item.objectUrl !== null) {
              revokeBrowserPickedFiles([{ objectUrl: item.objectUrl }]);
            }
            setErrorBanner(
              err instanceof BrandCoverError
                ? err.message
                : err instanceof Error
                  ? err.message
                  : "Couldn't add that photo. Try another.",
            );
          }
        }),
      );
    } catch (err) {
      setErrorBanner(
        err instanceof Error
          ? err.message
          : "Couldn't add that photo. Try another.",
      );
    }
  }, [brandId, mmsMedia.length]);

  // #4656 — the email editor's ⋮ "Image": pick ONE photo, upload it to the
  // brand's marketing-email folder, resolve its verified public URL (the editor
  // inserts it). Null when cancelled or failed; the reason is already shown.
  const handlePickEmailImage = useCallback(async (): Promise<string | null> => {
    if (brandId === null) return null;
    try {
      let picked: { uri: string; mimeType?: string | null; fileName?: string | null; fileSize?: number | null; objectUrl: string | null } | null = null;
      if (Platform.OS === "web") {
        const result = await pickBrowserFiles({
          accept: "image/jpeg,image/png,image/gif",
          maxFiles: 1,
          multiple: false,
          validate: false,
        });
        const file: BrowserPickedFile | undefined = result.files[0];
        if (result.canceled || file === undefined) return null;
        picked = { uri: file.uri, mimeType: file.mimeType, fileName: file.name, fileSize: file.size, objectUrl: file.objectUrl };
      } else {
        const permission = await requestMediaLibraryPermissionsAsync();
        if (!permission.granted) {
          setErrorBanner("Photo library permission is needed to add a photo.");
          return null;
        }
        const result = await launchImageLibraryAsync({
          mediaTypes: ["images"],
          allowsEditing: false,
          quality: 0.85,
          // One photo per insert: single selection is the picker default (ORCH-1289
          // bans the explicit `false` flag in this file to keep SMS multi-select).
        });
        const asset = result.assets?.[0];
        if (result.canceled || asset === undefined) return null;
        // iPhone photos are HEIC and camera photos can pass 5 MB: re-save as an email-friendly JPEG.
        const prepared = await prepareMarketingImageAsset({
          uri: asset.uri,
          mimeType: asset.mimeType,
          fileName: asset.fileName,
          fileSize: asset.fileSize,
        });
        picked = { ...prepared, objectUrl: null };
      }
      try {
        const url = await uploadMarketingEmailImage(brandId, {
          uri: picked.uri,
          mimeType: picked.mimeType,
          fileName: picked.fileName,
          fileSize: picked.fileSize,
        });
        setIsDirty(true);
        setErrorBanner(null);
        return url;
      } finally {
        if (picked.objectUrl !== null) revokeBrowserPickedFiles([{ objectUrl: picked.objectUrl }]);
      }
    } catch (err) {
      setErrorBanner(
        err instanceof BrandCoverError || err instanceof Error
          ? err.message
          : "Couldn't add that photo. Try another.",
      );
      return null;
    }
  }, [brandId]);

  const handleRemoveMms = useCallback(
    (key: string): void => {
      const removed = mmsMedia.find((m) => m.key === key);
      if (removed?.objectUrl != null) {
        revokeBrowserPickedFiles([{ objectUrl: removed.objectUrl }]);
      }
      setMmsMedia((prev) => prev.filter((m) => m.key !== key));
      setIsDirty(true);
    },
    [mmsMedia],
  );

  // #4273 — reach for what was picked in the sheet. The URL-param read above only
  // knows the audience the composer opened with, so without this the SMS card sat
  // on "Loading reach…" for every pick. Server totals, computed for the host.
  const [pickedSmsReach, setPickedSmsReach] = useState<
    { key: string; state: "loading" | "unavailable" } | { key: string; state: "ready"; count: number } | null
  >(null);
  const smsReachKey = bookBlastEnabled && sendChannels.has("sms") && pickedKeys.length > 0
    ? pickedKeys.slice().sort().join("|")
    : null;
  useEffect(() => {
    if (smsReachKey === null || accountId === null || brandId === null) {
      setPickedSmsReach(null);
      return;
    }
    let cancelled = false;
    setPickedSmsReach({ key: smsReachKey, state: "loading" });
    void getCombinedAudienceReach({
      actor_id: accountId,
      brand_id: brandId,
      sources: pickedKeys,
      channel: "sms",
    })
      .then((count) => {
        if (!cancelled) setPickedSmsReach({ key: smsReachKey, state: "ready", count });
      })
      .catch(() => {
        // The review sheet still prices the real set; the card says so.
        if (!cancelled) setPickedSmsReach({ key: smsReachKey, state: "unavailable" });
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- smsReachKey stands for pickedKeys
  }, [accountId, brandId, smsReachKey]);
  const smsReachable = pickedSmsReach?.state === "ready"
    ? pickedSmsReach.count
    : (reach?.reachable_sms ?? null);
  // #4972 (A) — the email people a Followers or Friends of followers pick reaches, for the
  // gradual-send estimate before the review's quote exists. Only the fast circle counts the screen
  // already shows (People's "get your Blasts", the picker's ring count): never the per-person
  // combined reach, which runs a send verdict per recipient and times out on a large brand.
  // The Book and saved groups wait for the review's quote (their only cheap count is the quote).
  const followersPicked = sealedAudienceKind === "brand_followers";
  const followersReach = useBrandFollowersReach(brandId, followersPicked && sendChannels.has("email"));
  const [extendedPickCount, setExtendedPickCount] = useState<number | null>(null);
  const pickedEmailReachable = circleEmailEstimate({
    sealedAudienceKind,
    followersReachable: followersReach.data?.reachable ?? null,
    extendedCount: extendedPickCount,
  });
  const smsReachCaption = smsReachable !== null
    ? undefined
    : pickedKeys.length === 0
      ? smsReachNote("none_picked")
      : pickedSmsReach?.state === "unavailable"
        ? smsReachNote("unavailable")
        : smsReachNote("loading");

  // #4656 — on native, any two or more methods show one editor at a time under
  // the method row's tabs. Web keeps the #4273 in-flow stack (Band B scrolls there).
  const editTabsOn = !methodCardsFlow && sendChannels.size > 1;
  const activeEditTab: CampaignChannel = sendChannels.has(editTab)
    ? editTab
    : sortBlastChannels(sendChannels)[0] ?? "email";
  // #4656 design — with SMS as the only method, the SMS card is the one message
  // box: the shared "Title / Write to your people" box (which only pre-fills
  // the SMS and carries the Push title) would be a second box for one text.
  const sharedMessageShown = !(sendChannels.size === 1 && sendChannels.has("sms"));
  // #4656 — the phone preview opens on the method being edited, not on
  // whichever preview tab was picked last.
  const openPreviewOnEditTab = (): void => {
    if (editTabsOn) setPreviewTab(activeEditTab);
    setShowPreview(true);
  };
  const previewOpensOn: CampaignChannel = editTabsOn ? activeEditTab : channel;
  // #4656 — typing mode. On a phone, while the keyboard is up, the audience
  // row, Send by and the Send bar step aside and the method tabs go slim, so
  // the message being typed gets the screen. They come back when it closes.
  const keyboardUp = useKeyboardIsVisible();
  const typingMode = !methodCardsFlow && keyboardUp;
  // #4656 — the keyboard-avoiding wrapper measures itself against its PARENT
  // (this route's root), not the screen, so everything above the root — the
  // status bar and the Marketing brand bar — was never counted and the bottom
  // of the email editor (the line being typed and its toolbar) sat behind the
  // keyboard. The root's measured top on screen goes into the offset. Native
  // only: on web the offset is ignored and the viewport pin does this job.
  const hostRef = useRef<View | null>(null);
  const [hostWindowTop, setHostWindowTop] = useState(0);
  const measureHostTop = useCallback((): void => {
    if (Platform.OS === "web") return;
    hostRef.current?.measureInWindow((_x, y) => setHostWindowTop(Math.max(0, Math.round(y))));
  }, []);

  // Reachability shown in the Who row + review sheet depends on the channel.
  const channelReachable =
    channel === "sms"
      ? smsReachable
      : channel === "push"
        ? null
        : (reach?.reachable_email ?? null);
  const selectedCircleTotal = sealedAudienceKind === "brand_followers"
    ? circlePickerState.followers.count
    : sealedAudienceKind === "brand_circle_extended"
      ? circlePickerState.extended.count
      : null;
  // #4720 — one owner for "people" and "reachable": the Who row and the
  // review sheet read the same figures.
  const audienceFigures = composerAudienceFigures({
    sealedAudienceKind,
    isBookAudience,
    combinedPeople,
    circleTotal: selectedCircleTotal,
    bookQuote,
    groupReachable: groupFigures?.reachableCount ?? null,
    laneTotal: reach?.total ?? null,
    laneReachable: channelReachable,
  });
  const displayedReachable = audienceFigures.reachable;
  const displayedAudienceTotal = audienceFigures.total;
  // #4962 — the email people this send reaches decides whether it will go out
  // gradually. A small send (or pacing off) returns nothing and looks as before.
  // #4972 (A) — the sealed quote wins once the review has one; before it, the server's email reach
  // for the pick (pickedEmailReachable) so a Followers or Book Blast says "Big send" up front too.
  const emailRecipients = composerEmailRecipients({
    emailTicked: sendChannels.has("email"),
    leadIsEmail: channel === "email",
    displayedReachable,
    laneReachableEmail: reach?.reachable_email ?? null,
    pickedEmailReachable,
  });
  const pacingEstimate = useEmailPacingEstimate(brandId, emailRecipients, sendChannels.has("email"));
  // #4972 — coming back to the composer (from a picker, another tab) re-reads the
  // estimate, so a changed allowance or today's used room never shows a stale finish.
  const refetchPacingEstimate = pacingEstimate.refetch;
  useEffect(
    () => navigation.addListener("focus" as never, () => refetchPacingEstimate()),
    [navigation, refetchPacingEstimate],
  );
  const composerEmailHealth = useBrandEmailHealth(sendChannels.has("email") ? brandId : null);
  const composerHeld = composerEmailHealth.data?.state === "held";
  const composerNowMs = Date.now();
  const pacedBlock = composerHeld ? null : pacedReviewBlock(pacingEstimate.data, composerNowMs);
  // #4972 — what the Sent sheet says for this send if it goes now (null: not paced).
  pacedSentNoteRef.current = composerHeld ? null : pacedSentNote(pacingEstimate.data, composerNowMs);
  // #4962 D5 — "48 people · 41 by email · 6 by text": the total and each
  // ticked method's reach, in the method's words.
  // While the server combines a wider pick the line says "Counting…"; a failed
  // combine shows no line (the banner says why), never a stale or summed total.
  const composerAudienceCounting = usesCombinedLane && combinedPeople === null && audiencePending;
  const composerAudienceLine = composerAudienceCounting ? null : audienceMethodLine({
    total: sealedAudienceKind === "combined_sources" ? combinedPeople : displayedAudienceTotal,
    channels: sortBlastChannels(sendChannels),
    reach: {
      email: channel === "email" ? displayedReachable : (reach?.reachable_email ?? null),
      sms: channel === "sms" ? displayedReachable : smsReachable,
    },
  });


  const handleBack = useCallback((): void => {
    if (router.canGoBack()) router.back();
    else router.replace("/(tabs)/marketing/campaigns" as never);
  }, [router]);

  const handleSaveDraft = useCallback(async (): Promise<void> => {
    await flushDraft();
  }, [flushDraft]);

  const handleSelectAudience = useCallback(
    async (option: AudienceOption) => {
      setAudienceName(option.name);
      setPickedKeys([sourceKeyForOption(option)]);
      setPickedNames({ [sourceKeyForOption(option)]: option.name });
      const nextSealedKind: SealedMarketingAudienceKind | null =
        option.kind === "all_brand_people" ||
          option.kind === "manual_group" ||
          option.kind === "brand_followers" ||
          option.kind === "brand_circle_extended"
          ? option.kind
          : null;
      setSealedAudienceKind(nextSealedKind);
      // #4972 (A) — the picker's own ring count, kept for the gradual-send estimate after it closes.
      setExtendedPickCount(option.kind === "brand_circle_extended" ? circlePickerState.extended.count : null);
      setIsBookAudience(option.kind === "all_brand_people" || option.kind === "manual_group");
      if (option.kind === "brand_followers" || option.kind === "brand_circle_extended") {
        setIsBookAudience(true);
      }
      setBookQuote(null);
      setIsDirty(true);
      // #4764 C6 — "Invited to {event}" rides the combined lane (its effect owns
      // audienceId); there is no saved buyers audience to create.
      if (option.kind === "event_invitees") return;
      if (option.existing_audience_id !== null) {
        setAudienceId(option.existing_audience_id);
        return;
      }
      if (accountId === null || brandId === null) return;
      if (option.kind === "all_brand_people" || option.kind === "manual_group") return;
      try {
        const id = option.kind === "brand_followers" || option.kind === "brand_circle_extended"
          ? (await getOrCreateMarketingCircleAudience({
              actor_id: accountId,
              brand_id: brandId,
              audience_kind: option.kind,
            })).audienceId
          : option.kind === "brand_buyers"
            ? await ensureBrandBuyersAudience({
                account_id: accountId,
                brand_id: option.target_id,
              })
            : await ensureEventBuyersAudience({
                account_id: accountId,
                brand_id: brandId,
                event_id: option.target_id,
              });
        setAudienceId(id);
      } catch (err) {
        setErrorBanner(
          err instanceof Error
            ? err.message
            : "Couldn't load that audience. Pick another or retry.",
        );
      }
    },
    [accountId, brandId, circlePickerState.extended.count],
  );

  // #4962 — import contacts from the "Who gets this?" sheet. Phones run the
  // contacts flow inside the sheet; "Import a file" saves the draft first, opens
  // the CSV import, and the import's "Back to your campaign" reopens this sheet.
  const canImportContacts = bookBlastEnabled && roleResolved && currentBrandRole.accepted &&
    currentBrandRole.rank >= 20 && bookOnline;
  const handleImportFile = useCallback(async (bookBefore: number | null): Promise<void> => {
    if (brandId === null) return;
    const saved = await flushDraft();
    // A refused save names itself in the banner; the host stays here.
    if (saveRefusedRef.current) return;
    const draft = saved ?? campaignId;
    // No draft yet (a draft needs an audience): hold what was typed so the
    // composer the import returns to gets it back. Never silently dropped.
    if (draft === null) {
      stashComposeForImport(brandId, {
        subject,
        body,
        smsBody: smsMessage.label === EDITED_LABEL ? smsMessage.text : null,
        pushBody: pushMessage.label === EDITED_LABEL ? pushMessage.text : null,
        sendChannels: sortBlastChannels(sendChannels),
      });
    }
    setShowAudiencePicker(false);
    sanctionedExitRef.current = true;
    router.push(composeImportHref(brandId, draft, bookBefore) as never);
  }, [body, brandId, campaignId, flushDraft, pushMessage.label, pushMessage.text, router, sendChannels, smsMessage.label, smsMessage.text, subject]);
  const reopenAfterImport = params.openAudience === "1";
  const [importReturn, setImportReturn] = useState<{ bookBefore: number | null } | null>(
    () => (reopenAfterImport ? { bookBefore: parseBookBefore(params.bookBefore) } : null),
  );
  const reopenedRef = useRef(false);
  // Back from an import that had no draft: restore what the host typed.
  const restoredStashRef = useRef(false);
  useEffect(() => {
    if (!reopenAfterImport || draftId !== null || brandId === null || restoredStashRef.current) return;
    restoredStashRef.current = true;
    const stash = takeComposeImportStash(brandId);
    if (stash === null) return;
    setSubject(stash.subject);
    setBody(stash.body);
    if (stash.smsBody !== null) setSmsBody(stash.smsBody);
    if (stash.pushBody !== null) setPushBody(stash.pushBody);
    if (stash.sendChannels.length > 0) setSendChannels(new Set(stash.sendChannels));
    if (stash.subject.length > 0 || stash.body.length > 0) setIsDirty(true);
  }, [brandId, draftId, reopenAfterImport, setPushBody, setSmsBody]);
  useEffect(() => {
    if (!reopenAfterImport || reopenedRef.current || !draftHydrated) return;
    reopenedRef.current = true;
    setShowAudiencePicker(true);
  }, [draftHydrated, reopenAfterImport]);

  // #4273 — "Done" in the picker: one group keeps its own lane (handled above),
  // several become one combined audience through the lane decision.
  const handleAudienceDone = useCallback(
    (options: AudienceOption[]): void => {
      const keys = options.map(sourceKeyForOption);
      setPickedKeys(keys);
      setPickedNames(Object.fromEntries(options.map((option) => [sourceKeyForOption(option), option.name])));
      setAudienceName(audienceButtonName(options.map((option) => option.name)));
      setCombinedPeople(null);
      setIsDirty(true);
      // One group by one method keeps its own lane; the lane effect owns the rest.
      if (!needsCombinedLane(keys, sortBlastChannels(sendChannels), followersAlsoInBook)) {
        void handleSelectAudience(options[0]);
      } else {
        setBookQuote(null);
      }
    },
    [followersAlsoInBook, handleSelectAudience, sendChannels],
  );
  const needsPickerSummary = pickedKeys.includes("followers") && pickedKeys.length === 1;
  useEffect(() => {
    if (!needsPickerSummary || accountId === null || brandId === null || !bookBlastEnabled) {
      setFollowersAlsoInBook(0);
      return;
    }
    let cancelled = false;
    void getCombinedAudienceSummary({ actor_id: accountId, brand_id: brandId, sources: [] })
      .then((summary) => {
        if (!cancelled) setFollowersAlsoInBook(summary.followersAlsoInBook ?? 0);
      })
      .catch(() => {
        // Followers keeps its own lane; the server preview stays the truth.
        if (!cancelled) setFollowersAlsoInBook(0);
      });
    return () => {
      cancelled = true;
    };
  }, [accountId, bookBlastEnabled, brandId, needsPickerSummary]);

  const onSubjectChange = useCallback((value: string) => {
    setSubject(value);
    setIsDirty(true);
  }, []);

  const onBodyChange = useCallback((value: string) => {
    setBody(value);
    setIsDirty(true);
  }, []);

  const scheduledLabel =
    sendMode === "now"
      ? "Send immediately"
      : scheduledForIso.length > 0
        ? new Date(scheduledForIso).toLocaleString(undefined, {
            month: "short",
            day: "numeric",
            hour: "numeric",
            minute: "2-digit",
          })
        : "Pick a time";

  /**
   * #2262 10.4 — the mode chip's labels.
   *
   * The chosen time is COMPOSER state, and it survives the review sheet being
   * dismissed: `scheduledForIso` and `sendMode` are set by the picker's confirm
   * handler BEFORE the review sheet opens, and dismissing the review sheet
   * touches neither. So backing out of the review leaves the chip reading the
   * time the operator picked — which is the whole reason the chip exists. Today
   * that choice was invisible on the composer and could only be re-checked by
   * re-entering the picker.
   *
   * The picker -> review chaining is deliberately PRESERVED (the lower-risk of
   * the two variants the design permits): this issue is a layout defect on a
   * paid surface, and re-sequencing the commit flow inside it is not a trade
   * worth making.
   */
  const scheduledChipLabel =
    sendMode === "schedule" && scheduledForIso.length > 0
      ? new Date(scheduledForIso).toLocaleString(undefined, {
          weekday: "short",
          hour: "numeric",
          minute: "2-digit",
        })
      : null;
  const pacedCaptionText = composerHeld
    ? HOLD_WAITS_CAPTION
    : pacedFooterCaption(pacingEstimate.data, composerNowMs, sendMode === "schedule" ? scheduledChipLabel : null);
  const scheduledLongLabel =
    sendMode === "schedule" && scheduledForIso.length > 0
      ? new Date(scheduledForIso).toLocaleString(undefined, {
          weekday: "long",
          month: "long",
          day: "numeric",
          hour: "numeric",
          minute: "2-digit",
        })
      : null;

  /**
   * #2262 — the ONE blocked reason, in priority order, rendered as a caption in
   * the commit bar. `missingFieldsLabel()` has always computed exactly this; it
   * was only ever surfaced as an error toast on a path the operator cannot
   * reach while the button is disabled, so a disabled primary told them nothing.
   *
   * Derived from the same inputs as `coreFooterDisabled`, so it changes on
   * audience-pick / first-subject-char / first-body-char — not per keystroke.
   */
  const blockedReason = useMemo<string | null>(() => {
    if (!coreFooterDisabled) return null;
    if (audienceId === null) return "Pick an audience first.";
    if (audiencePending) return "Combining your groups…";
    if (sendChannels.has("email")) {
      if (subject.trim().length === 0) return "Add a subject.";
      if (body.trim().length === 0) return "Write your message.";
    }
    if (sendChannels.has("sms") && smsBody.trim().length === 0) return "Write your message.";
    if (sendChannels.has("push")) return pushBodyIssue(pushBody) ?? "Write your message.";
    return "Write your message.";
  }, [coreFooterDisabled, audienceId, audiencePending, body, pushBody, sendChannels, smsBody, subject]);

  // ORCH-1270 RC-3 — short human label for the "Schedule for …" affordance,
  // same locale format as scheduledLabel.
  const nextWindowLabel =
    nextWindowIso !== null
      ? new Date(nextWindowIso).toLocaleString(undefined, {
          month: "short",
          day: "numeric",
          hour: "numeric",
          minute: "2-digit",
        })
      : "";

  // ORCH-0891 M3 D-3: install web composer keyboard shortcuts. Hook is
  // unconditional (Rules of Hooks) and a no-op on native. Handlers are
  // stable closures over the same setters used by the footer buttons.
  // ⌘P is intentionally no-op on wide-desktop (the preview pane is
  // permanent — no toggle target); narrow web opens the Modal.
  useComposerKeyboardShortcuts({
    onBold: (): void => {
      editorHandleRef.current?.toggleBold();
    },
    onItalic: (): void => {
      editorHandleRef.current?.toggleItalic();
    },
    onLink: (): void => {
      editorHandleRef.current?.toggleLink();
    },
    onSendNow: (): void => {
      const missing = missingFieldsLabel();
      if (missing !== null) {
        setErrorBanner(missing);
        return;
      }
      if (coreFooterDisabled) return;
      captureSmsSendWindow();
      // #2262: no `setSendMode("now")` here. The mode is what the chip says;
      // silently resetting it would discard a time the operator has already
      // picked and is looking at.
      if (isBookAudience) {
        void openReviewWithServerPreview();
        return;
      }
      setShowReview(true);
    },
    onTogglePreview: (): void => {
      if (isWideDesktop) return;
      setShowPreview((prev) => !prev);
    },
    onToggleDrawer: (): void => {
      editorHandleRef.current?.toggleTemplateDrawer();
    },
    onCloseAny: (): void => {
      // Esc closes any open Modal/Sheet — in priority order so closing
      // the topmost surface first feels natural to a keyboard user.
      if (showSentConfirmation) {
        setShowSentConfirmation(false);
        return;
      }
      if (showReview) {
        setShowReview(false);
        return;
      }
      if (showSchedulePicker) {
        setShowSchedulePicker(false);
        return;
      }
      if (showAudiencePicker) {
        setShowAudiencePicker(false);
        return;
      }
      if (showPreview) {
        setShowPreview(false);
        return;
      }
    },
  });

  // #4273 — one preview per ticked method, for the desktop pane and the phone sheet.
  const renderMethodPreview = (kind: CampaignChannel): React.ReactElement => {
    if (kind === "push") {
      // #4656 — the push card is drawn for a dark surface; on the light preview
      // sheet it vanished (white title on white). Give it the same phone
      // canvas the SMS preview stands on.
      return (
        <View style={styles.pushPreviewCanvas} testID="push-preview-canvas">
          <PushPreview
            body={stripUnsupportedTokens(pushBody, brandName)}
            brandName={brandName ?? "Your brand"}
            reason={pushAudienceReason}
            title={pushTitle}
          />
        </View>
      );
    }
    if (kind === "sms") {
      // ORCH-1281 — SMS shows the phone-bubble preview.
      return (
        <SmsPreviewPane
          body={stripUnsupportedTokens(smsBody, brandName)}
          brandName={brandName}
          brandSlug={brandSlug}
          includeFollowCta={includeSmsFollowCta}
          reachableSms={smsReachable}
          currencyCode={currentBrand?.defaultCurrency ?? "USD"}
          hasMedia={mmsMedia.length > 0}
          mediaUris={mmsPreviewUris}
        />
      );
    }
    return (
      <EmailPreviewPane
        subject={subject}
        bodyHtml={body}
        variables={previewVariables}
        brandName={brandName}
        brandSlug={brandSlug}
        fromAddress={sendingAddress.data?.fromAddress ?? null}
        brandHeaderImageUrl={
          currentBrand?.coverMediaType !== "video"
            ? (currentBrand?.coverMediaUrl ?? null)
            : null
        }
        embeddedEvents={brandEvents.filter((e) =>
          extractEmbeddedEventIds(body).includes(e.id),
        )}
      />
    );
  };

  // Pre-fill loading skeleton
  if (audienceParam !== null && audienceId === null && errorBanner === null) {
    return (
      <View style={[styles.host, isWideDesktop ? styles.desktopHost : null]}>
        <ComposerHeader
          title="New campaign"
          onBack={handleBack}
          onSaveDraft={() => {}}
          saveDraftDisabled
        />
        <View style={styles.centerHost}>
          <ActivityIndicator size="small" color={color.text2} />
        </View>
      </View>
    );
  }

  return (
    <View
      ref={hostRef}
      onLayout={measureHostTop}
      style={[styles.host, isWideDesktop ? styles.desktopHost : null]}
    >
      <ComposerHeader
        title="New campaign"
        onBack={handleBack}
        onSaveDraft={() => {
          void handleSaveDraft();
        }}
        saveDraftDisabled={!isDirty}
      />
      <Toast
        visible={errorBanner !== null}
        kind="error"
        message={errorBanner ?? ""}
        onDismiss={() => setErrorBanner(null)}
      />
      {pickedKeys.some((key) => key.startsWith("invitees:")) ? (
        <Text style={styles.inviteesBanner} testID="compose-invitees-banner">{INVITEES_ONLY_BANNER}</Text>
      ) : null}
      <KeyboardAvoidingView
        style={[styles.kavHost, isWideDesktop ? styles.desktopKavHost : null]}
        behavior="padding"
        // #2262 — the replacement for the deleted `+42`. `behavior="padding"`
        // SHRINKS the content box, which is what makes the sheet give up height
        // and the `onLayout` measurement track the keyboard; a sticky-translate
        // would move the bar while leaving the sheet full height, putting the
        // toolbar and the body's bottom behind the keyboard — RC-1's failure
        // mode reproduced inside the sheet. Android fallback if a physical run
        // misbehaves under edge-to-edge is `behavior="height"`, no other change.
        keyboardVerticalOffset={DONE_BAR_OCCUPIED + MIN_VISIBLE_CLEARANCE + hostWindowTop}
      >
        {/* ORCH-0891 M2: ComposerCanvas wraps the editor column with a
            permanent right-hand EmailPreviewPane on wide-desktop. On
            narrow web + native, the Canvas is a Fragment passthrough —
            only the editor column renders, and the existing Modal-based
            preview (triggered by the commit bar's Preview button) shows
            on demand. Per SPEC §3.5.2 + DESIGN_SPEC §2. */}
        <ComposerCanvas
          editor={
            /* #2262 — THE THREE-BAND COLUMN. The children keep their order and
               their props; only the two wrapping Views are new, and they are
               what makes the action row structurally unreachable by anything
               that grows above it. */
            <View style={styles.column} testID="composer-column">
              {/* BAND B. `overflow: hidden` is the clip that turns RC-5's
                  +212pt of panel chrome into a non-event: growth inside here is
                  absorbed by the sheet shrinking, and any residual excess is
                  clipped HERE rather than displacing the commit bar. */}
              <View
                style={[styles.flexRegion, WEB_FLEX_REGION_RECOVERY]}
                testID="composer-flex-region"
              >
                {/* #2262 bpShort ladder step 2: below a 720pt viewport the
                    audience row and the channel tabs merge onto ONE row,
                    recovering ~62pt for the sheet. Keyed to a BOOLEAN from
                    `useResponsiveLayout`, not to a height number, so it fires at
                    most once per threshold crossing rather than per keyboard
                    frame. */}
                <View
                  style={[
                    styles.topRows,
                    isShort ? styles.topRowsShort : null,
                    typingMode ? styles.typingModeHidden : null,
                  ]}
                  testID="composer-top-rows"
                >
                  <View
                    style={[
                      styles.whoRow,
                      isWideDesktop ? styles.desktopWhoRow : null,
                      isShort ? styles.whoRowShort : null,
                    ]}
                  >
                    <ComposerStepWho
                      audienceName={audienceName}
                      reachableEmail={displayedReachable}
                      totalAudience={displayedAudienceTotal}
                      onOpenPicker={() => setShowAudiencePicker(true)}
                      disabled={brandId === null}
                      compact={isShort}
                      audienceLine={composerAudienceLine}
                      counting={composerAudienceCounting}
                    />
                  </View>

                  {/* META-ORCH-1161 Sub-B — channel selector (Email · SMS). Web
                      only since #4656: on a phone the method row below is both
                      "Send by" and the edit tabs. */}
                  {methodCardsFlow ? (
                    <View
                      style={[
                        styles.channelRow,
                        isShort ? styles.channelRowShort : null,
                      ]}
                    >
                      <ChannelTabs
                        selected={sendChannels}
                        onToggle={handleToggleChannel}
                        unavailable={channelUnavailable}
                        fallbackSentence={fallbackSentence}
                      />
                    </View>
                  ) : null}
                </View>

                {!methodCardsFlow ? (
                  <ComposerMethodRow
                    slim={typingMode}
                    selected={sendChannels}
                    active={activeEditTab}
                    onToggle={handleToggleChannel}
                    unavailable={channelUnavailable}
                    fallbackSentence={fallbackSentence}
                    onSelect={(kind) => {
                      // The email WebView may hold focus; never leave the
                      // keyboard attached to a hidden editor.
                      Keyboard.dismiss();
                      setEditTab(kind);
                    }}
                    // No per-tab counts: before the quote they are uneven (push
                    // unknown) and can overstate SMS. Ready to send has the real ones.
                  />
                ) : null}

                {/* #4972 — the pause banner sits in normal flow above the editor and pushes it
                    down; inside the Send bar it grew upward over the formatting toolbar. */}
                {composerHeld ? (
                  <View style={styles.heldBannerSlot} testID="composer-held-banner-slot">
                    <BrandEmailHealthBanner brandId={brandId} brandName={brandName} compact />
                  </View>
                ) : null}

                {sendChannels.has("email") ? (
                  <View
                    style={[
                      methodCardsFlow && (sendChannels.has("sms") || sendChannels.has("push"))
                        ? styles.editorSlotInFlow
                        : styles.editorSlot,
                      editTabsOn ? styles.editorSlotTabbed : null,
                      // #4656 — hidden, never unmounted: the WebView keeps its text.
                      editTabsOn && activeEditTab !== "email" ? styles.editorSlotHidden : null,
                    ]}
                    // #4656 — never flattened: toggling hidden styles on a
                    // flattened view makes Fabric recreate the native subtree,
                    // which rebuilds the email WebView empty.
                    collapsable={false}
                    pointerEvents={editTabsOn && activeEditTab !== "email" ? "none" : "auto"}
                    accessibilityElementsHidden={editTabsOn && activeEditTab !== "email"}
                    importantForAccessibility={
                      editTabsOn && activeEditTab !== "email" ? "no-hide-descendants" : "auto"
                    }
                    testID="composer-editor-slot"
                  >
                    <ComposerV2Editor
                      ref={editorHandleRef}
                      initialBodyHtml={body}
                      subject={subject}
                      onSubjectChange={onSubjectChange}
                      onBodyChange={onBodyChange}
                      editable={!scheduleMutation.isPending}
                      brandEvents={brandEvents}
                      templates={templates}
                      previewVariables={previewVariables}
                      brandName={brandName}
                      currentDraftIsDirty={isDirty}
                      onErrorToast={(msg) => setErrorBanner(msg)}
                      onAddForm={embeddedForm === null ? openFormPicker : undefined}
                      formattingShown={methodCardsFlow || typingMode}
                      onPickImage={brandId === null ? undefined : handlePickEmailImage}
                    />
                  </View>
                ) : sharedMessageShown ? (
                  /* Email off: the same one message, without the email toolbar.
                     #4656 — not shown when SMS is the only method. */
                  <View style={styles.plainMessage} testID="composer-plain-message">
                    <TextInput
                      value={subject}
                      onChangeText={onSubjectChange}
                      placeholder="Title"
                      placeholderTextColor={color.text3}
                      accessibilityLabel="Title"
                      style={styles.plainTitle}
                    />
                    <TextInput
                      value={body}
                      onChangeText={onBodyChange}
                      placeholder="Write to your people…"
                      placeholderTextColor={color.text3}
                      accessibilityLabel="Message"
                      multiline
                      style={styles.plainBody}
                    />
                  </View>
                ) : null}
                {(sendChannels.has("sms") || sendChannels.has("push")) &&
                !(editTabsOn && activeEditTab === "email") ? (
                  <ComposerMethodCards
                    inFlow={methodCardsFlow}
                    typingMode={typingMode}
                    style={methodCardsFlow
                      ? styles.methodCardsInFlow
                      : [
                          styles.methodCards,
                          sendChannels.has("email") && !editTabsOn ? styles.methodCardsUnderEditor : null,
                        ]}
                    testID="composer-method-cards"
                  >
                    {sendChannels.has("sms") && (!editTabsOn || activeEditTab === "sms") ? (
                      <SmsComposeCard
                        stacked
                        autoFillLabel={smsMessage.label}
                        value={smsBody}
                        onChangeText={(text) => {
                          setSmsBody(text);
                          setIsDirty(true);
                        }}
                        reachableSms={smsReachable}
                        reachNote={smsReachCaption}
                        currencyCode={currentBrand?.defaultCurrency ?? "USD"}
                        editable={!scheduleMutation.isPending}
                        includeFollowCta={includeSmsFollowCta}
                        brandName={brandName}
                        brandSlug={brandSlug}
                        onIncludeFollowCtaChange={(value) => {
                          setIncludeSmsFollowCta(value);
                          setIsDirty(true);
                        }}
                        brandId={brandId}
                        media={mmsComposeItems}
                        maxMedia={MMS_MAX_MEDIA}
                        uploading={mmsUploading}
                        onPickMedia={() => {
                          void handlePickMms();
                        }}
                        onRemoveMedia={handleRemoveMms}
                        onAddEvent={() => setEventLinkPickerOpen(true)}
                        onAddForm={embeddedForm === null ? openFormPicker : undefined}
                        appendedText={embeddedForm === null ? "" : BLAST_FORM_SMS_LINE}
                      />
                    ) : null}
                    {sendChannels.has("push") && (!editTabsOn || activeEditTab === "push") ? (
                      <PushComposeCard
                        autoFillLabel={pushMessage.label}
                        title={pushTitle}
                        body={pushBody}
                        onChangeBody={(text) => {
                          setPushBody(text);
                          setIsDirty(true);
                        }}
                        brandName={brandName ?? "Your brand"}
                        reason={pushAudienceReason}
                        onAddForm={embeddedForm === null ? openFormPicker : undefined}
                      />
                    ) : null}
                  </ComposerMethodCards>
                ) : null}
                {embeddedForm !== null ? (
                  <React.Suspense fallback={null}>
                    <BlastFormBlock
                      brandId={brandId}
                      formId={embeddedForm.formId}
                      formName={embeddedForm.name}
                      channels={{
                        email: sendChannels.has("email"),
                        sms: sendChannels.has("sms"),
                        push: sendChannels.has("push"),
                      }}
                      scheduled={sendMode === "schedule"}
                      onRemove={() => {
                        setEmbeddedForm(null);
                        setIsDirty(true);
                      }}
                    />
                  </React.Suspense>
                ) : null}
              </View>

              {/* The scrim is a BAND, not decoration: in flow, flexShrink: 0,
                  between Band B and Band C. Absolutely positioning it over the
                  sheet would restore an overlap of exactly the kind RC-3
                  measured, just prettier. */}
{/* #4656 — typing mode: the Send bar steps aside while the keyboard is up. */}
              {!typingMode ? (
                <>
              <ComposerCommitScrim />

              {/* BAND C. `onSendNow` and `onSchedule` were never two commands —
                  BOTH opened the same review sheet. One commit, one mode. */}
              <ComposerCommitBar
                onPreview={openPreviewOnEditTab}
                previewLabel={
                  previewOpensOn === "email" ? "Preview email" : "Preview message"
                }
                onPickTime={() => {
                  // The picker sets WHEN. It no longer needs the fields to
                  // validate first — choosing a time and carrying on writing is
                  // the point of the chip.
                  setShowSchedulePicker(true);
                }}
                sendMode={sendMode === "schedule" ? "scheduled" : "now"}
                scheduledShortLabel={scheduledChipLabel}
                scheduledLongLabel={scheduledLongLabel}
                onCommit={() => {
                  // F.10c hard-guard: refuse to open the review sheet if the
                  // core fields aren't filled. Mirrors the disabled state but
                  // defends against any case where the disabled visual slips
                  // (e.g. rapid taps mid-state-update).
                  const missing = missingFieldsLabel();
                  if (missing !== null) {
                    setErrorBanner(missing);
                    return;
                  }
                  // ORCH-1270 RC-3 — snapshot the send window at tap time (SMS).
                  captureSmsSendWindow();
                  if (isBookAudience) void openReviewWithServerPreview();
                  else setShowReview(true);
                }}
                commitDisabled={coreFooterDisabled}
                blockedReason={blockedReason}
                submitting={scheduleMutation.isPending}
                infoCaption={pacedCaptionText}
              />
                </>
              ) : null}
            </View>
          }
          preview={
            isWideDesktop ? (
              <ComposerPreviewTabs
                channels={sortBlastChannels(sendChannels)}
                active={previewChannel}
                onSelect={setPreviewTab}
                pane={renderMethodPreview(previewChannel)}
              />
            ) : undefined
          }
        />

        {/* Sub-sheets MUST render inside this parent KeyboardAvoidingView per
            feedback_rn_sub_sheet_must_render_inside_parent.md. */}
        <AudiencePickerSheet
          visible={showAudiencePicker}
          brandId={brandId}
          brandName={brandName}
          selectedAudienceId={audienceId}
          onClose={() => setShowAudiencePicker(false)}
          onSelect={handleSelectAudience}
          multiSelect={bookBlastEnabled
            ? { selectedKeys: pickedKeys, onDone: handleAudienceDone }
            : undefined}
          actorId={accountId}
          eventAudiencesAllowed={
            roleResolved &&
            currentBrandRole.accepted &&
            canPickEventAudience(currentBrandRole.rank)
          }
          bookBlastEnabled={bookBlastEnabled}
          manualGroupsEnabled={bookBlastEnabled && manualGroupFlag.data === true}
          circleAudienceEnabled={circleAudienceEnabled}
          circleReach={circlePickerState}
          onRetryCircleReach={() => {
            void loadCircleReach();
          }}
          sendChannels={sortBlastChannels(sendChannels)}
          canImport={canImportContacts}
          onImportFile={(bookBefore) => {
            void handleImportFile(bookBefore);
          }}
          importReturn={importReturn}
          onImportReturnHandled={() => setImportReturn(null)}
          onGoToPeople={() => router.push("/(tabs)/marketing/people" as never)}
        />
        <ComposerReviewSheet
          visible={showReview}
          onDismissed={sentAfterReview.onDismissed}
          audienceName={audienceName}
          audienceReason={sealedAudienceKind === "brand_followers"
            ? "They follow your brand"
            : sealedAudienceKind === "brand_circle_extended"
              ? "Friends of your followers"
              : undefined}
          recipientCount={displayedReachable}
          pacedBlock={pacedBlock}
          audienceGroups={groupFigures?.audienceSources.map((source) => ({
            key: source.key,
            name: source.name,
            detail: audienceSourceDetail(source),
          }))}
          subject={subject}
          scheduledLabel={scheduledLabel}
          isSendNow={sendMode === "now"}
          submitting={
            scheduleMutation.isPending ||
            bookConfirmMutation.isPending ||
            bookPreviewMutation.isPending ||
            siblingsPending
          }
          dismissDisabled={isBookAudience && bookConfirmMutation.isPending}
          onBack={closeReview}
          onClose={closeReview}
          onConfirm={handleConfirmSchedule}
          smsInfoNote={sendChannels.has("sms")}
          nextWindowLabel={nextWindowLabel}
          onScheduleForNextWindow={
            isBookAudience ? undefined : handleScheduleForNextWindow
          }
          // ORCH-1281 — SMS shows a MESSAGE row (wire body) instead of SUBJECT.
          channelKind={channel}
          messagePreview={channel === "push"
            ? pushBody.trim()
            : bodyWithFooter(smsBlastBodyWithFollow(smsBody, brandName, includeSmsFollowCta ? brandSlug : null)).slice(0, 160)}
          extraPushPreview={channel !== "push" && sendChannels.has("push") ? pushBody.trim() : null}
          sendingBy={isBookAudience
            ? sortBlastChannels(sendChannels).map((kind) => {
                const row = siblings.find((item) => item.channel === kind);
                const quote = kind === channel ? bookQuote : row?.quote ?? null;
                const allowance = quote?.allowance;
                return {
                  key: kind,
                  label: CHANNEL_LABEL[kind],
                  reachLabel: (kind === channel ? bookPreviewMutation.isPending : siblingsPending) && quote === null
                    ? "Checking reach…"
                    : quote === null ? "Reach unavailable" : methodReachLabel(kind, quote.reachableCount),
                  costLabel: kind === "push" || quote?.costKind === "not_metered"
                    ? "Free"
                    : quote === null
                      ? "Cost unavailable"
                      : smsCostLabel(quote, "row"),
                  allowanceLabel: allowance === undefined
                    ? undefined
                    : kind === "sms"
                      ? `${allowance.smsRemaining} of ${allowance.smsCap} texts left this month`
                      : kind === "email"
                        ? `${allowance.emailRemaining} of ${allowance.emailCap} emails left this month`
                        : "Unlimited",
                  error: kind === channel ? null : row?.error ?? null,
                  // #4656 — who gets the photo inside, who gets a link, and the texts it uses.
                  note: kind === "sms"
                    ? [unpricedSmsLine(quote?.unpricedCount), smsPhotoSplitLine(quote)]
                        .filter((line): line is string => line !== null)
                        .join(" ") || undefined
                    : undefined,
                  // #4273 P2-a — a method whose preview failed can be refreshed here.
                  onRetry: kind !== channel && quote === null && !siblingsPending && campaignId !== null
                    ? () => {
                        void openReviewWithServerPreview();
                      }
                    : undefined,
                };
              })
            : undefined}
          hasMedia={mmsMedia.length > 0}
          estimatedCostLabel={
            groupFigures !== null
              ? reviewTotalCostLabel(groupFigures, sendChannels.has("sms"), reviewSmsQuote !== null)
              : isBookAudience && bookQuote !== null && channel === "push"
              ? "Free · push is unlimited"
              : isBookAudience && bookQuote !== null
              ? bookQuote.costKind === "not_metered"
                ? "Provider cost not metered"
                : smsCostLabel(bookQuote, "total")
              : undefined
          }
          selectedCount={groupFigures?.selectedCount ?? (isBookAudience ? bookQuote?.selectedCount : undefined)}
          suppressedCount={
            groupFigures?.skippedCount ?? (isBookAudience ? bookQuote?.suppressedCount : undefined)
          }
          unavailableCount={
            groupFigures !== null ? 0 : isBookAudience ? bookQuote?.unavailableCount : undefined
          }
          quoteExpiresAt={isBookAudience ? bookQuote?.expiresAt : undefined}
          staleWarning={bookStaleWarning}
          disabledReason={isBookAudience
            ? combinedZeroReach
              ? COMBINED_ZERO_REACH_COPY
              : bookDisabledReason ?? reviewHold
            : null}
          unpricedNote={
            isBookAudience
              ? unpricedSmsLine(groupFigures?.unpricedSmsCount ?? reviewSmsQuote?.unpricedCount) ?? undefined
              : undefined
          }
          retryDisabled={isBookAudience && !bookOnline}
          staleDetail={bookStaleDetail}
          weekBlastWarning={bookWeekBlastWarning}
          onRetryPreview={
            isBookAudience && campaignId !== null
              ? () => {
                  void openReviewWithServerPreview();
                }
              : undefined
          }
        />
        {eventLinkPickerOpen ? (
          <React.Suspense fallback={null}>
            <SmsEventLinkPicker
              visible
              brandId={brandId}
              brandSlug={brandSlug}
              onClose={() => setEventLinkPickerOpen(false)}
              onPick={(event) => {
                setSmsBody(appendEventLink(smsBody, event.url));
                setIsDirty(true);
                setEventLinkPickerOpen(false);
              }}
            />
          </React.Suspense>
        ) : null}
        {formPickerOpen ? (
          <React.Suspense fallback={null}>
            <BlastFormPicker
              visible
              brandId={brandId}
              onClose={() => setFormPickerOpen(false)}
              onPick={(form) => {
                setEmbeddedForm({ formId: form.formId, name: form.name });
                setIsDirty(true);
                setFormPickerOpen(false);
              }}
            />
          </React.Suspense>
        ) : null}
        <SchedulePickerSheet
          visible={showSchedulePicker}
          initialIso={scheduledForIso}
          onClose={() => { reviewAfterSchedule.cancel(); setShowSchedulePicker(false); }}
          onDismissed={reviewAfterSchedule.onDismissed}
          onContinue={(iso) => {
            // F.10b race fix, #4969: iOS won't present a second Modal while the
            // first one is mid-dismiss. The review opens from the picker's own
            // onDismissed (no timer), once iOS reports the picker gone.
            setSendMode("schedule");
            setScheduledForIso(iso);
            reviewAfterSchedule.request();
            setShowSchedulePicker(false);
          }}
        />
        {/* F.10b: Inbox preview modal — renders the email exactly as the
            buyer will receive it (FROM/SUBJECT chrome, brand banner OR
            Mingla logo, variable-substituted body, inline event cards,
            unsubscribe footer). */}
        <Modal
          visible={showPreview}
          animationType="slide"
          presentationStyle="pageSheet"
          statusBarTranslucent
          onRequestClose={() => setShowPreview(false)}
        >
          <View style={styles.previewModal}>
            {/* #4656 design — on Android the preview window draws under the
                status bar, so the title and Done ran into the clock. A
                <SafeAreaView> here measured its OWN window and read 0, so the
                spacer takes the screen's top inset from the app's root
                (useSafeAreaInsets, read outside the Modal), as the shared
                Modal and Sheet do. iOS pageSheet already sits below it. */}
            {Platform.OS === "android" ? (
              <View
                style={[styles.previewTopInset, { height: previewTopInset }]}
                testID="composer-preview-top-inset"
              />
            ) : null}
            <View style={styles.previewHeader}>
              {/* ORCH-1281 — title tracks the channel. */}
              <Text style={styles.previewTitle}>
                {previewChannel === "email" ? "Inbox preview" : "Message preview"}
              </Text>
              <Pressable
                onPress={() => setShowPreview(false)}
                accessibilityRole="button"
                accessibilityLabel="Close preview"
                hitSlop={8}
                style={({ pressed }) => [
                  styles.previewDone,
                  pressed ? styles.previewDonePressed : null,
                ]}
              >
                <Text style={styles.previewDoneLabel}>Done</Text>
              </Pressable>
            </View>
            {/* #4273 — the same tabs as the desktop pane, one per ticked method. */}
            <ComposerPreviewTabs
              channels={sortBlastChannels(sendChannels)}
              active={previewChannel}
              onSelect={setPreviewTab}
              pane={renderMethodPreview(previewChannel)}
              surface="light"
            />
          </View>
        </Modal>
        {/* F.9: TemplatePreviewDrawer and InsertionBar moved back inside
            ComposerV2Editor (merged toolbar position requires them
            adjacent to subject + body). compose.tsx no longer mounts
            them directly. */}

        <ComposerSentConfirmation
          visible={showSentConfirmation}
          isSendNow={isSendNowConfirmation}
          deferredRecipientCount={bookDeferredConfirmationCount}
          skippedRecipientCount={bookSkippedConfirmationCount}
          deliveredRecipientCount={bookDeliveredConfirmationCount}
          failedRecipientCount={bookFailedConfirmationCount}
          unpricedRecipientCount={bookUnpricedConfirmationCount}
          pacedNote={sentPacedNote}
          held={sentHeld}
          channelResults={sentChannelResults}
          onDismiss={() => {
            setShowSentConfirmation(false);
            sanctionedExitRef.current = true;
            router.replace("/(tabs)/marketing/campaigns" as never);
          }}
          onViewInCampaigns={() => {
            setShowSentConfirmation(false);
            sanctionedExitRef.current = true;
            router.replace("/(tabs)/marketing/campaigns" as never);
          }}
        />
      </KeyboardAvoidingView>
    </View>
  );
}

// #4656 — the sent sheet's rows for the methods that went out after the lead.
function sentRowsFromSiblings(sent: readonly SiblingSendResult[]): SentChannelResult[] {
  return sent
    .filter((row) => row.ok)
    .map((row) => ({
      channel: row.channel,
      delivered: row.delivered,
      deferred: row.deferred ?? 0,
      failed: row.failed,
      scheduled: row.scheduled === true,
      held: row.held === true,
    }));
}

// V1's body_text was derived via the same stripHtml regex. Stage F keeps it
// as a local helper so the token-string → plain-text fallback is identical to
// what marketing-send reads on the server side.
function stripHtml(input: string): string {
  return input.replace(/<[^>]+>/g, "");
}

const styles = StyleSheet.create({
  inviteesBanner: {
    ...type.small,
    color: color.text1,
    fontWeight: "600",
    paddingHorizontal: space[4],
    paddingVertical: space[2],
  },
  host: {
    flex: 1,
    backgroundColor: color.canvas,
  },
  desktopHost: {
    marginHorizontal: space[4],
    marginTop: space[2],
    marginBottom: space[2],
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.lineStrong,
    backgroundColor: color.fill.inset,
    overflow: "hidden",
  },
  kavHost: {
    flex: 1,
    // I-AXIS-SCOPED-FLEX (#1501): every flexed axis carries an explicit zero
    // bound, so a tall child can never push the column past its parent.
    minHeight: 0,
  },
  /** #2262 — the three-band column. */
  column: {
    flex: 1,
    minHeight: 0,
  },
  /**
   * BAND B. Everything that can grow lives in here; the clip is what stops the
   * pathological case reaching the commit bar.
   */
  flexRegion: {
    flex: 1,
    minHeight: 0,
    overflow: "hidden",
  },
  topRows: {
    flexShrink: 0,
  },
  /**
   * #4273 — the SMS and push cards scroll in their own region, which is what
   * keeps the editor's WebView out of a ScrollView (Stage F.7) while Band B stays
   * bounded. Under the editor they share the height; alone they take all of it.
   */
  methodCards: { flex: 1, minHeight: 0 },
  methodCardsUnderEditor: { flex: 0, flexBasis: "50%", flexShrink: 1 },
  methodCardsInFlow: { flexShrink: 0 },
  editorSlot: { flex: 1, minHeight: 0 },
  // #4972 — in flow, never shrunk: the editor below gives way, nothing overlaps.
  heldBannerSlot: { flexShrink: 0, marginBottom: space[2] },
  // #4656 — the email editor while another method's tab is on screen.
  // #4656 — NOT display:none. Under the new architecture a display:none view
  // has its native views torn down, so the email WebView was rebuilt empty and
  // the host's email body vanished on a tab switch. Keep it laid out, out of
  // flow, invisible and untouchable instead.
  // #4656 — typing mode hides the audience and Send by rows (no WebView here).
  typingModeHidden: { display: "none" },
  editorSlotHidden: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    opacity: 0,
    zIndex: -1,
  },
  // #4656 — under the edit tabs the editor owns the whole sheet; the clip
  // keeps the WebView inside its own slot.
  editorSlotTabbed: { overflow: "hidden", marginTop: space[2] },
  // In flow the editor needs a height of its own, or the page scroller lends it none.
  editorSlotInFlow: { flexShrink: 0, height: 400 },
  plainMessage: {
    marginHorizontal: space[4],
    marginTop: space[2],
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: color.lineStrong,
    backgroundColor: color.fill.inset,
  },
  plainTitle: {
    ...type.body,
    minHeight: 44,
    paddingHorizontal: space[4],
    color: color.text1,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: color.lineStrong,
  },
  plainBody: {
    ...type.body,
    minHeight: 96,
    padding: space[4],
    color: color.text1,
    textAlignVertical: "top",
  },
  /** bpShort step 2: audience + channel merge onto one row (~62pt recovered). */
  topRowsShort: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[2],
    paddingHorizontal: space[4],
  },
  whoRowShort: {
    flex: 1,
    minWidth: 0,
    paddingHorizontal: 0,
  },
  channelRowShort: {
    flexShrink: 0,
    paddingHorizontal: 0,
  },
  desktopKavHost: {
    backgroundColor: "transparent",
  },
  centerHost: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  // F.9b: even-rhythm spacing — every section gets paddingV: spacing.xs.
  whoRow: {
    paddingHorizontal: space[4],
    paddingVertical: space[1],
    gap: space[1],
  },
  desktopWhoRow: {
    paddingTop: space[2],
    paddingBottom: space[1],
  },
  // META-ORCH-1161 Sub-B — channel selector row, same rhythm as whoRow.
  channelRow: {
    paddingHorizontal: space[4],
    paddingVertical: space[1],
  },
  // F.10b: Preview modal chrome — light "inbox" canvas behind the sheet,
  // white header with title + orange Done button. EmailPreviewPane fills
  // the rest.
  pushPreviewCanvas: {
    flex: 1,
    backgroundColor: color.ink,
    padding: space[4],
  },
  previewModal: {
    flex: 1,
    backgroundColor: color.paper,
  },
  previewTopInset: { backgroundColor: color.paper },
  previewHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: space[4],
    paddingVertical: space[2],
    backgroundColor: color.paper,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: color.paperPressed,
  },
  previewTitle: {
    ...type.row,
    color: color.ink,
    fontWeight: "700",
  },
  previewDone: {
    minHeight: 36,
    paddingHorizontal: space[4],
    borderRadius: radius.full,
    alignItems: "center",
    justifyContent: "center",
  },
  previewDonePressed: {
    opacity: 0.6,
  },
  previewDoneLabel: {
    ...type.body,
    color: color.ink,
    fontWeight: "700",
  },
});
