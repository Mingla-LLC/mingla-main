/**
 * ORCH-1150 — RsvpCreatorWizard — root component for the 6-step RSVP creator.
 *
 * Sibling clone of EventCreatorWizard, money-free. Steps: Basics / When /
 * Where / Cover / RSVP-setup / Preview. NO Tickets step, NO Stripe gate, NO
 * checkout. Publish routes through business_publish_rsvp_draft (never the event
 * publish RPC). Validation via validateRsvpStep / validateRsvpPublish.
 *
 * Reuses CreatorStep1Basics / CreatorStep2When (lockSingleDate) / CreatorStep3Where
 * / CreatorStep4Cover as-is; RsvpStep5Setup + RsvpStep7Preview are new.
 *
 * ORCH-1150: do NOT merge back into the event/ticket wizard. See SPEC §4.2.
 */

import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AppState,
  Image,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
// ORCH-0892-B v2: ScrollView via SmartScrollView wrapper. Keyboard listener
// + keyboardVisible/keyboardHeight state + auto-insets DELETED. KAS handles
// focused-input scroll. useKeyboardIsVisible() preserves dock-hide UX and
// (issue #1027) drives the deferred description-reveal scroll — no bespoke
// Keyboard.addListener (orch-0892 gate); the library primitive expresses it
// cleanly. Per SPEC §7.F.
import { ScrollView } from "../../wrappers/SmartScrollView";
import { useKeyboardIsVisible } from "../../wrappers/useKeyboardIsVisible";
import { useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAuth } from "../../context/AuthContext";

import {
  color,
  space,
  type,
} from "../../constants/designSystem";
import {
  DESKTOP_BEZEL_MARGIN,
  DESKTOP_RAIL_WIDTH,
  DESKTOP_TOP_INSET,
  DESKTOP_WIZARD_FORM_MAX_WIDTH,
  DESKTOP_WIZARD_RAIL_WIDTH,
} from "../../constants/desktopLayout";
import { useEventAtVenue } from "../../hooks/useEventAtVenue";
import { useResponsiveLayout } from "../../hooks/useResponsiveLayout";
import { useScrollToTopOnStepChange } from "../../hooks/useScrollToTopOnStepChange";
import {
  useServerCoverAdoption,
  type FetchServerCover,
} from "../../hooks/useServerCoverAdoption";
import type { ServerDraftCover } from "../../utils/draftCoverBase";
import { useBrandStripeStatus } from "../../hooks/useBrandStripeStatus";
import { type Brand } from "../../store/currentBrandStore";
import {
  useDraftEventStore,
  type DraftEvent,
} from "../../store/draftEventStore";
import {
  validateRsvpPublish,
  validateRsvpStep,
} from "../../utils/draftRsvpValidation";
import type { ValidationError } from "../../utils/draftEventValidation";
import { isDraftEventPristine } from "../../utils/draftEventPristine";
import { brandZoneForNewDraft } from "../../utils/timezones";
import {
  detectPaidPublishGuardReason,
  resolvePaidPublishGuardCopy,
} from "../../utils/paidPublishGuards";
import { switchChipInsOffThenProceed } from "../../utils/rsvpPublishWithoutChipIns";
import {
  readRpcFailureMessage,
  rsvpRpcFailureCopy,
} from "../../services/rsvpRpcFailure";
import { isChipInPayoutReady } from "../../utils/chipInPayoutReadiness";

import { Button } from "../ui/Button";
import { CONFIRM_DIALOG_EXIT_SETTLE_MS, ConfirmDialog } from "../ui/ConfirmDialog";
import { UNSAVED_AUTOSAVE_FAILED_DIALOG } from "../../utils/unsavedChangesGuard";
import { GlassCard } from "../ui/GlassCard";
import { Icon } from "../ui/Icon";
import { IconChrome } from "../ui/IconChrome";
import { Stepper } from "../ui/Stepper";
import type { StepperStep } from "../ui/Stepper";
import { TopBar } from "../ui/TopBar";
import { Toast } from "../ui/Toast";
// #1780 [bundle budget] — the invite surfaces come from their lazy owner, not
// from InvitePeopleStep directly. All four wizards are separate lazy route
// chunks, so a static import hoisted the whole invite cluster into `__common`,
// the boot payload every business-web visitor downloads (ORCH-1083 / #1509).
// See LazyInvitePeopleStep.tsx.
import {
  InvitePeoplePublishConfirmation,
  InvitePeopleStep,
  InvitePlanReviewSummary,
  type InviteNavigationState,
  InvitePlanSummaryBridge,
  PENDING_WIZARD_INVITE_SUMMARY,
  type WizardInvitePlanSummary,
} from "../invites/LazyInvitePeopleStep";
import {
  wizardInviteEstimateFailed,
  wizardInviteListFailed,
  wizardInviteSummaryReady,
} from "../invites/wizardInvitePublishGate";
import type { WizardInvitePlan, WizardInviteQuote } from "../../services/offeringInvitePlanService";
import { useFeatureFlag } from "../../hooks/useFeatureFlag";
import { useWizardHardwareBack } from "../../hooks/useWizardHardwareBack";
import { useUnsavedChangesGuard } from "../../hooks/useUnsavedChangesGuard";
import type { TurnoutInputSource } from "../../utils/turnoutInput";

/*
 * Desktop web wizard contract restored after regression:
 * useResponsiveLayout / isWideDesktop gate must protect the desktop-only
 * shell, renderDesktopAppRail, renderDesktopStepRail, desktopShell,
 * desktopTopBarWrap, desktopStepRail, desktopFormPane,
 * DESKTOP_RAIL_WIDTH, DESKTOP_TOP_INSET, DESKTOP_WIZARD_RAIL_WIDTH,
 * DESKTOP_WIZARD_FORM_MAX_WIDTH, and <TopBar leftKind="brand" />.
 * The mobile Stepper/chromeRow path must remain mobile/narrow-web only.
 */

import { CreatorStep1Basics } from "../event/LazyCreatorStep1Basics";
import { CreatorStep2When } from "../event/LazyCreatorStep2When";
import { CreatorStep3Where } from "../event/LazyCreatorStep3Where";
import {
  flushGuestPack,
  guestPackEventIdForDraft,
  hasPendingGuestPack,
  releaseGuestPackSession,
  useGuestPackPending,
} from "../../utils/guestPackGate";
// #4548 — the guest pack editor loads with its own chunk. Declared here, not in
// a shared module: a module shared by several lazy screens is hoisted into the
// eager boot chunk, and this one must stay out of it.
const GuestPackEditorLazy = React.lazy(async () => ({
  default: (await import("../event/GuestPackEditor")).GuestPackEditor,
}));

import { CreatorStep4Cover } from "../event/CreatorStep4Cover";
import { PublishErrorsSheet } from "../event/PublishErrorsSheet";
// issue #3827 — Step 5 loads lazily (see ../event/lazySettingsSteps.tsx).
import { RsvpStep5SetupLazy } from "../event/lazySettingsSteps";
import { RsvpStep7Preview } from "./RsvpStep7Preview";

// ISSUE-1001 — the official business lockup now imports from the canonical
// master @mingla/brand-assets (packages/brand-assets/mingla-business-logo.png);
// the app-local copy is deleted.
import { MINGLA_BUSINESS_LOGO } from "@mingla/brand-assets";
import { createDeferredTurnoutIntelProvider } from "../intel/createDeferredTurnoutIntelProvider";

// #5023 — City report while the date is being chosen; loads with the step that shows it.
const LazyCityReportWizardCard = React.lazy(async () => ({
  default: (await import("../cityReport/CityReportWizardCard")).CityReportWizardCard,
}));

// #1742 / ORCH-1083 — creator intelligence is loaded only inside a creator.
const LazyTurnoutIntelProvider = createDeferredTurnoutIntelProvider(
  async () => {
    const module = await import("../intel/TurnoutIntelProvider");
    return { default: module.TurnoutIntelRuntime };
  },
);

// #4420: a step keeps a subheading only when it adds something the title
// doesn't already say (Seth, 2026-11-16). Steps without one show no line.
const STEP_DEFS: readonly { title: string; subtitle?: string }[] = [
  { title: "Basics" },
  { title: "When" },
  { title: "Where", subtitle: "Venue or online link" },
  { title: "Cover" },
  { title: "RSVP", subtitle: "Capacity, plus-ones, approvals" },
  { title: "Invite people", subtitle: "Your Book, followers and groups" },
  { title: "Preview" },
];

const TOTAL_STEPS = STEP_DEFS.length;

const DESKTOP_WIZARD_NAV_ITEMS = [
  { label: "Home", icon: "home", href: "/(tabs)/home", active: false },
  { label: "Hub", icon: "calendar", href: "/(tabs)/hub/events", active: true },
  { label: "Ari", icon: "ari", href: "/(tabs)/ari", active: false },
  { label: "Blast", icon: "send", href: "/(tabs)/marketing", active: false },
] as const;

const discardErrorMessage = (error: unknown): string => {
  const message =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "";
  if (message.includes("insufficient_event_permission")) {
    return "You do not have permission to delete this draft for this brand.";
  }
  return "Could not delete draft. Try again.";
};

export type WizardExitMode = "published" | "discarded" | "abandoned";

/** Slug pair returned to the route handler so it can navigate to the
 * public event page after a successful publish (Cycle 6). */
export interface PublishedEventSlug {
  brandSlug: string;
  eventSlug: string;
}

export interface RsvpCreatorWizardProps {
  /** Resolved draft from useDraftById in the route handler. */
  draft: DraftEvent;
  brand: Brand | null;
  /** When 0..5 is provided, wizard opens at that step. Defaults to draft.lastStepReached. */
  initialStep?: number;
  /** True for /rsvp/create flow; false for /rsvp/[id]/edit (resume). */
  isCreateMode: boolean;
  /** Called when wizard exits — caller routes appropriately + shows Toast. */
  onExit: (
    mode: WizardExitMode,
    ctx?: { name?: string; slug?: PublishedEventSlug },
  ) => void;
  /** Push to /rsvp/[id]/preview when user taps mini-card or Preview button. */
  onOpenPreview: () => void;
  /** ORCH-1150 kept this optional for route-shape parity; since issue #1014 it
   *  IS invoked — the RSVP catch routes stripe_charges_disabled (ORCH-1291
   *  chip-in bank gate) and event_currency_required (currency-less brand) to
   *  the provider-neutral payments onboarding. */
  onOpenStripeOnboard?: (step?: number) => void;
  onAutosaveDraft?: (draft: DraftEvent) => void;
  /**
   * Reads the server draft's cover, so a cover video that finishes after its
   * Cover sheet closed lands on the draft (see useServerCoverAdoption). The
   * route passes `fetchServerDraftCover`; absent = adoption is off.
   */
  fetchServerCover?: FetchServerCover;
  /** issue #3040 — see EventCreatorWizard. Route-owned server-row resolver. */
  onRequireServerDraft?: () => Promise<string>;
  onDiscardServerDraft?: (draft: DraftEvent) => Promise<void>;
  /**
   * #3645 — an AWAITED save. Resolves with the draft as the server stored it,
   * and rejects when the save did not land. "Publish without chip-ins for now"
   * needs it: publish reads the stored draft, so chip-ins must be stored off
   * before the publish flow continues.
   */
  onSaveDraftNow?: (draft: DraftEvent) => Promise<DraftEvent>;
  onPublishDraft?: (draft: DraftEvent, invites: {
    selectionRevision: number | null;
    confirmed: boolean;
  }) => Promise<PublishedEventSlug>;
  serverSaveState?: {
    isSaving: boolean;
    hasError: boolean;
    lastSavedAt: string | null;
  };
}

interface ToastState {
  visible: boolean;
  message: string;
}

// #3431 — the deferred scroll-to-bottom reveal (#1027) runs only for the
// input that armed it, while that input still has focus.
//
// The armed flag used to be cleared only by a keyboard closing. A hardware
// keyboard (the simulator used to film the RSVP tutorial on 2026-09-17, an
// iPad, a Bluetooth keyboard) raises no keyboard for Description or the online
// link, so the reveal stayed armed across steps and fired on the next field
// that did raise a keyboard frame: RSVP Step 5's Max guests number pad threw
// the page to the bottom, then the keyboard-aware scroll pulled it back.
//
// React Native marks an input focused BEFORE calling its onFocus prop, so
// reading focus when the reveal is armed returns the field asking for it.
// `undefined` = this runtime cannot tell: the reveal runs, as before #3431.
const focusedTextInput = (): unknown => {
  const state = (
    TextInput as unknown as
      | { State?: { currentlyFocusedInput?: () => unknown } }
      | undefined
  )?.State;
  return typeof state?.currentlyFocusedInput === "function"
    ? (state.currentlyFocusedInput() ?? null)
    : undefined;
};

const revealStillOwnsFocus = (owner: unknown): boolean =>
  owner === undefined || (owner !== null && focusedTextInput() === owner);

/**
 * #3645 — how long to wait after one dialog closes before raising the next.
 * iOS presents one modal at a time and silently drops a second raised while the
 * first is still leaving (#1360). Equal to `DEFER_SETTLE_MS` in
 * utils/deferAfterDismiss.ts; written out here because that module is not on
 * this wizard's import boundary. Pinned equal by the #3645 RSVP suite.
 */
export const CHIP_IN_CHOICE_SETTLE_MS = 340;

// #3645 — the chip-in bank choice dialog is loaded the first time it opens.
// Most RSVPs never show it, so it stays out of the wizard's own chunk.
const LazyRsvpChipInBankChoiceDialog = React.lazy(
  () => import("./RsvpChipInBankChoiceDialog"),
);

export const RsvpCreatorWizard: React.FC<RsvpCreatorWizardProps> = ({
  draft: initialDraft,
  brand,
  initialStep,
  isCreateMode,
  onExit,
  onOpenPreview,
  onOpenStripeOnboard,
  onAutosaveDraft,
  fetchServerCover,
  onRequireServerDraft,
  onDiscardServerDraft,
  onSaveDraftNow,
  onPublishDraft,
  serverSaveState,
}) => {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { signOut } = useAuth();
  const { isWideDesktop } = useResponsiveLayout();

  // We re-read draft from store on every render so updateDraft patches
  // are reflected immediately. The `initialDraft` prop is only used for
  // mount-time defaults.
  const liveDraft =
    useDraftEventStore((s) => s.drafts.find((d) => d.id === initialDraft.id)) ??
    initialDraft;
  // #4490 07-A — Party Type is optional for an event at a venue.
  const atVenue = useEventAtVenue(liveDraft.id, liveDraft.brandId, "event");
  const venueOpts = useMemo(() => ({ atVenue }), [atVenue]);
  // #4548 — the guest pack's working copy lives for as long as this wizard does.
  const guestPackSessionId = guestPackEventIdForDraft(liveDraft.id);
  useEffect(
    () => () => releaseGuestPackSession(guestPackSessionId),
    [guestPackSessionId],
  );
  const updateDraft = useDraftEventStore((s) => s.updateDraft);
  const setLastStep = useDraftEventStore((s) => s.setLastStep);
  const deleteDraft = useDraftEventStore((s) => s.deleteDraft);
  const beginDraftEdit = useDraftEventStore((s) => s.beginDraftEdit);
  const endDraftEdit = useDraftEventStore((s) => s.endDraftEdit);
  const markDraftDirty = useDraftEventStore((s) => s.markDraftDirty);

  const [currentStep, setCurrentStep] = useState<number>(() => {
    const fallback = liveDraft.lastStepReached;
    return initialStep !== undefined &&
      initialStep >= 0 &&
      initialStep < TOTAL_STEPS
      ? initialStep
      : fallback;
  });
  const [showStepErrors, setShowStepErrors] = useState<boolean>(false);
  // #3645 — see StepBodyProps.focusFirstErrorSignal / scrollToStepOffset.
  const [focusFirstErrorSignal, setFocusFirstErrorSignal] = useState(0);
  const stepBodyYRef = useRef(0);
  const handleStepBodyLayout = useCallback(
    (event: { nativeEvent: { layout: { y: number } } }): void => {
      stepBodyYRef.current = event.nativeEvent.layout.y;
    },
    [],
  );
  const [discardDialogVisible, setDiscardDialogVisible] =
    useState<boolean>(false);
  const [publishConfirmVisible, setPublishConfirmVisible] =
    useState<boolean>(false);
  const [errorsSheetVisible, setErrorsSheetVisible] = useState<boolean>(false);
  const [pendingErrors, setPendingErrors] = useState<ValidationError[]>([]);
  const [isPublishing, setIsPublishing] = useState<boolean>(false);
  const [isDiscarding, setIsDiscarding] = useState<boolean>(false);
  // #4420 — edit mode, last autosave failed: confirm before leaving.
  const [autosaveLeaveVisible, setAutosaveLeaveVisible] = useState<boolean>(false);
  const [coverVideoProcessing, setCoverVideoProcessing] =
    useState<boolean>(false);
  const coverIntentVersionRef = useRef(0);
  const processingCoverRef = useRef<{ active: boolean; started: boolean; base: string | null }>({
    active: false, started: false, base: null,
  });
  const [discardError, setDiscardError] = useState<string | null>(null);
  // issue #3047 [rsvp-publish-reachable] — the publish dialog's OWN inline error,
  // rendered by ConfirmDialog's errorMessage slot. Mirrors discardError exactly.
  // See handleConfirmPublish for why this is not a Toast.
  const [publishError, setPublishError] = useState<string | null>(null);
  const [invitePlan, setInvitePlan] = useState<WizardInvitePlan | null>(null);
  const [inviteQuote, setInviteQuote] = useState<WizardInviteQuote | null>(null);
  const [inviteNavigation, setInviteNavigation] = useState<InviteNavigationState | null>(null);
  const [checkingInvitePublish, setCheckingInvitePublish] = useState(false);
  // #3446 — the wizard's autosave signal, for the hardware-back `busy` term
  // below. The route gives this wizard one save flag (`autosave.isSaving ||
  // discardServerDraft.isPending || publishServerDraft.isPending` in
  // app/rsvp/[id]/edit.tsx); `=== true` keeps it a boolean when the prop is
  // absent. A back press during a save must do nothing, so the draft the
  // server is taking is the draft the host was looking at.
  const isAutosaving = serverSaveState?.isSaving === true;
  const inviteFlag = useFeatureFlag("business_wizard_invite_selection_v1");
  // #1780 [bundle budget] — the saved selection arrives from the LAZY invite
  // module, not from a hook imported here. All four wizards are separate lazy
  // route chunks, so an eager `useOfferingInvitePlanSummary` import kept that
  // hook and offeringInvitePlanService in `__common`, the payload every
  // business-web visitor downloads. The bridge below calls the same hook with
  // the same inputs on the far side of the chunk and reports each result here;
  // the snapshot has the hook's own shape, so every expression that reads it is
  // unchanged. Until it arrives this is PENDING_WIZARD_INVITE_SUMMARY, which
  // reads as "still loading", so Publish readiness and the rollback step
  // correction stay CLOSED rather than acting on a value we do not have.
  const [persistedInvite, setPersistedInvite] =
    useState<WizardInvitePlanSummary>(PENDING_WIZARD_INVITE_SUMMARY);
  const inviteEnabled = inviteFlag.data === true ||
    (persistedInvite.plan.data?.selectedCount ?? 0) > 0;
  const inviteRollbackReady = inviteFlag.data === false &&
    !inviteFlag.isPending && !inviteFlag.isFetching && !inviteFlag.isError &&
    persistedInvite.plan.data?.selectedCount === 0 &&
    !persistedInvite.plan.isPending && !persistedInvite.plan.isFetching &&
    !persistedInvite.plan.isError;
  useEffect(() => {
    if (persistedInvite.plan.data !== undefined) setInvitePlan(persistedInvite.plan.data);
    if (persistedInvite.quote.data !== undefined) setInviteQuote(persistedInvite.quote.data);
  }, [persistedInvite.plan.data, persistedInvite.quote.data]);
  useEffect(() => {
    if (inviteFlag.data === false && persistedInvite.plan.data?.selectedCount === 0) {
      setCurrentStep((value) => value === 5 ? 6 : value);
    }
  }, [inviteFlag.data, persistedInvite.plan.data?.selectedCount]);
  // #4420 — nobody invited: Publish never waits on the delivery estimate.
  const inviteGateInput = {
    inviteEnabled, plan: invitePlan, quote: inviteQuote, summary: persistedInvite,
  };
  const inviteSummaryReady = wizardInviteSummaryReady(inviteGateInput);
  const inviteEstimateFailed = wizardInviteEstimateFailed(inviteGateInput);
  const inviteListFailed = wizardInviteListFailed(inviteGateInput);
  const invitePublishReady = inviteEnabled ? inviteSummaryReady : inviteRollbackReady;
  const handleInvitePlanChange = useCallback((
    plan: WizardInvitePlan | null,
    quote: WizardInviteQuote | null,
    navigation: InviteNavigationState,
  ) => {
    setInvitePlan(plan);
    setInviteQuote(quote);
    setInviteNavigation(navigation);
  }, []);
  const visibleStepDefs = useMemo(
    () => STEP_DEFS.map((definition, index) => ({ definition, index }))
      .filter(({ index }) => inviteEnabled || index !== 5),
    [inviteEnabled],
  );
  const visibleStepNumber = !inviteEnabled && currentStep === 6 ? 6 : currentStep + 1;
  const stepSubtitle: string | undefined = currentStep === 5
    ? "Choose who to invite. Nothing sends until this RSVP is published."
    : STEP_DEFS[currentStep]?.subtitle;
  const [toast, setToast] = useState<ToastState>({
    visible: false,
    message: "",
  });
  // Track keyboard state — used to (a) hide the bottom dock during
  // typing so it doesn't take space between focused input and keyboard,
  // (b) apply dynamic paddingBottom to the ScrollView so manual scroll
  // can position bottom-most inputs above the keyboard.
  // ORCH-0892-B v2: keyboardVisible/keyboardHeight state DELETED.
  // useKeyboardIsVisible() preserves dock-hide UX (line ~915). KAS via
  // SmartScrollView handles focused-input scroll.
  const keyboardVisible = useKeyboardIsVisible();
  const turnoutSource = useMemo<TurnoutInputSource>(
    () => ({
      kind: "rsvp",
      draft: liveDraft,
      brandDefaultCurrency: brand?.defaultCurrency ?? null,
    }),
    [brand?.defaultCurrency, liveDraft],
  );
  const latestDraftRef = useRef<DraftEvent>(liveDraft);
  const clientRevisionRef = useRef<number>(liveDraft.clientRevision ?? 0);
  const lastStepSyncKeyRef = useRef<string | null>(null);
  const autosaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    latestDraftRef.current = liveDraft;
    clientRevisionRef.current = Math.max(
      clientRevisionRef.current,
      liveDraft.clientRevision ?? 0,
    );
  }, [liveDraft]);

  useEffect(() => {
    beginDraftEdit(initialDraft.id);
    return (): void => {
      endDraftEdit(initialDraft.id);
    };
  }, [beginDraftEdit, endDraftEdit, initialDraft.id]);

  // #1022 A/F-8 — exit flush. Autosave is debounced 700ms; leaving the wizard
  // or backgrounding the app inside that window previously just cleared the
  // timer, silently discarding the pending write. A colour picked and then
  // immediately followed by Continue (or a home-swipe) was lost.
  const onAutosaveDraftRef = useRef(onAutosaveDraft);
  useEffect(() => {
    onAutosaveDraftRef.current = onAutosaveDraft;
  }, [onAutosaveDraft]);

  const flushPendingAutosave = useCallback((): void => {
    if (autosaveTimerRef.current === null) return;
    clearTimeout(autosaveTimerRef.current);
    autosaveTimerRef.current = null;
    const pending = latestDraftRef.current;
    if (pending === undefined || pending === null) return;
    const flush = onAutosaveDraftRef.current;
    if (flush === undefined) return;
    flush(pending);
  }, []);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (next): void => {
      if (next === "background" || next === "inactive") {
        flushPendingAutosave();
      }
    });
    return (): void => {
      subscription.remove();
      flushPendingAutosave();
    };
  }, [flushPendingAutosave]);

  const queueAutosave = useCallback(
    (draft: DraftEvent): void => {
      if (onAutosaveDraft === undefined) return;
      if (autosaveTimerRef.current !== null) {
        clearTimeout(autosaveTimerRef.current);
      }
      autosaveTimerRef.current = setTimeout(() => {
        autosaveTimerRef.current = null;
        onAutosaveDraft(draft);
      }, 700);
    },
    [onAutosaveDraft],
  );

  // ScrollView ref — exposed to step bodies via `scrollToBottom`
  // callback. Bottom-most multiline inputs (Step 1 Description) call
  // this on focus because iOS's `automaticallyAdjustKeyboardInsets`
  // doesn't reliably scroll-to-focused-input for multiline TextInputs
  // in this nested layout (verified by smoke 2026-04-30).
  const scrollViewRef = useRef<ScrollView | null>(null);
  // Each step opens at the top — the ScrollView is shared by every step.
  useScrollToTopOnStepChange(scrollViewRef, currentStep);
  // issue #1027 (iOS description-reveal REGRESSION) — deferred scroll-to-bottom.
  // The RSVP wizard REUSES CreatorStep1Basics, so its Description field hits the
  // exact same reveal path. Set by step bodies on input focus, consumed when the
  // keyboard finishes rising. WHY the defer is load-bearing on native:
  // SmartScrollView is a KeyboardAwareScrollView that, on keyboard show, appends
  // a `paddingBottom: keyboardHeight + 1` spacer to its content (KAS source
  // index.tsx:405-430). `scrollToEnd` only lands the focused field ABOVE the
  // keyboard once that spacer exists. Firing it in a bare requestAnimationFrame
  // (~16ms after focus) ran it against the PRE-keyboard content height and
  // FOUGHT KAS's caret-scroll — a nondeterministic race that over-scrolled the
  // tall multiline off-screen on iOS. We defer the reveal to the moment the
  // keyboard is fully shown so scrollToEnd runs against the padded content height
  // and the ENTIRE box lands above the keyboard.
  //
  // The "keyboard fully shown" trigger is the repo's CANONICAL keyboard primitive
  // `useKeyboardIsVisible()` — react-native-keyboard-controller's `useKeyboardState`,
  // whose `isVisible` flips true on `keyboardDidShow` (AFTER the KAS spacer is
  // applied) — NOT a bespoke `Keyboard.addListener` (forbidden by the orch-0892
  // gate). Its web wrapper is a library-free constant `false`, so the web bundle
  // stays clean and the deferred effect is inert on web (web scrolls immediately
  // in scrollToBottom below).
  // I-PROPOSED-1027-WIZARD-REVEAL-DEFERRED-TO-KEYBOARD-SHOWN.
  const pendingScrollToBottomRef = useRef<boolean>(false);
  // #3431 — the input that armed the reveal (focusedTextInput above).
  const revealOwnerRef = useRef<unknown>(undefined);
  const keyboardVisibleRef = useRef<boolean>(keyboardVisible);

  const performScrollToEnd = useCallback((): void => {
    requestAnimationFrame((): void => {
      scrollViewRef.current?.scrollToEnd({ animated: true });
    });
  }, []);

  // #3645 — bring a point inside the step body into view (an invalid field
  // that cannot take keyboard focus).
  const scrollToStepOffset = useCallback((y: number): void => {
    scrollViewRef.current?.scrollTo({
      y: Math.max(0, stepBodyYRef.current + y - 16),
      animated: true,
    });
  }, []);

  const scrollToBottom = useCallback((): void => {
    // Web scrolls immediately (plain ScrollView, no KAS spacer). On native, if
    // the keyboard is ALREADY up the spacer is applied so scroll now; otherwise
    // ARM the pending flag and let the keyboard-visible effect below fire once
    // the keyboard has finished rising (padded content height).
    if (Platform.OS === "web" || keyboardVisibleRef.current) {
      performScrollToEnd();
      return;
    }
    revealOwnerRef.current = focusedTextInput();
    pendingScrollToBottomRef.current = true;
  }, [performScrollToEnd]);

  // Consume the pending reveal when `useKeyboardIsVisible()` flips true — the
  // library's keyboardDidShow-backed signal, delivered AFTER the KAS
  // paddingBottom spacer is applied. On web the hook is a constant false
  // (library-free wrapper), so this effect is inert there.
  useEffect(() => {
    keyboardVisibleRef.current = keyboardVisible;
    if (keyboardVisible) {
      if (pendingScrollToBottomRef.current) {
        pendingScrollToBottomRef.current = false;
        // #3431 — only for the field that armed it, while it still has focus.
        if (revealStillOwnsFocus(revealOwnerRef.current)) {
          performScrollToEnd();
        }
      }
    } else {
      // keyboard dismissed — drop any stale pending reveal.
      pendingScrollToBottomRef.current = false;
    }
  }, [keyboardVisible, performScrollToEnd]);

  // ORCH-1150 — RSVP is moneyless: no Stripe/payout gate.
  const stepErrors: ValidationError[] = useMemo(
    () => validateRsvpStep(currentStep, liveDraft, venueOpts),
    [currentStep, liveDraft, venueOpts],
  );

  // #4420 B7 — the clickable stepper. Indices are ordinals among the VISIBLE
  // steps (Invite people hides when the invite flag is off). A step is
  // reachable up to the first step the EXISTING validator rejects; no new rule.
  const currentOrdinal = Math.max(
    0,
    visibleStepDefs.findIndex(({ index }) => index === currentStep),
  );
  const furthestValidOrdinal = useMemo((): number => {
    const firstInvalid = visibleStepDefs.findIndex(
      ({ index }) => validateRsvpStep(index, liveDraft, venueOpts).length > 0,
    );
    return firstInvalid === -1 ? visibleStepDefs.length - 1 : firstInvalid;
  }, [visibleStepDefs, liveDraft, venueOpts]);
  const visibleStepperSteps = useMemo<StepperStep[]>(
    () => visibleStepDefs.map(({ definition, index }) => {
      const firstError =
        index === currentStep && showStepErrors ? stepErrors[0]?.message : undefined;
      return firstError !== undefined
        ? { id: `step-${index + 1}`, label: definition.title, state: "error" as const, firstError }
        : { id: `step-${index + 1}`, label: definition.title };
    }),
    [visibleStepDefs, currentStep, showStepErrors, stepErrors],
  );

  // ORCH-1335 — provider-aware chip-in payout readiness (mirrors pg_brand_can_collect).
  // Fresh Stripe truth via the hook; Paystack via the brand subaccount; loading → false.
  // Drives the RsvpStep5Setup callout swap (nudge ↔ "Payouts are on"); does NOT gate publish.
  const chipInStripeStatus = useBrandStripeStatus(brand?.id ?? null);
  const chipInPayoutReady = useMemo(
    () => isChipInPayoutReady(brand, chipInStripeStatus.data?.status),
    [brand, chipInStripeStatus.data?.status],
  );

  // Track that the user has reached this step (for resume semantics).
  useEffect(() => {
    const cached = useDraftEventStore.getState().getDraft(liveDraft.id);
    const base = cached ?? latestDraftRef.current;
    const nextLastStep = Math.max(base.lastStepReached, currentStep);
    const syncKey = `${liveDraft.id}:${nextLastStep}`;
    if (lastStepSyncKeyRef.current === syncKey) {
      return;
    }
    lastStepSyncKeyRef.current = syncKey;
    setLastStep(liveDraft.id, currentStep);
    if (base.lastStepReached >= currentStep) {
      return;
    }
    const nextRevision = clientRevisionRef.current + 1;
    clientRevisionRef.current = nextRevision;
    markDraftDirty(liveDraft.id, nextRevision);
    updateDraft(liveDraft.id, { clientRevision: nextRevision });
    queueAutosave({
      ...base,
      lastStepReached: nextLastStep,
      clientRevision: nextRevision,
      updatedAt: new Date().toISOString(),
    });
  }, [
    currentStep,
    liveDraft.id,
    markDraftDirty,
    queueAutosave,
    setLastStep,
    updateDraft,
  ]);

  // One-shot timezone auto-detect for legacy drafts (those created before
  // Cycle 3 rework v2 Fix #4 was shipped — they hold the hardcoded
  // "Europe/London" default). If the device's detected zone differs from
  // London, override the draft's timezone. Users actually in London see
  // no change. Users who manually picked London via the sheet on a
  // non-London device will get overridden — acceptable edge case
  // (negligible likelihood + the sheet picker still allows re-override).
  // Runs once per draft.id mount.
  useEffect(() => {
    if (liveDraft.timezone !== "Europe/London") return;
    let detected: string | null = null;
    try {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      detected = typeof tz === "string" && tz.length > 0 ? tz : null;
    } catch {
      detected = null;
    }
    if (detected !== null && detected !== "Europe/London") {
      updateDraft(liveDraft.id, { timezone: detected });
    }
  }, [liveDraft.id, liveDraft.timezone, updateDraft]);

  // #4572 7e (D9) — a NEW draft starts in the brand's saved time zone (then
  // the payout / payment country, then the currency), not whatever zone the
  // device happens to be in. Once per draft, only while nothing is dated yet
  // and the zone is still the device default; the host can still change it.
  // One rule for every wizard: brandZoneForNewDraft (utils/timezones).
  const brandZoneAppliedRef = useRef<string | null>(null);
  useEffect(() => {
    if (brandZoneAppliedRef.current === liveDraft.id) return;
    if (brand === null) return;
    brandZoneAppliedRef.current = liveDraft.id;
    const zone = brandZoneForNewDraft({
      brand,
      draftDate: liveDraft.date,
      draftTimezone: liveDraft.timezone,
    });
    if (zone !== null) updateDraft(liveDraft.id, { timezone: zone });
  }, [brand, liveDraft.date, liveDraft.id, liveDraft.timezone, updateDraft]);

  // ORCH-1355 F-1/F-3 — handleUpdate MUST be STABLE and build the autosave
  // payload from the store's FRESH post-write state, never from a captured
  // `liveDraft`. Two sequential writes in one handler (e.g. capacity-OFF
  // clearing waitlist) previously both closed over the SAME stale `liveDraft`,
  // so the second write's `{...liveDraft, ...patch}` re-introduced the first
  // write's old value and the debounced autosave dropped it — the server echoed
  // the stale value back and the toggle snapped ON. Reading getState() after the
  // synchronous store merge makes sequential writes COMPOUND. Deps hold only
  // stable references (initialDraft.id + Zustand setters) so the callback keeps
  // one identity across keystrokes/taps. See I-PROPOSED-1355-WIZARD-UPDATE-CALLBACK-STABLE.
  const draftId = initialDraft.id;
  const handleUpdate = useCallback(
    (
      patch: Partial<Omit<DraftEvent, "id" | "brandId" | "createdAt">>,
    ): void => {
      if (Object.prototype.hasOwnProperty.call(patch, "coverMediaUrl")) {
        coverIntentVersionRef.current += 1;
      }
      const nextRevision = clientRevisionRef.current + 1;
      clientRevisionRef.current = nextRevision;
      const revisionedPatch = {
        ...patch,
        clientRevision: nextRevision,
      };
      markDraftDirty(draftId, nextRevision);
      updateDraft(draftId, revisionedPatch);
      const fresh =
        useDraftEventStore.getState().getDraft(draftId) ??
        latestDraftRef.current;
      const nextDraft: DraftEvent = {
        ...fresh,
        updatedAt: new Date().toISOString(),
      };
      latestDraftRef.current = nextDraft;
      queueAutosave(nextDraft);
    },
    [draftId, markDraftDirty, queueAutosave, updateDraft],
  );

  const handleShowToast = useCallback((message: string): void => {
    setToast({ visible: true, message });
  }, []);

  // A cover video picked on the Cover step finishes on the SERVER, often after
  // its sheet closed. Adopt it into the draft (card + Preview + next autosave)
  // unless the host changed the cover since; keep checking while it processes.
  const handleAdoptServerCover = useCallback(
    (cover: ServerDraftCover): void => {
      handleUpdate({ ...cover });
    },
    [handleUpdate],
  );
  const handleCoverProcessingChange = useCallback((processing: boolean): void => {
    const tracked = processingCoverRef.current;
    if (processing && !tracked.active) {
      // A later upload must not be completed by an earlier in-flight read.
      if (tracked.started) coverIntentVersionRef.current += 1;
      tracked.base = latestDraftRef.current.coverMediaUrl ?? null;
    }
    // An idle/ready notification also establishes the previous job boundary.
    tracked.started = true;
    tracked.active = processing;
    setCoverVideoProcessing(processing);
  }, []);
  const handleCoverReconciled = useCallback((cover: ServerDraftCover | null): void => {
    const tracked = processingCoverRef.current;
    if (tracked.active && cover?.coverMediaType === "video" &&
        cover.coverMediaUrl !== null && cover.coverMediaUrl !== tracked.base) {
      tracked.active = false;
      setCoverVideoProcessing(false);
    }
  }, []);
  useServerCoverAdoption({
    draftId,
    fetchServerCover,
    localCoverUrl: liveDraft.coverMediaUrl ?? null,
    watching: coverVideoProcessing,
    pulse: currentStep,
    onAdopt: handleAdoptServerCover,
    onReconciled: handleCoverReconciled,
    getCoverIntentVersion: () => coverIntentVersionRef.current,
    onReadError: () => handleShowToast("Couldn't refresh your cover. Retrying shortly."),
  });

  const handleDismissToast = useCallback((): void => {
    setToast((prev) => ({ ...prev, visible: false }));
  }, []);

  // ---- Navigation handlers ----

  const isFirstStep = currentStep === 0;
  const isLastStep = currentStep === TOTAL_STEPS - 1;

  const isDraftPristine = useCallback((): boolean => {
    return isDraftEventPristine(liveDraft);
  }, [liveDraft]);

  const discardDraft = useCallback(
    async (draft: DraftEvent): Promise<void> => {
      if (autosaveTimerRef.current !== null) {
        clearTimeout(autosaveTimerRef.current);
        autosaveTimerRef.current = null;
      }
      // #4764 — when the route passes a discard handler it owns EVERY discard
      // (local and server), so it can keep this wizard mounted until the exit
      // (useDiscardLatch). Only a route without one deletes the local draft here.
      if (onDiscardServerDraft === undefined) {
        deleteDraft(draft.id);
        return;
      }
      await onDiscardServerDraft(draft);
    },
    [deleteDraft, onDiscardServerDraft],
  );

  // Chrome "X" — always exits the wizard to the Events tab. Independent
  // of which step the user is on; the dock's Back button handles step
  // navigation. Discard ConfirmDialog still appears in create-mode if
  // the draft has edits.
  const handleClose = useCallback((): void => {
    if (isCreateMode) {
      // #4548 — a typed guest pack change makes the draft not pristine, so
      // closing asks through the same discard confirm.
      if (isDraftPristine() && !hasPendingGuestPack(guestPackSessionId)) {
        void (async (): Promise<void> => {
          try {
            await discardDraft(liveDraft);
            onExit("abandoned");
          } catch (error) {
            handleShowToast(discardErrorMessage(error));
          }
        })();
      } else {
        setDiscardError(null);
        setDiscardDialogVisible(true);
      }
    } else if (serverSaveState?.hasError === true) {
      // #4420 — edit mode autosaves, so leaving loses nothing, unless the
      // last autosave failed: then ask before the unsaved edits are dropped.
      setAutosaveLeaveVisible(true);
    } else if (hasPendingGuestPack(guestPackSessionId)) {
      // #4548 — edit mode autosaves its fields; the guest pack has no
      // autosave, so it is saved on the way out (the same save-first rule as
      // Continue). A failed save keeps the host here with the toast.
      void flushGuestPack(guestPackSessionId).then((result) => {
        if (result.ok) onExit("abandoned");
        else handleShowToast(result.message);
      });
    } else {
      // Edit mode: auto-save semantics — simple exit, no dialog.
      onExit("abandoned");
    }
  }, [
    guestPackSessionId,
    serverSaveState?.hasError,
    isCreateMode,
    isDraftPristine,
    discardDraft,
    liveDraft,
    onExit,
    handleShowToast,
  ]);

  // Dock "Back" button — decrement step. Step 1's dock has no Back
  // (chrome X handles wizard exit instead).
  const handleStepBack = useCallback((): void => {
    if (currentStep === 5 && inviteNavigation?.phase === "saving") return;
    setShowStepErrors(false);
    setCurrentStep((prev) => prev === 6 && !inviteEnabled ? 4 : Math.max(0, prev - 1));
  }, [currentStep, inviteEnabled, inviteNavigation?.phase]);

  // #4420 B7 — jump to a reachable step from the stepper. Same guards as the
  // dock Back: never while Invite people is still saving its selection, and
  // never while Publish is re-reading the invite plan (#1780).
  const handleStepPress = useCallback((ordinal: number): void => {
    const target = visibleStepDefs[ordinal]?.index;
    if (target === undefined || target === currentStep) return;
    if (currentStep === 5 && inviteNavigation?.phase === "saving") return;
    if (checkingInvitePublish || isPublishing) return;
    if (ordinal > Math.max(furthestValidOrdinal, currentOrdinal)) return;
    setShowStepErrors(false);
    setCurrentStep(target);
  }, [
    visibleStepDefs,
    currentStep,
    inviteNavigation?.phase,
    checkingInvitePublish,
    isPublishing,
    furthestValidOrdinal,
    currentOrdinal,
  ]);

  // #3446 — Android back = this wizard's own Back (step > 1) or close (step 1). See I-3446-WIZARD-ANDROID-BACK-IS-STEP-BACK.
  useWizardHardwareBack({
    isFirstStep,
    busy: isPublishing || checkingInvitePublish || isDiscarding || isAutosaving,
    exitSurfaced: discardDialogVisible || autosaveLeaveVisible || toast.visible,
    onStepBack: handleStepBack,
    onExit: handleClose,
  });
  // #4548 — web reload / tab close with a typed, unsaved guest pack asks first
  // (the fields autosave; the pack is saved only by Continue, Publish or Close).
  const guestPackPending = useGuestPackPending(guestPackSessionId);
  useUnsavedChangesGuard({ dirty: guestPackPending, onRequestLeave: handleClose });

  const handleCloseDiscardDialog = useCallback((): void => {
    if (isDiscarding) return;
    setDiscardDialogVisible(false);
    setDiscardError(null);
  }, [isDiscarding]);

  const handleConfirmDiscard = useCallback(async (): Promise<void> => {
    setDiscardError(null);
    setIsDiscarding(true);
    try {
      await discardDraft(liveDraft);
      setDiscardDialogVisible(false);
      setTimeout(() => onExit("discarded"), CONFIRM_DIALOG_EXIT_SETTLE_MS);
    } catch (error) {
      setDiscardError(discardErrorMessage(error));
    } finally {
      setIsDiscarding(false);
    }
  }, [discardDraft, liveDraft, onExit]);

  const handleContinue = useCallback((): void => {
    if (currentStep === 5) {
      if (inviteNavigation?.phase === "error") inviteNavigation.retry();
      if (inviteNavigation?.phase !== "ready") return;
    }
    const errs = validateRsvpStep(currentStep, liveDraft, venueOpts);
    if (errs.length > 0) {
      setShowStepErrors(true);
      // #3645 — never a silent refusal: the step moves to its first invalid
      // field (the caption alone could be off screen).
      setFocusFirstErrorSignal((signal) => signal + 1);
      return;
    }
    // Advance.
    const advance = (): void => {
      setShowStepErrors(false);
      setCurrentStep((prev) => prev === 4 && !inviteEnabled
        ? 6
        : Math.min(TOTAL_STEPS - 1, prev + 1));
    };
    // #4548 — a changed guest pack is saved first; if that fails the host stays
    // on this step with the toast and nothing typed is lost.
    const packId = guestPackEventIdForDraft(liveDraft.id);
    if (hasPendingGuestPack(packId)) {
      void flushGuestPack(packId).then((result) => {
        if (!result.ok) {
          handleShowToast(result.message);
          return;
        }
        advance();
      });
      return;
    }
    advance();
  }, [currentStep, liveDraft, venueOpts, inviteEnabled, inviteNavigation, handleShowToast]);

  // ---- Publish gate (no Stripe — RSVP is moneyless) ----

  // #3645 — chip-ins on, brand cannot collect: a CHOICE at Publish, not a
  // refusal. The RSVP is free and can always go live.
  const [chipInChoiceVisible, setChipInChoiceVisible] = useState(false);
  // Mounted from its first opening onwards, so closing keeps its exit animation.
  const [chipInChoiceLoaded, setChipInChoiceLoaded] = useState(false);
  const openChipInChoice = useCallback((): void => {
    setChipInChoiceLoaded(true);
    setChipInChoiceVisible(true);
  }, []);
  // The latest handlePublishTap, so "Publish without chip-ins" continues with
  // the draft AFTER chip-ins were switched off, not the one captured earlier.
  const resumePublishRef = useRef<() => void>(() => undefined);
  // Readiness is only trusted once the provider status has actually loaded;
  // while it is loading or failed, the server's own refusal decides (below).
  const chipInReadinessKnown =
    brand !== null &&
    !chipInStripeStatus.isLoading &&
    !chipInStripeStatus.isError;

  const handlePublishTap = useCallback(async (): Promise<void> => {
    // #4548 — publish saves a changed guest pack first; a failed save keeps the host here.
    const packResult = await flushGuestPack(
      guestPackEventIdForDraft(liveDraft.id),
    );
    if (!packResult.ok) {
      handleShowToast(packResult.message);
      return;
    }
    const errs = validateRsvpPublish(liveDraft, venueOpts);
    if (errs.length > 0) {
      setPendingErrors(errs);
      setErrorsSheetVisible(true);
      return;
    }
    if (
      liveDraft.rsvpContributionEnabled &&
      chipInReadinessKnown &&
      !chipInPayoutReady
    ) {
      openChipInChoice();
      return;
    }
    if (!inviteEnabled) {
      if (!inviteRollbackReady) {
        handleShowToast("Checking saved invite plans before publishing.");
        return;
      }
      setInvitePlan(persistedInvite.plan.data ?? null);
      setInviteQuote(null);
      setPublishError(null);
      setPublishConfirmVisible(true);
      return;
    }
    setCheckingInvitePublish(true);
    try {
      const latest = await persistedInvite.refreshAuthoritative();
      setInvitePlan(latest.plan);
      setInviteQuote(latest.quote);
      if (latest.quote === null) {
        if (latest.plan.selectedCount === 0) {
          setPublishError(null);
          setPublishConfirmVisible(true);
        } else {
          handleShowToast("Refresh the invite estimate before publishing.");
        }
        return;
      }
      if (latest.quote.selectionRevision !== latest.plan.selectionRevision ||
          latest.quote.selectionHash !== latest.plan.selectionHash) {
        handleShowToast("Checking the latest invite delivery estimate…");
        return;
      }
      setPublishError(null);
      setPublishConfirmVisible(true);
    } catch {
      handleShowToast("Refresh the invite estimate before publishing.");
    } finally {
      setCheckingInvitePublish(false);
    }
  }, [liveDraft, venueOpts, handleShowToast, persistedInvite, inviteEnabled,
    inviteRollbackReady, inviteFlag.data, chipInReadinessKnown,
    chipInPayoutReady, openChipInChoice]);

  useEffect(() => {
    resumePublishRef.current = (): void => {
      void handlePublishTap();
    };
  }, [handlePublishTap]);

  const [chipInChoiceWorking, setChipInChoiceWorking] = useState(false);
  const [chipInChoiceError, setChipInChoiceError] = useState<string | null>(null);
  const chipInChoiceInFlightRef = useRef(false);
  const handleCloseChipInChoice = useCallback((): void => {
    if (chipInChoiceInFlightRef.current) return;
    setChipInChoiceVisible(false);
    setChipInChoiceError(null);
  }, []);

  // Primary — bank setup, which brings the host back to this step.
  const handleChipInChoiceConnectBank = useCallback((): void => {
    if (chipInChoiceInFlightRef.current) return;
    setChipInChoiceVisible(false);
    setChipInChoiceError(null);
    onOpenStripeOnboard?.(currentStep);
  }, [onOpenStripeOnboard, currentStep]);

  // Secondary — switch chip-ins off on the draft, WAIT for that to be stored,
  // then carry on into the normal publish (its confirmation and invite checks
  // included). Publish reads the stored draft, so it must never run ahead of
  // this save: the order, the failure path and the restore are owned by
  // switchChipInsOffThenProceed. The resume waits for this dialog to finish
  // dismissing: iOS drops a dialog raised while another is still leaving (#1360).
  const handleChipInChoicePublishWithout = useCallback(async (): Promise<void> => {
    if (chipInChoiceInFlightRef.current) return;
    chipInChoiceInFlightRef.current = true;
    try {
      await switchChipInsOffThenProceed<DraftEvent>({
        getLocalChipIns: () => latestDraftRef.current.rsvpContributionEnabled,
        setLocalChipIns: (enabled) => {
          handleUpdate({ rsvpContributionEnabled: enabled });
          return latestDraftRef.current;
        },
        cancelQueuedSave: () => {
          if (autosaveTimerRef.current !== null) {
            clearTimeout(autosaveTimerRef.current);
            autosaveTimerRef.current = null;
          }
        },
        saveNow: onSaveDraftNow,
        setWorking: setChipInChoiceWorking,
        setError: setChipInChoiceError,
        proceed: () => {
          setChipInChoiceVisible(false);
          setTimeout(() => resumePublishRef.current(), CHIP_IN_CHOICE_SETTLE_MS);
        },
      });
    } finally {
      chipInChoiceInFlightRef.current = false;
    }
  }, [handleUpdate, onSaveDraftNow]);

  const handleClosePublishDialog = useCallback((): void => {
    if (isPublishing) return;
    setPublishConfirmVisible(false);
    setPublishError(null);
  }, [isPublishing]);

  // issue #3047 [rsvp-publish-reachable] — HOW A FAILED PUBLISH SURFACES.
  //
  // What went wrong: `business_publish_rsvp_graph` is absent from production, so
  // every Publish tap got a definite `404 PGRST202` from the gateway — and the
  // organiser saw NOTHING. The dialog dismissed, no toast appeared, the row
  // stayed `status='draft'`. Two causes, both fixed here:
  //
  //  1. MODAL RACE. The old catch called setPublishConfirmVisible(false) and
  //     then handleShowToast(...) in the SAME commit. Toast is itself a native
  //     <Modal>; presenting it while the ConfirmDialog's <Modal> is dismissing
  //     makes the two contend for the screen-root VC and iOS New-Arch DROPS the
  //     second one. This is device-proven in this very file's neighbour — see
  //     the #1376 comments in RsvpGuestConsole ("which iOS drops while the sheet
  //     modal is up") and the #1360 close-then-defer helper. So the fix is NOT a
  //     better toast: it is to STOP CLOSING THE DIALOG. On failure the dialog
  //     stays open and renders the error in its own errorMessage slot — exactly
  //     what handleConfirmDiscard already does with discardError, and the
  //     Publish button underneath IS the retry, in context, already reachable.
  //
  //  2. UNREADABLE ERROR. `supabase.rpc()` rejects with a PostgREST PLAIN
  //     OBJECT, so `error instanceof Error ? error.message : String(error)`
  //     produced the literal "[object Object]" — no guard reason could match and
  //     the generic branch was the only one reachable. rsvpEvents now throws
  //     RsvpRpcError (a real Error carrying message + code) and this reader uses
  //     readRpcFailureMessage, which handles both shapes.
  //
  // A 404 is TERMINAL. rsvpRpcFailureCopy says so instead of inviting a retry
  // that can never succeed — the same defect issue #2333 shipped for two days
  // with `city_required`.
  const handleConfirmPublish = useCallback(async (): Promise<void> => {
    if (isPublishing) return;
    setIsPublishing(true);
    setPublishError(null);
    const draftName = liveDraft.name;
    // Simulated 1.2s submit per spec AC#28.
    await new Promise<void>((resolve) => setTimeout(resolve, 1200));
    if (onPublishDraft === undefined) {
      setIsPublishing(false);
      setPublishError("Could not publish this draft yet. Try again.");
      return;
    }
    const draftToPublish = latestDraftRef.current;
    try {
      if (autosaveTimerRef.current !== null) {
        clearTimeout(autosaveTimerRef.current);
        autosaveTimerRef.current = null;
      }
      const slug = await onPublishDraft(draftToPublish, {
        selectionRevision: invitePlan?.selectionRevision ?? null,
        confirmed: (invitePlan?.selectedCount ?? 0) > 0,
      });
      deleteDraft(draftToPublish.id);
      setIsPublishing(false);
      setPublishConfirmVisible(false);
      setPublishError(null);
      onExit("published", {
        name: draftName,
        slug,
      });
    } catch (error) {
      setIsPublishing(false);
      // ORCH-1075 + ORCH-1291 + issue #1014 — publish guards. The RSVP publish
      // RPC raises stripe_charges_disabled (chip-in ON, bank-less brand),
      // event_currency_required (chip-in ON, currency-less brand) and
      // offering_date_past (discoverable + past date) on error.message.
      // Money-setup reasons surface the locked copy AND route to the
      // provider-neutral payments onboarding (the pre-#1014 skip of
      // stripe_onboarding-action copies dead-toasted BOTH money reasons);
      // the date reason jumps to the When step (mirror Guard B).
      //
      // These three DO close the dialog, because each one navigates the user
      // somewhere else to fix the cause — there is nothing to retry in place,
      // and the destination screen is itself the affordance. Only the
      // fix-nothing-here failures keep the dialog open.
      const code = readRpcFailureMessage(error);
      // #3645 — the server says chip-ins are on and the brand cannot collect.
      // Same choice as the proactive check in handlePublishTap (this is the
      // path when readiness was still loading, or the client was wrong): never
      // a toast plus a surprise trip to bank setup. Raised once the publish
      // dialog has finished dismissing (#1360).
      //
      // The STORED draft is what the server judged, so the local flag is not
      // consulted: if the screen says chip-ins are off and the server still
      // refuses, the two disagree, and the choice (whose secondary saves "off"
      // and waits for it) is the way to make them agree — never bank setup.
      if (detectPaidPublishGuardReason(code) === "stripe_charges_disabled") {
        setPublishConfirmVisible(false);
        setTimeout(openChipInChoice, CHIP_IN_CHOICE_SETTLE_MS);
        return;
      }
      const guardCopy = resolvePaidPublishGuardCopy(code);
      if (guardCopy !== null && guardCopy.action === "stripe_onboarding") {
        setPublishConfirmVisible(false);
        handleShowToast(guardCopy.body);
        onOpenStripeOnboard?.();
        return;
      }
      if (guardCopy !== null) {
        setPublishConfirmVisible(false);
        handleShowToast(guardCopy.body);
        setShowStepErrors(true);
        setCurrentStep(1);
        return;
      }
      if (code.includes("offering_date_past")) {
        setPublishConfirmVisible(false);
        handleShowToast(
          "A discoverable RSVP needs a future date. Update the date to publish.",
        );
        setShowStepErrors(true);
        setCurrentStep(1);
        return;
      }
      // Everything else — including the terminal 404 this issue was opened on —
      // stays on the dialog with a visible, persistent reason. NEVER silence.
      setPublishError(rsvpRpcFailureCopy(error, "publish this RSVP"));
    }
  }, [
    liveDraft,
    isPublishing,
    onExit,
    onPublishDraft,
    deleteDraft,
    handleShowToast,
    onOpenStripeOnboard,
    openChipInChoice,
    invitePlan,
  ]);

  const handleFixJump = useCallback((step: number): void => {
    setErrorsSheetVisible(false);
    setShowStepErrors(true);
    setCurrentStep(Math.max(0, Math.min(TOTAL_STEPS - 1, step)));
  }, []);

  // RSVP publish is gated ONLY on a still-processing cover video (no Stripe gate).
  const publishDisabled = coverVideoProcessing || !invitePublishReady || checkingInvitePublish;

  // Single-date only (steering #4) → static modal copy.
  const publishModalTitle = "Publish RSVP?";

  // ---- Render step body ----

  const renderStepBody = (): React.ReactElement => {
    const baseProps = {
      draft: liveDraft,
      atVenue,
      updateDraft: handleUpdate,
      errors: stepErrors,
      showErrors: showStepErrors,
      onShowToast: handleShowToast,
      scrollToBottom,
      focusFirstErrorSignal,
      scrollToStepOffset,
      coverMediaEventId: liveDraft.id,
      onRequireServerDraft,
      brandDefaultCurrency: brand?.defaultCurrency ?? null,
      payoutCountryBrand: brand,
      // Issue #3291 — first source of the Where step's rank-only proximity.
      brandLocation: brand,
      coverMediaApplyMode: "draft_auto" as const,
      onCoverVideoProcessingChange: handleCoverProcessingChange,
      coverVideoProcessing,
      // ORCH-1335 — RsvpStep5Setup reads this to swap its chip-in bank callout.
      chipInPayoutReady,
    };
    switch (currentStep) {
      case 0:
        return <CreatorStep1Basics {...baseProps} />;
      case 1:
        // ORCH-1150 — lockSingleDate hides the recurring/multi_date tabs.
        return <CreatorStep2When {...baseProps} lockSingleDate />;
      case 2:
        return (
          <CreatorStep3Where
            {...baseProps}
            guestPackSlot={
              <React.Suspense fallback={null}>
                <GuestPackEditorLazy
                  eventId={guestPackEventIdForDraft(liveDraft.id)}
                  onShowToast={handleShowToast}
                />
              </React.Suspense>
            }
          />
        );
      case 3:
        return <CreatorStep4Cover {...baseProps} />;
      case 4:
        // #3645 — only this step gets the callout's "Connect bank" action;
        // it is kept out of baseProps so the other steps' props stay stable.
        return (
          <RsvpStep5SetupLazy
            {...baseProps}
            onConnectChipInBank={
              onOpenStripeOnboard !== undefined
                ? handleChipInChoiceConnectBank
                : undefined
            }
          />
        );
      case 5:
        return <InvitePeopleStep eventId={/^[0-9a-f-]{36}$/.test(liveDraft.id) ? liveDraft.id : null}
          brandId={liveDraft.brandId} eventType="rsvp"
          enabled={inviteEnabled}
          showHeader={false}
          onProtectedFlowExit={() => onExit("abandoned")}
          onReauthenticate={async () => {
            await signOut();
            router.replace("/auth");
          }}
          onPlanChange={handleInvitePlanChange} />;
      case 6:
        return (
          <><RsvpStep7Preview {...baseProps} brand={brand} onTapMiniCard={onOpenPreview} />
          <InvitePlanReviewSummary plan={invitePlan} quote={inviteQuote}
            estimateFailed={inviteEstimateFailed}
            listFailed={inviteListFailed}
            onRetry={() => void persistedInvite.refreshAuthoritative().then((latest) => { setInvitePlan(latest.plan); setInviteQuote(latest.quote); }).catch(() => undefined)} /></>
        );
      default:
        return <CreatorStep1Basics {...baseProps} />;
    }
  };

  const handleDesktopRailNavigate = useCallback(
    (href: string): void => {
      router.replace(href as never);
    },
    [router],
  );

  const renderDesktopAppRail = (): React.ReactElement => (
    <View style={styles.desktopAppRail}>
      <View style={styles.desktopRailBrandMark}>
        <Image
          source={MINGLA_BUSINESS_LOGO}
          style={styles.desktopRailLogo}
          resizeMode="contain"
          accessibilityIgnoresInvertColors
        />
      </View>
      {DESKTOP_WIZARD_NAV_ITEMS.map((item) => (
        <Pressable
          key={item.label}
          onPress={() => handleDesktopRailNavigate(item.href)}
          accessibilityRole="button"
          accessibilityLabel={`Go to ${item.label}`}
          style={[
            styles.desktopRailItem,
            item.active ? styles.desktopRailItemActive : null,
          ]}
        >
          <Icon
            name={item.icon}
            size={22}
            color={item.active ? color.accent : color.text3}
          />
          <Text
            style={[
              styles.desktopRailItemText,
              item.active ? styles.desktopRailItemTextActive : null,
            ]}
          >
            {item.label}
          </Text>
        </Pressable>
      ))}
    </View>
  );

  const renderDesktopStepRail = (): React.ReactElement => (
    <GlassCard
      variant="base"
      padding={space[4]}
      radius="lg"
      style={styles.desktopStepRail}
    >
      <View style={styles.desktopStepRailHeader}>
        <Text style={styles.desktopStepEyebrow}>Create RSVP</Text>
        <Text style={styles.desktopStepRailTitle} numberOfLines={2}>
          {liveDraft.name.trim().length > 0 ? liveDraft.name : "Untitled RSVP"}
        </Text>
        <Text style={styles.desktopStepRailSub} numberOfLines={1}>
          {brand?.displayName ?? "Brand"}
          {serverSaveState === undefined
            ? ""
            : serverSaveState.hasError
              ? " · Unsaved changes - retrying"
              : serverSaveState.isSaving
                ? " · Saving..."
                : serverSaveState.lastSavedAt !== null
                  ? " · Saved"
                  : " · Not saved yet"}
        </Text>
      </View>
      {/* #4420 B7 — the 280 clickable step list (done / current / error / todo). */}
      <Stepper
        layout="list"
        steps={visibleStepperSteps}
        currentIndex={currentOrdinal}
        furthestValidIndex={furthestValidOrdinal}
        onStepPress={handleStepPress}
        testID="rsvp-wizard-steps"
      />
    </GlassCard>
  );

  return (
    <LazyTurnoutIntelProvider
      source={turnoutSource}
      brandId={liveDraft.brandId}
      wizard="rsvp"
      surface={
        currentStep === 1
          ? "when"
          : currentStep === 2
            ? "where"
            : currentStep === 4
              ? "rsvp_setup"
              : "preview"
      }
      previewActive={currentStep === 6}
      keyboardVisible={keyboardVisible}
      navigateTo={(step, _focus) => {
        setCurrentStep(step);
        requestAnimationFrame(() =>
          scrollViewRef.current?.scrollTo({ y: 0, animated: true }),
        );
      }}
    >
    <View
      style={[
        styles.host,
        {
          paddingTop: isWideDesktop ? 0 : insets.top,
          backgroundColor: color.canvas,
        },
      ]}
    >
      {isWideDesktop ? renderDesktopAppRail() : null}
      {/* Chrome */}
      {isWideDesktop ? (
        <View style={styles.desktopTopBarWrap}>
          {/* orch-strict-grep-allow leftKind-brand-rightSlot — wizard chrome replaces (not composes with) the primary-tab [search,bell] cluster; default cluster is semantically wrong inside a modal creator. Per ORCH-0894 desktop layout polish. */}
          <TopBar
            leftKind="brand"
            rightSlot={
              <IconChrome
                icon="close"
                size={36}
                onPress={handleClose}
                accessibilityLabel="Close wizard"
              />
            }
          />
        </View>
      ) : (
        // #4420 — the phone wizard chrome matches the event wizard and the
        // mockup: close, the RSVP's name over "Brand · save state", then the
        // stepper's own progress, chips and n / N Steps button (the separate
        // "1/7" counter and the "Step 1 of 7" subtitle repeated it).
        <View style={styles.mobileChrome}>
          <View style={styles.chromeRow}>
            <IconChrome
              icon="close"
              size={44}
              onPress={handleClose}
              accessibilityLabel="Close wizard"
            />
            <View style={styles.chromeTitleCol}>
              <Text style={styles.chromeTitle} numberOfLines={1}>
                {liveDraft.name.trim().length > 0 ? liveDraft.name : "Untitled RSVP"}
              </Text>
              <Text
                style={[
                  styles.chromeSub,
                  serverSaveState?.hasError === true ? styles.saveStateError : null,
                ]}
                numberOfLines={1}
              >
                {brand?.displayName ?? "Brand"}
                {serverSaveState === undefined
                  ? ""
                  : ` · ${
                      serverSaveState.hasError
                        ? "Unsaved changes - retrying"
                        : serverSaveState.isSaving
                          ? "Saving..."
                          : serverSaveState.lastSavedAt !== null
                            ? "Saved"
                            // issue #3040 — this branch means NOTHING has been
                            // written to `events` yet, so it never says "Server draft".
                            : "Not saved yet"
                    }`}
              </Text>
            </View>
          </View>
          {/* #4420 B7 — progress segments, tappable step chips and the n / N Steps sheet. */}
          <Stepper
            layout="chips"
            steps={visibleStepperSteps}
            currentIndex={currentOrdinal}
            furthestValidIndex={furthestValidOrdinal}
            onStepPress={handleStepPress}
            sheetTitle="Steps"
            testID="rsvp-wizard-stepper"
          />
        </View>
      )}

      <View style={isWideDesktop ? styles.desktopShell : styles.mobileShell}>
        {isWideDesktop ? renderDesktopStepRail() : null}
          <View
            style={
              isWideDesktop ? styles.desktopFormPane : styles.mobileFormPane
            }
          >
      {/* ORCH-0892-B v2: SmartScrollView (KAS on native) computes precise
          overlap between focused TextInput bottom edge and keyboard top,
          and scrolls exactly that amount. Replaces the old
          automaticallyAdjustKeyboardInsets + paddingBottom-overshoot
          approach which was unreliable in nested layouts. Chrome (chromeRow
          + subtitleRow + dock) renders OUTSIDE this ScrollView so it stays
          stationary. Per SPEC §7.F. */}
      <ScrollView
        ref={scrollViewRef}
        style={styles.kbAvoid}
        contentContainerStyle={styles.body}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        showsVerticalScrollIndicator={false}
      >
        <Text style={styles.eyebrow}>
          Step {visibleStepNumber} of {visibleStepDefs.length}
        </Text>
              <Text
                accessibilityRole={currentStep === 5 ? "header" : undefined}
                style={[styles.stepTitle, stepSubtitle === undefined && styles.stepTitleAlone]}
              >
                {STEP_DEFS[currentStep].title}
              </Text>
              {stepSubtitle !== undefined ? (
                <Text style={styles.stepSub}>{stepSubtitle}</Text>
              ) : null}
        <View style={styles.stepBodyWrap} onLayout={handleStepBodyLayout}>
          {renderStepBody()}
        </View>
        {/* #5023 — When comes before Where, so a new draft first sees this on Where; When shows it
            too once the place is known. */}
        {(currentStep === 1 || currentStep === 2) && liveDraft.format !== "online" ? (
          <View style={styles.cityReport}>
            <React.Suspense fallback={null}>
              <LazyCityReportWizardCard
                brandId={liveDraft.brandId}
                place={{
                  city: liveDraft.city,
                  countryCode: null,
                  lat: liveDraft.locationGeo?.lat ?? null,
                  lng: liveDraft.locationGeo?.lng ?? null,
                  timezone: liveDraft.timezone,
                }}
                schedule={liveDraft}
                startTime={liveDraft.doorsOpen}
              />
            </React.Suspense>
          </View>
        ) : null}
      </ScrollView>

      {/* Dock — sleek + compact (rework v3). Tight vertical padding,
          radius xxl for the rounded float, button size md (44 — the
          minimum touch target).
          Hidden when the keyboard is open so the focused input sits
          immediately above the keyboard with no dock occupying space
          between them. Reappears the instant the keyboard dismisses. */}
      {keyboardVisible ? null : (
      <GlassCard
        variant="elevated"
        padding={0}
        radius="xxl"
                style={[
                  styles.dock,
                  { marginBottom: insets.bottom + space[6] },
                ]}
      >
        {isLastStep ? (
          // Step 7 — uniform Back + Publish dock. The Stripe-blocked
          // banner was removed from the dock in Cycle 5; the Connect
          // Stripe CTA now lives inside the body's StripeBlockedCard.
          // Publish button is disabled when blocked-stripe so the user
          // is forced to use the body-side CTA before publishing.
          <View style={styles.dockButtonRow}>
            <View style={styles.dockBackCell}>
              <Button
                label="Back"
                variant="ghost"
                size="md"
                leadingIcon="chevL"
                onPress={handleStepBack}
                // #1780 — no stepping back to Invite while Publish re-reads the plan.
                disabled={checkingInvitePublish}
                fullWidth
              />
            </View>
            <View style={styles.dockPublishCell}>
              <Button
                label="Publish RSVP"
                variant="primary"
                size="md"
                onPress={() => void handlePublishTap()}
                loading={isPublishing || checkingInvitePublish}
                disabled={publishDisabled || isPublishing}
                fullWidth
              />
            </View>
          </View>
        ) : isFirstStep ? (
          // Step 1 has no in-wizard back — chrome close X handles exit.
          <Button
            label="Continue"
            variant="primary"
            size="md"
            onPress={handleContinue}
            fullWidth
          />
        ) : (
          // Step 2-6 — Back + Continue side by side.
          <View style={styles.dockButtonRow}>
            <View style={styles.dockBackCell}>
              <Button
                label="Back"
                variant="ghost"
                size="md"
                onPress={handleStepBack}
                disabled={currentStep === 5 && inviteNavigation?.phase === "saving"}
                fullWidth
              />
            </View>
            <View style={styles.dockPrimaryCell}>
              <Button
                label={currentStep === 5 ? inviteNavigation?.primaryLabel ?? "Checking…" : "Continue"}
                variant="primary"
                size="md"
                onPress={handleContinue}
                loading={currentStep === 5 && inviteNavigation?.phase === "saving"}
                disabled={currentStep === 5 && inviteNavigation?.blocked === true}
                fullWidth
              />
            </View>
          </View>
        )}
      </GlassCard>
      )}
        </View>
      </View>

      {/* Overlays — at root for I-13 portal contract */}
      <ConfirmDialog
        visible={autosaveLeaveVisible}
        onClose={() => setAutosaveLeaveVisible(false)}
        onConfirm={() => {
          setAutosaveLeaveVisible(false);
          onExit("abandoned");
        }}
        title={UNSAVED_AUTOSAVE_FAILED_DIALOG.title}
        description={UNSAVED_AUTOSAVE_FAILED_DIALOG.description}
        confirmLabel={UNSAVED_AUTOSAVE_FAILED_DIALOG.confirmLabel}
        cancelLabel={UNSAVED_AUTOSAVE_FAILED_DIALOG.cancelLabel}
        destructive
        testID="wizard-autosave-failed-leave-dialog"
      />
      <ConfirmDialog
        visible={discardDialogVisible}
        onClose={handleCloseDiscardDialog}
        onConfirm={handleConfirmDiscard}
        title="Discard this RSVP?"
        description="You'll lose your changes."
        confirmLabel="Discard"
        cancelLabel="Keep editing"
        confirmLoading={isDiscarding}
        confirmDisabled={isDiscarding}
        closeDisabled={isDiscarding}
        errorMessage={discardError}
        destructive
      />

      <InvitePlanSummaryBridge
        eventId={/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(liveDraft.id) ? liveDraft.id : null}
        enabled={true}
        quoteWhenEmpty={false}
        onChange={setPersistedInvite}
      />

      {(invitePlan?.selectedCount ?? 0) > 0 ? (
        <InvitePeoplePublishConfirmation visible={publishConfirmVisible} eventType="rsvp"
          plan={invitePlan} quote={inviteQuote} publishing={isPublishing} errorMessage={publishError}
          onClose={handleClosePublishDialog} onConfirm={handleConfirmPublish} />
      ) : (
        <ConfirmDialog visible={publishConfirmVisible} onClose={handleClosePublishDialog}
          onConfirm={handleConfirmPublish} title={publishModalTitle}
          description="Your invite link goes live immediately. Guests can RSVP right away. You can edit details after publishing."
          confirmLabel="Publish" confirmLoading={isPublishing} confirmDisabled={isPublishing}
          closeDisabled={isPublishing} errorMessage={publishError} />
      )}

      <PublishErrorsSheet
        visible={errorsSheetVisible}
        errors={pendingErrors}
        onClose={() => setErrorsSheetVisible(false)}
        onFix={handleFixJump}
      />

      {chipInChoiceLoaded ? (
        <React.Suspense fallback={null}>
          <LazyRsvpChipInBankChoiceDialog
            visible={chipInChoiceVisible}
            onClose={handleCloseChipInChoice}
            onConnectBank={handleChipInChoiceConnectBank}
            onPublishWithoutChipIns={() => {
              void handleChipInChoicePublishWithout();
            }}
            working={chipInChoiceWorking}
            errorMessage={chipInChoiceError}
          />
        </React.Suspense>
      ) : null}

      <View style={styles.toastWrap} pointerEvents="box-none">
        <Toast
          visible={toast.visible}
          kind="info"
          message={toast.message}
          onDismiss={handleDismissToast}
        />
      </View>
    </View>
    </LazyTurnoutIntelProvider>
  );
};

const styles = StyleSheet.create({
  host: {
    flex: 1,
  },
  kbAvoid: {
    flex: 1,
  },
  mobileShell: {
    flex: 1,
  },
  mobileFormPane: {
    flex: 1,
  },
  desktopAppRail: {
    position: "absolute",
    zIndex: 20,
    elevation: 20,
    top: 0,
    left: 0,
    bottom: 0,
    width: DESKTOP_RAIL_WIDTH,
    alignItems: "center",
    paddingTop: space[7],
    gap: space[2],
    borderRightWidth: StyleSheet.hairlineWidth,
    borderRightColor: color.line,
  },
  desktopRailBrandMark: {
    width: 42,
    height: 42,
    marginBottom: space[4],
    alignItems: "center",
    justifyContent: "center",
  },
  desktopRailLogo: {
    width: 42,
    height: 42,
  },
  desktopRailItem: {
    width: 56,
    height: 56,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
    gap: 2,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "transparent",
  },
  desktopRailItemActive: {
    backgroundColor: color.fill.tile,
    borderColor: color.accentLine,
  },
  desktopRailItemText: {
    fontSize: 9,
    lineHeight: 11,
    fontWeight: "700",
    color: color.text3,
  },
  desktopRailItemTextActive: {
    color: color.accent,
  },
  desktopTopBarWrap: {
    paddingTop: DESKTOP_TOP_INSET,
    paddingLeft: DESKTOP_RAIL_WIDTH + DESKTOP_BEZEL_MARGIN,
    paddingRight: DESKTOP_BEZEL_MARGIN,
    paddingBottom: space[2],
  },
  desktopShell: {
    flex: 1,
    flexDirection: "row",
    gap: space[4],
    paddingLeft: DESKTOP_RAIL_WIDTH + DESKTOP_BEZEL_MARGIN,
    paddingRight: DESKTOP_BEZEL_MARGIN,
    paddingBottom: DESKTOP_BEZEL_MARGIN,
  },
  desktopStepRail: {
    width: DESKTOP_WIZARD_RAIL_WIDTH,
    flexShrink: 0,
  },
  desktopStepRailHeader: {
    marginBottom: space[6],
  },
  desktopStepEyebrow: {
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 1.4,
    textTransform: "uppercase",
    color: color.accent,
    marginBottom: space[2],
  },
  desktopStepRailTitle: {
    fontSize: type.h1.fontSize,
    lineHeight: type.h1.lineHeight,
    fontWeight: type.h1.fontWeight,
    color: color.text1,
  },
  desktopStepRailSub: {
    marginTop: space[1],
    fontSize: type.caption.fontSize,
    color: color.text3,
  },
  desktopFormPane: {
    flex: 1,
    maxWidth: DESKTOP_WIZARD_FORM_MAX_WIDTH,
    minWidth: 0,
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
    backgroundColor: color.fill.tableHead,
    overflow: "hidden",
  },
  mobileChrome: {
    paddingHorizontal: space[4],
    paddingTop: space[2],
    paddingBottom: space[3],
    gap: space[3],
  },
  chromeRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[3],
  },
  chromeTitleCol: {
    flex: 1,
    minWidth: 0,
  },
  chromeTitle: {
    ...type.h2,
    color: color.text1,
  },
  chromeSub: {
    ...type.caption,
    color: color.text3,
  },
  saveStateError: {
    color: color.danger,
  },
  body: {
    paddingHorizontal: space[4] + 8,
    paddingTop: space[4],
    paddingBottom: space[7],
  },
  eyebrow: {
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 1.4,
    textTransform: "uppercase",
    color: color.accent,
    marginBottom: 6,
  },
  stepTitle: {
    fontSize: 26,
    fontWeight: "700",
    letterSpacing: -0.2,
    color: color.text1,
    marginBottom: 6,
  },
  // #4420 — a title with no subheading keeps the same gap to the step body.
  stepTitleAlone: {
    marginBottom: space[6],
  },
  stepSub: {
    fontSize: 14,
    color: color.text2,
    marginBottom: space[6],
  },
  cityReport: { marginTop: space[4] },
  stepBodyWrap: {
    // step body content
  },
  dock: {
    marginHorizontal: space[4],
    // marginBottom is applied inline as insets.bottom + space[6] so the
    // floating dock clears the phone's bottom nav / home-indicator on both
    // Android gesture-nav and iOS (META-ORCH-1059 Sub-A footer-bleed fix).
    // Sleek + compact: tight vertical padding, generous horizontal.
    paddingVertical: 6,
    paddingHorizontal: 8,
  },
  dockButtonRow: {
    flexDirection: "row",
    gap: 6,
    alignItems: "center",
  },
  dockBackCell: {
    flex: 1,
  },
  dockPrimaryCell: {
    flex: 1,
  },
  dockPublishCell: {
    flex: 2,
  },
  toastWrap: {
    position: "absolute",
    left: 0,
    right: 0,
    top: 0,
    paddingTop: space[6],
    paddingHorizontal: space[4],
  },
  // suppress unused
  _unused: {
    color: color.fill.inset,
  },
});
