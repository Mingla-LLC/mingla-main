/**
 * EventCreatorWizard — root component for the 7-step event creator.
 *
 * Composes:
 *   - Custom chrome (back/close + Stepper progress + step counter) per
 *     designer screens-creator.jsx:21-72. Wizard does NOT use TopBar
 *     primitive — designer chrome contract (H-CYCLE3-3 documented in
 *     investigation report). Brand context shown as subtitle below
 *     chrome.
 *   - 7 step body components (CreatorStep1Basics .. CreatorStep7Preview)
 *   - Sticky bottom dock with Continue (Steps 1-6) or
 *     Publish event + Preview public page (Step 7)
 *   - Discard ConfirmDialog (create mode only — edit mode auto-saves)
 *   - Publish ConfirmDialog
 *   - PublishErrorsSheet (J-E12)
 *   - In-page Stripe-missing banner (J-E3)
 *
 * State machine per spec §3.4. Edit-mode-discard lock per dispatch:
 * DISCARD_CONFIRMING is reachable ONLY in create mode; edit-mode close
 * is simple back-nav (auto-save semantics).
 *
 * Overlays mount at wizard root JSX (NOT inside step body ScrollView)
 * to honour I-13 overlay-portal contract.
 *
 * Per Cycle 3 spec §3.4 + dispatch internal-inconsistency lock.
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
  edge,
  radius,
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
import {
  type Brand,
  type BrandStripeStatus,
} from "../../store/currentBrandStore";
import {
  useDraftEventStore,
  type DraftEvent,
} from "../../store/draftEventStore";
import {
  computePublishability,
  validatePublish,
  validateStep,
  type ValidationError,
} from "../../utils/draftEventValidation";
import { isDraftEventPristine } from "../../utils/draftEventPristine";
import type { TurnoutInputSource } from "../../utils/turnoutInput";
import { payoutGateStatus } from "../../utils/brandPayout";
import { brandZoneForNewDraft } from "../../utils/timezones";
import {
  describeUnmappedPublishGuard,
  EVENT_SPACE_TAKEN_COPY,
  isEventSpaceTakenRefusal,
  eventPublishCarriesMoney,
  isOrganiserTermsRefusalMessage,
  organiserTermsUnresolvedCopy,
  resolveProviderNeutralPaidPublishGuardCopy,
} from "../../utils/paidPublishGuards";
import { useOrganiserTermsPublishGate } from "../../hooks/useOrganiserTermsPublishGate";
// issue #3284 — publish writes the refund terms first and throws this if they
// did not land; its message is organiser copy.
import { OfferingRefundTermsError } from "../../utils/refundPolicyTerms";
import { expandRecurrenceToDates } from "../../utils/recurrenceRule";

import { CONFIRM_DIALOG_EXIT_SETTLE_MS, ConfirmDialog } from "../ui/ConfirmDialog";
import { UNSAVED_AUTOSAVE_FAILED_DIALOG } from "../../utils/unsavedChangesGuard";
import { GlassCard } from "../ui/GlassCard";
import { Icon } from "../ui/Icon";
import { IconChrome } from "../ui/IconChrome";
import { Stepper, StepperFooter } from "../ui/Stepper";
import type { StepperStep } from "../ui/Stepper";
import { TopBar } from "../ui/TopBar";
import { Toast } from "../ui/Toast";
import { createDeferredTurnoutIntelProvider } from "../intel/createDeferredTurnoutIntelProvider";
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
import type {
  WizardInvitePlan,
  WizardInviteQuote,
} from "../../services/offeringInvitePlanService";
import { readRpcFailureMessage } from "../../services/rsvpRpcFailure";
import { useFeatureFlag } from "../../hooks/useFeatureFlag";
import { useWizardHardwareBack } from "../../hooks/useWizardHardwareBack";
import { useUnsavedChangesGuard } from "../../hooks/useUnsavedChangesGuard";

/*
 * Desktop web wizard contract restored after regression:
 * useResponsiveLayout / isWideDesktop gate must protect the desktop-only
 * shell, renderDesktopAppRail, renderDesktopStepRail, desktopShell,
 * desktopTopBarWrap, desktopStepRail, desktopFormPane,
 * DESKTOP_RAIL_WIDTH, DESKTOP_TOP_INSET, DESKTOP_WIZARD_RAIL_WIDTH,
 * DESKTOP_WIZARD_FORM_MAX_WIDTH, and <TopBar leftKind="brand" />.
 * The mobile Stepper/chromeRow path must remain mobile/narrow-web only.
 */

import { CreatorStep1Basics } from "./LazyCreatorStep1Basics";
import { CreatorStep2When } from "./LazyCreatorStep2When";
import { CreatorStep3Where } from "./LazyCreatorStep3Where";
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
  default: (await import("./GuestPackEditor")).GuestPackEditor,
}));

import { CreatorStep4Cover } from "./CreatorStep4Cover";
import { CreatorStep5Tickets } from "./LazyCreatorStep5Tickets";
// issue #3827 — Step 6 loads lazily (see lazySettingsSteps.tsx).
import { CreatorStep6SettingsLazy } from "./lazySettingsSteps";
import { CreatorStep7Preview } from "./CreatorStep7Preview";

import { PublishErrorsSheet } from "./PublishErrorsSheet";
// ISSUE-1001 — the official business lockup now imports from the canonical
// master @mingla/brand-assets (packages/brand-assets/mingla-business-logo.png);
// the app-local copy is deleted.
import { MINGLA_BUSINESS_LOGO } from "@mingla/brand-assets";

// #5023 — City report while the date is being chosen; loads with the step that shows it.
const LazyCityReportWizardCard = React.lazy(async () => ({
  default: (await import("../cityReport/CityReportWizardCard")).CityReportWizardCard,
}));

// #1742 / ORCH-1083 — creator intelligence is not app-startup UI.
const LazyTurnoutIntelProvider = createDeferredTurnoutIntelProvider(
  async () => {
    const module = await import("../intel/TurnoutIntelProvider");
    return { default: module.TurnoutIntelRuntime };
  },
);

// #4420: a step keeps a subheading only when it adds something the title
// doesn't already say (Seth, 2026-11-16). Steps without one show no line.
// "Venue or online link" stays: it tells the host online is an option, and
// the Host help guide names the step by it.
const STEP_DEFS: readonly { title: string; subtitle?: string }[] = [
  { title: "Basics" },
  { title: "When" },
  { title: "Where", subtitle: "Venue or online link" },
  { title: "Cover" },
  { title: "Tickets" },
  // issue #3284 — the refund policy is now the first Settings block.
  { title: "Settings", subtitle: "Refunds, visibility, approvals" },
  { title: "Invite people", subtitle: "Your Book, followers and groups" },
  { title: "Preview" },
];

const TOTAL_STEPS = STEP_DEFS.length;

// #4420 — the collapsed sidebar as an icon rail: the same grouped IA as the
// desktop sidebar (Home, Hub, Ari · Promote · Audience), and no Blast item.
const DESKTOP_WIZARD_NAV_ITEMS = [
  { label: "Home", icon: "home", href: "/(tabs)/home", active: false },
  { label: "Hub", icon: "calendar", href: "/(tabs)/hub/events", active: true },
  { label: "Ari", icon: "ari", href: "/(tabs)/ari", active: false },
  { label: "Promote", icon: "trending", href: "/(tabs)/marketing", active: false },
  { label: "Audience", icon: "users", href: "/(tabs)/marketing/people", active: false },
] as const;

/** #4420 — the save line under the wizard title. `null` = no server save state. */
const saveStateLabel = (
  state: EventCreatorWizardProps["serverSaveState"],
): string | null => {
  if (state === undefined) return null;
  if (state.hasError) return "Unsaved changes - retrying";
  if (state.isSaving) return "Saving...";
  // issue #3040 — `lastSavedAt === null` means NOTHING has been written to
  // `events` yet. It once read "Server draft", which stated the opposite of the
  // truth and sent two investigations down the wrong path.
  return state.lastSavedAt !== null ? "Saved" : "Not saved yet";
};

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
  /** issue #3313 — dates the server created (the publish response's count). */
  occurrenceCount?: number;
}

export interface WizardInvitePublishReceipt {
  selectionRevision: number | null;
  confirmed: boolean;
}

export interface EventCreatorWizardProps {
  /** Resolved draft from useDraftById in the route handler. */
  draft: DraftEvent;
  brand: Brand | null;
  /** When 0..6 is provided, wizard opens at that step. Defaults to draft.lastStepReached. */
  initialStep?: number;
  /** True for /event/create flow; false for /event/[id]/edit (resume). Drives chrome icon + discard semantics. */
  isCreateMode: boolean;
  /** Called when wizard exits — caller routes appropriately + shows Toast. */
  onExit: (
    mode: WizardExitMode,
    ctx?: { name?: string; slug?: PublishedEventSlug },
  ) => void;
  /** Push to /event/[id]/preview when user taps mini-card or Preview button. */
  onOpenPreview: () => void;
  /** Push to /brand/[brandId]/payments/onboard when J-E3 path hit. */
  onOpenPaymentOnboarding: () => void;
  onAutosaveDraft?: (draft: DraftEvent) => void;
  /**
   * Reads the server draft's cover, so a cover video that finishes after its
   * Cover sheet closed lands on the draft (see useServerCoverAdoption). The
   * route passes `fetchServerDraftCover`; absent = adoption is off.
   */
  fetchServerCover?: FetchServerCover;
  /**
   * issue #3040 — resolve (creating if necessary) the SERVER `events` row this
   * draft maps to, and reconcile the route onto it. Owned by the route because
   * the route owns route state and the URL. Resolves with the server uuid;
   * REJECTS with a real error the Cover step renders. Never resolves `d_*`.
   */
  onRequireServerDraft?: () => Promise<string>;
  onDiscardServerDraft?: (draft: DraftEvent) => Promise<void>;
  onPublishDraft?: (
    draft: DraftEvent,
    invites: WizardInvitePublishReceipt,
  ) => Promise<PublishedEventSlug>;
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
 * issue #3645 — what the publish confirmation says, by visibility.
 *
 * It used to say "Public sale starts immediately" for every event, including an
 * Unlisted one, which is not on public sale at all. Private makes no claim
 * about who can buy: Private ticket sales are not open in this release
 * (`privatePublishBlockReason` stops the publish before this dialog), so the
 * only sentence that is certainly true for it is the one about editing.
 */
export const eventPublishConfirmDescription = (
  visibility: string | null | undefined,
): string => {
  if (visibility === "unlisted") {
    return "Anyone with the link can buy straight away. You can edit details after publishing.";
  }
  if (visibility === "private") {
    return "You can edit details after publishing.";
  }
  return "Anyone can find it and buy straight away. You can edit details after publishing.";
};

export const EventCreatorWizard: React.FC<EventCreatorWizardProps> = ({
  draft: initialDraft,
  brand,
  initialStep,
  isCreateMode,
  onExit,
  onOpenPreview,
  onOpenPaymentOnboarding,
  onAutosaveDraft,
  fetchServerCover,
  onRequireServerDraft,
  onDiscardServerDraft,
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
  // #3645 PR11c — Organiser Terms before first paid listing publish.
  const {
    blockPaidPublishUntilAccepted,
    acceptTermsAfterServerRefusal,
    gateElement: organiserTermsGateElement,
  } = useOrganiserTermsPublishGate(liveDraft.brandId);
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
  const [invitePlan, setInvitePlan] = useState<WizardInvitePlan | null>(null);
  const [inviteQuote, setInviteQuote] = useState<WizardInviteQuote | null>(null);
  const [inviteNavigation, setInviteNavigation] = useState<InviteNavigationState | null>(null);
  const [checkingInvitePublish, setCheckingInvitePublish] = useState(false);
  // #3446 — the wizard's autosave signal, for the hardware-back `busy` term
  // below. The route gives this wizard one save flag (`autosave.isSaving ||
  // discardServerDraft.isPending || publishServerDraft.isPending` in
  // app/event/[id]/edit.tsx); `=== true` keeps it a boolean when the prop is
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
      setCurrentStep((value) => value === 6 ? 7 : value);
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
      .filter(({ index }) => inviteEnabled || index !== 6),
    [inviteEnabled],
  );
  const visibleStepNumber = !inviteEnabled && currentStep === 7 ? 7 : currentStep + 1;
  const stepSubtitle: string | undefined = currentStep === 6
    ? "Choose who to invite. Nothing sends until this event is published."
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
      kind: "event",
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
  // Set by step bodies on input focus (Step 1 Description, Step 3 online-URL),
  // consumed when the keyboard finishes rising. WHY the defer is load-bearing on
  // native: SmartScrollView is a KeyboardAwareScrollView that, on keyboard show,
  // appends a `paddingBottom: keyboardHeight + 1` spacer to its content (KAS
  // source index.tsx:405-430). `scrollToEnd` only lands the focused field ABOVE
  // the keyboard once that spacer exists. The previous fix fired `scrollToEnd` in
  // a bare requestAnimationFrame (~16ms after focus) BEFORE the keyboard rose and
  // BEFORE the spacer was applied, so it scrolled against the pre-keyboard content
  // height and then FOUGHT KAS's own caret-scroll — a nondeterministic race that
  // over-scrolled the tall multiline ABOVE the viewport on iOS (Seth's physical
  // iPhone: description not visible at all) while Android's soft-input handling
  // absorbed it. We defer the reveal to the moment the keyboard is fully shown so
  // `scrollToEnd` runs against the PADDED content height — the whole description
  // box lands just above the keyboard on both platforms, no race, no over-scroll.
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
    // Web has no soft keyboard and SmartScrollView is a plain ScrollView there
    // (no KAS spacer) — scroll immediately, preserving the prior web behavior.
    // On native, if the keyboard is ALREADY up the spacer padding is already
    // applied, so scroll now; otherwise ARM the pending flag and let the
    // keyboard-visible effect below fire scrollToEnd once the keyboard has
    // finished rising (padded content height).
    if (Platform.OS === "web" || keyboardVisibleRef.current) {
      performScrollToEnd();
      return;
    }
    revealOwnerRef.current = focusedTextInput();
    pendingScrollToBottomRef.current = true;
  }, [performScrollToEnd]);

  // Consume the pending reveal when `useKeyboardIsVisible()` flips true — the
  // library's keyboardDidShow-backed signal, delivered AFTER the KAS
  // paddingBottom spacer is applied (the correct moment for scrollToEnd). On web
  // the hook is a constant false (library-free wrapper), so this effect is inert
  // there and the immediate web branch in scrollToBottom handles the scroll.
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

  // META-ORCH-1076 — provider-neutral payout readiness drives the paid-publish
  // gate, so a connected Paystack brand publishes like a Stripe-active one.
  const stripeStatus: BrandStripeStatus = payoutGateStatus(brand);

  const stepErrors: ValidationError[] = useMemo(
    () => validateStep(currentStep, liveDraft, venueOpts),
    [currentStep, liveDraft, venueOpts],
  );

  // #4420 B7 — the clickable stepper. Stepper indices are ordinals among the
  // VISIBLE steps (Invite people hides when the invite flag is off). A step is
  // reachable up to the first step the EXISTING validator rejects; no new rule.
  const currentOrdinal = Math.max(
    0,
    visibleStepDefs.findIndex(({ index }) => index === currentStep),
  );
  const furthestValidOrdinal = useMemo((): number => {
    const firstInvalid = visibleStepDefs.findIndex(
      ({ index }) => validateStep(index, liveDraft, venueOpts).length > 0,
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
  const previousStepLabel =
    currentOrdinal > 0 ? visibleStepDefs[currentOrdinal - 1].definition.title : undefined;
  const saveLabel = saveStateLabel(serverSaveState);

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
  //
  // #1022 A/F-2 — ported verbatim from RsvpCreatorWizard, which received this
  // fix in ORCH-1355 while the Event wizard was left behind. The Theme control
  // commits two axes in one tick (Nudge-to-AA then a font tap), which is
  // exactly the sequential-write shape that dropped the first value here.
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
  const coverAuthority = useServerCoverAdoption({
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
    if (currentStep === 6 && inviteNavigation?.phase === "saving") return;
    setShowStepErrors(false);
    setCurrentStep((prev) => prev === 7 && !inviteEnabled ? 5 : Math.max(0, prev - 1));
  }, [currentStep, inviteEnabled, inviteNavigation?.phase]);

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
    if (currentStep === 6) {
      if (inviteNavigation?.phase === "error") inviteNavigation.retry();
      if (inviteNavigation?.phase !== "ready") return;
    }
    const errs = validateStep(currentStep, liveDraft, venueOpts);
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
      setCurrentStep((prev) => prev === 5 && !inviteEnabled
        ? 7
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

  // #4420 B7 — jump to a reachable step from the stepper. Same guards as the
  // dock Back: never while Invite people is still saving its selection, and
  // never while Publish is re-reading the invite plan (#1780).
  const handleStepPress = useCallback((ordinal: number): void => {
    const target = visibleStepDefs[ordinal]?.index;
    if (target === undefined || target === currentStep) return;
    if (currentStep === 6 && inviteNavigation?.phase === "saving") return;
    if (checkingInvitePublish || isPublishing) return;
    setShowStepErrors(false);
    setCurrentStep(target);
  }, [visibleStepDefs, currentStep, inviteNavigation?.phase, checkingInvitePublish, isPublishing]);

  // ---- Publish gate ----

  // #3645 — the Organiser Terms sheet resumes the publish it interrupted. The
  // ref always holds the LATEST handlePublishTap, so the resumed run reads the
  // current draft, not the one captured when the sheet opened.
  const resumePublishRef = useRef<() => void>(() => undefined);

  const handlePublishTap = useCallback(async (): Promise<void> => {
    if (!coverAuthority.isReady) return;
    // #4548 — publish saves a changed guest pack first; a failed save keeps the host here.
    const packResult = await flushGuestPack(
      guestPackEventIdForDraft(liveDraft.id),
    );
    if (!packResult.ok) {
      handleShowToast(packResult.message);
      return;
    }
    const errs = validatePublish(liveDraft, stripeStatus, undefined, venueOpts);
    const stripeBlocking = errs.find(
      (e) => e.fieldKey === "stripeNotConnected",
    );
    const otherErrs = errs.filter((e) => e.fieldKey !== "stripeNotConnected");

    if (otherErrs.length > 0) {
      // J-E12: validation errors path. Sheet opens with full list (Stripe
      // included if also missing — surfaces the full picture, but Fix-jump
      // for stripe routes to step 4 + tickets).
      setPendingErrors(errs);
      setErrorsSheetVisible(true);
      return;
    }
    if (stripeBlocking !== undefined) {
      // J-E3: Stripe-missing path with no other errors. The Step 7 status
      // card already shows the StripeBlockedCard variant; tapping Publish
      // here surfaces the same block as a Toast + leaves the user on Step
      // 7 to tap Connect Stripe via the in-page Step 7 card. We DON'T
      // open the errors sheet for Stripe-only blocking.
      handleShowToast("Connect a bank to publish paid tickets.");
      return;
    }
    // #3645 PR11c — paid listings require current Organiser Terms acceptance.
    // Free-only publishes skip. Accepting continues this publish (#3645).
    // #3645 — the SERVER's test, mirrored: any ticket priced above zero, online
    // or door, whatever its free flag says. The older mirror skipped a ticket
    // flagged free that still carried a price, which the server counts as
    // money, so the app let that publish through to a refusal.
    const isPaidListing = eventPublishCarriesMoney(liveDraft.tickets);
    if (
      blockPaidPublishUntilAccepted(isPaidListing, () =>
        resumePublishRef.current(),
      )
    ) {
      return;
    }
    if (!inviteEnabled) {
      if (!inviteRollbackReady) {
        handleShowToast("Checking saved invite plans before publishing.");
        return;
      }
      setInvitePlan(persistedInvite.plan.data ?? null);
      setInviteQuote(null);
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
      setPublishConfirmVisible(true);
    } catch {
      handleShowToast("Refresh the invite estimate before publishing.");
    } finally {
      setCheckingInvitePublish(false);
    }
  }, [liveDraft, venueOpts, stripeStatus, handleShowToast, persistedInvite, inviteEnabled,
    inviteRollbackReady, inviteFlag.data, coverAuthority.isReady,
    blockPaidPublishUntilAccepted]);

  useEffect(() => {
    resumePublishRef.current = (): void => {
      void handlePublishTap();
    };
  }, [handlePublishTap]);

  const handleConfirmPublish = useCallback(async (): Promise<void> => {
    if (isPublishing) return;
    if (!coverAuthority.isReady) return;
    setIsPublishing(true);
    const draftName = liveDraft.name;
    // Simulated 1.2s submit per spec AC#28.
    await new Promise<void>((resolve) => setTimeout(resolve, 1200));
    if (onPublishDraft === undefined) {
      setIsPublishing(false);
      setPublishConfirmVisible(false);
      handleShowToast("Could not publish this draft yet. Try again.");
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
      onExit("published", {
        name: draftName,
        slug,
      });
    } catch (error) {
      setIsPublishing(false);
      setPublishConfirmVisible(false);
      // ORCH-1075 + issue #1014 — publish guards. The publish RPC raises
      // stripe_charges_disabled / offering_date_past / event_currency_required
      // on error.message; surface the locked copy + route (payments onboarding
      // for the two money-setup reasons, When step for the date) instead of a
      // generic failure.
      // issue #3284 — the refund terms did not save, so nothing was published.
      // Say why; invalid terms jump back to Settings (index 5), where they live.
      if (error instanceof OfferingRefundTermsError) {
        handleShowToast(error.message);
        if (error.reason === "policy_invalid") {
          setShowStepErrors(true);
          setCurrentStep(5);
        }
        return;
      }
      // #3645 — reads the message off an Error AND a bare PostgREST object;
      // `String(object)` used to yield "[object Object]" and match no guard.
      const code = readRpcFailureMessage(error);
      // #3645 — the server asks for the Organiser Terms. Offer the acceptance
      // sheet and resume this publish once accepted; never the raw code and
      // never a generic failure. Checked before every other mapping.
      if (isOrganiserTermsRefusalMessage(code)) {
        acceptTermsAfterServerRefusal(
          () => resumePublishRef.current(),
          (reason) => handleShowToast(organiserTermsUnresolvedCopy(reason)),
        );
        return;
      }
      // #4490 fix 3 (N101) — the event takes a venue space that is already
      // hired or blocked then: say so and open the Where step (index 2).
      if (isEventSpaceTakenRefusal(code)) {
        handleShowToast(EVENT_SPACE_TAKEN_COPY);
        setCurrentStep(2);
        return;
      }
      const guardCopy = resolveProviderNeutralPaidPublishGuardCopy(code);
      if (guardCopy !== null) {
        handleShowToast(guardCopy.body);
        // issue #2333 — an EXHAUSTIVE switch with a `never` default. The previous
        // if/else sent every non-payment action to the When step, so adding
        // `edit_where` to the union would have silently landed a location problem on
        // the date field with no compiler complaint. Now a new action fails the build
        // here until it is routed deliberately.
        switch (guardCopy.action) {
          case "payment_onboarding":
            onOpenPaymentOnboarding();
            break;
          case "edit_date":
            // Guard B — jump to the When step (index 1) and reveal step errors.
            setShowStepErrors(true);
            setCurrentStep(1);
            break;
          case "edit_where":
            // issue #2333 — jump to the Where step (index 2; STEP_DEFS[2] "Where").
            setShowStepErrors(true);
            setCurrentStep(2);
            break;
          default: {
            const exhaustive: never = guardCopy.action;
            throw new Error(`Unhandled publish guard action: ${String(exhaustive)}`);
          }
        }
        return;
      }
      // issue #2333 — this branch used to say "Could not save this publish. Try
      // again.", which is FALSE whenever retrying cannot succeed — which is exactly
      // what an unrecognised typed server guard means. `city_required` sat here for
      // two days telling a paying customer to retry an impossible publish. The shared
      // helper names a recognisable guard token, degrades honestly for anything else,
      // never echoes a hostile server string verbatim, and always logs.
      // Pinned by DRAFT invariant I-2333-UNMAPPED-SERVER-GUARD-NEVER-INVITES-RETRY.
      handleShowToast(describeUnmappedPublishGuard(code));
    }
  }, [
    liveDraft,
    isPublishing,
    onExit,
    onPublishDraft,
    deleteDraft,
    handleShowToast,
    onOpenPaymentOnboarding,
    acceptTermsAfterServerRefusal,
    coverAuthority.isReady,
    invitePlan,
  ]);

  const handleFixJump = useCallback((step: number): void => {
    setErrorsSheetVisible(false);
    setShowStepErrors(true);
    setCurrentStep(Math.max(0, Math.min(TOTAL_STEPS - 1, step)));
  }, []);

  const handleConnectStripe = useCallback((): void => {
    onOpenPaymentOnboarding();
  }, [onOpenPaymentOnboarding]);

  // Step 7 publishability — drives StripeBlockedCard visibility (in body)
  // and Publish button disabled state (in dock).
  const publishability = useMemo(
    () => computePublishability(liveDraft, stripeStatus, venueOpts),
    [liveDraft, stripeStatus, venueOpts],
  );

  // Cycle 5: Publish button disabled when Stripe is required but not
  // connected. The Stripe-blocked-card in Step 7 body owns the
  // "Connect Stripe" CTA — the dock banner was removed for cleaner UX.
  const publishDisabled =
    publishability.status === "blocked-stripe" || coverVideoProcessing ||
    !coverAuthority.isReady || !invitePublishReady || checkingInvitePublish;

  // Publish modal copy varies per whenMode (Cycle 4 spec §3.8.2).
  const publishModalTitle = useMemo<string>(() => {
    switch (liveDraft.whenMode) {
      case "single":
        return "Publish event?";
      case "recurring": {
        const count =
          liveDraft.recurrenceRule !== null && liveDraft.date !== null
            ? expandRecurrenceToDates(liveDraft.recurrenceRule, liveDraft.date)
                .length
            : 0;
        return `Publish recurring event? ${count} occurrences will be created.`;
      }
      case "multi_date":
        return `Publish event with ${liveDraft.multiDates?.length ?? 0} dates?`;
    }
  }, [
    liveDraft.whenMode,
    liveDraft.recurrenceRule,
    liveDraft.date,
    liveDraft.multiDates,
  ]);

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
      // Issue #3291 — first source of the Where step's rank-only proximity.
      brandLocation: brand,
      coverMediaApplyMode: "draft_auto" as const,
      onCoverVideoProcessingChange: handleCoverProcessingChange,
      coverVideoProcessing,
      // issue #2160 — the multi-day pricing-mode control is EVENT-only.
      // ExperienceCreatorWizard lifts the same When step and deliberately does
      // NOT pass this: experiences have their own checkout that never sends a
      // day set, so events.multi_date_pricing_mode governs nothing there.
      showMultiDatePricingMode: true,
      // A draft cannot hold a ticket — tickets are minted only for published
      // events, and published editing uses EditPublishedScreen, not this
      // wizard. So the control is genuinely never locked HERE. The database
      // trigger remains the authority and is fail-closed for every other write
      // path; this prop exists so a future surface that DOES edit a sold event
      // renders the locked state instead of eating the error.
      multiDatePricingModeLocked: false,
      // ORCH-0892-A: legacy CoverPicker scroll-ref prop removed.
      // CoverPicker now uses the keyboard-controller library's KAV wrap.
      // scrollViewRef remains for the Cycle 3 wizard root pattern
      // (scrollToBottom on input focus).
    };
    switch (currentStep) {
      case 0:
        return <CreatorStep1Basics {...baseProps} />;
      case 1:
        return <CreatorStep2When {...baseProps} />;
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
        return <CreatorStep5Tickets {...baseProps} />;
      case 5:
        return <CreatorStep6SettingsLazy {...baseProps} />;
      case 6:
        return <InvitePeopleStep eventId={/^[0-9a-f-]{36}$/.test(liveDraft.id) ? liveDraft.id : null}
          brandId={liveDraft.brandId} eventType="event"
          enabled={inviteEnabled}
          showHeader={false}
          onProtectedFlowExit={() => onExit("abandoned")}
          onReauthenticate={async () => {
            await signOut();
            router.replace("/auth");
          }}
          onPlanChange={handleInvitePlanChange} />;
      case 7:
        return (
          <><CreatorStep7Preview {...baseProps} brand={brand} onTapMiniCard={onOpenPreview}
            onConnectStripe={handleConnectStripe} />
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
            size={20}
            color={item.active ? color.accent : color.text2}
          />
        </Pressable>
      ))}
    </View>
  );

  const renderDesktopStepRail = (): React.ReactElement => (
    <GlassCard
      variant="base"
      padding={space[5]}
      style={styles.desktopStepRail}
    >
      <View style={styles.desktopStepRailHeader}>
        <Text style={styles.desktopStepEyebrow}>Create event</Text>
        <Text style={styles.desktopStepRailTitle} numberOfLines={2}>
          {liveDraft.name.trim().length > 0 ? liveDraft.name : "Untitled event"}
        </Text>
        {/* COPY_RULES 2: the brand and the save state already sit in the
            top bar, so the rail does not repeat them. */}
      </View>
      {/* #4420 B7 — the 280 clickable step list (done / current / error / todo). */}
      <Stepper
        layout="list"
        steps={visibleStepperSteps}
        currentIndex={currentOrdinal}
        furthestValidIndex={furthestValidOrdinal}
        onStepPress={handleStepPress}
        testID="event-wizard-steps"
      />
    </GlassCard>
  );

  return (
    <LazyTurnoutIntelProvider
      source={turnoutSource}
      brandId={liveDraft.brandId}
      wizard="event"
      surface={
        currentStep === 1
          ? "when"
          : currentStep === 2
            ? "where"
            : currentStep === 4
              ? "tickets"
              : "preview"
      }
      previewActive={currentStep === 7}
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
              <View style={styles.desktopTopBarRight}>
                {saveLabel !== null ? (
                  <Text
                    style={[styles.desktopSaveState, serverSaveState?.hasError === true ? styles.saveStateError : null]}
                    numberOfLines={1}
                  >
                    {saveLabel}
                  </Text>
                ) : null}
                <IconChrome
                  icon="close"
                  size={36}
                  onPress={handleClose}
                  accessibilityLabel="Close wizard"
                />
              </View>
            }
          />
        </View>
      ) : (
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
                {liveDraft.name.trim().length > 0 ? liveDraft.name : "Untitled event"}
              </Text>
              <Text
                style={[styles.chromeSub, serverSaveState?.hasError === true ? styles.saveStateError : null]}
                numberOfLines={1}
              >
                {brand?.displayName ?? "Brand"}
                {saveLabel !== null ? ` · ${saveLabel}` : ""}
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
            testID="event-wizard-stepper"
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
                accessibilityRole={currentStep === 6 ? "header" : undefined}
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

      {/* #4420 B7 — the sticky wizard footer: a hairline top, Back named
          after the previous step, and the one primary action. Hidden while
          the keyboard is open so the focused field sits flush above it.
          Step 1 has no Back (the close chrome exits the wizard). */}
      {keyboardVisible ? null : (
        <StepperFooter
          wide={isWideDesktop}
          previousLabel={isFirstStep ? undefined : isWideDesktop ? "Back" : previousStepLabel ?? "Back"}
          onBack={handleStepBack}
          // #1780 — no stepping back to Invite while Publish re-reads the
          // plan, and no leaving Invite people before its save settles. A
          // failed check or estimate never holds Back (#4420: no dead end).
          backDisabled={
            isLastStep
              ? checkingInvitePublish
              : currentStep === 6 && inviteNavigation?.phase === "saving"
          }
          continueLabel={
            isLastStep
              ? "Publish event"
              : currentStep === 6
                ? inviteNavigation?.primaryLabel ?? "Checking…"
                : "Continue"
          }
          onContinue={isLastStep ? () => void handlePublishTap() : handleContinue}
          continueLoading={
            isLastStep
              ? isPublishing || checkingInvitePublish
              : currentStep === 6 && inviteNavigation?.phase === "saving"
          }
          continueDisabled={
            isLastStep
              ? publishDisabled || isPublishing
              : currentStep === 6 && inviteNavigation?.blocked === true
          }
          continueTestID={isLastStep ? "event-wizard-publish" : "event-wizard-continue"}
          testID="event-wizard"
        />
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
        title="Discard this event?"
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
        <InvitePeoplePublishConfirmation visible={publishConfirmVisible} eventType="event"
          plan={invitePlan} quote={inviteQuote} publishing={isPublishing}
          onClose={() => setPublishConfirmVisible(false)} onConfirm={handleConfirmPublish} />
      ) : (
        <ConfirmDialog visible={publishConfirmVisible} onClose={() => setPublishConfirmVisible(false)}
          onConfirm={handleConfirmPublish} title={publishModalTitle}
          description={eventPublishConfirmDescription(liveDraft.visibility)}
          confirmLabel="Publish" confirmLoading={isPublishing} confirmDisabled={isPublishing}
          closeDisabled={isPublishing} />
      )}

      <PublishErrorsSheet
        visible={errorsSheetVisible}
        errors={pendingErrors}
        onClose={() => setErrorsSheetVisible(false)}
        onFix={handleFixJump}
      />

      {organiserTermsGateElement}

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
  // #4420 — the collapsed sidebar (80 icon rail) on wizard routes.
  desktopAppRail: {
    position: "absolute",
    zIndex: 20,
    elevation: 20,
    top: DESKTOP_BEZEL_MARGIN,
    left: DESKTOP_BEZEL_MARGIN,
    bottom: DESKTOP_BEZEL_MARGIN,
    width: DESKTOP_RAIL_WIDTH - DESKTOP_BEZEL_MARGIN,
    alignItems: "center",
    paddingTop: space[4],
    gap: space[2],
    borderRadius: radius.xl,
    backgroundColor: color.card,
    ...edge.edge,
  },
  desktopRailBrandMark: {
    width: 40,
    height: 40,
    marginBottom: space[4],
    alignItems: "center",
    justifyContent: "center",
  },
  desktopRailLogo: {
    width: 40,
    height: 40,
  },
  desktopRailItem: {
    width: 44,
    height: 44,
    borderRadius: radius.sm,
    alignItems: "center",
    justifyContent: "center",
  },
  desktopRailItemActive: {
    backgroundColor: color.fill.railOn,
    ...edge.rimRailOn,
  },
  desktopTopBarWrap: {
    paddingTop: DESKTOP_TOP_INSET,
    paddingLeft: DESKTOP_RAIL_WIDTH + DESKTOP_BEZEL_MARGIN,
    paddingRight: DESKTOP_BEZEL_MARGIN,
    paddingBottom: space[3],
  },
  desktopTopBarRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[3],
  },
  desktopSaveState: {
    ...type.caption,
    color: color.text3,
  },
  desktopShell: {
    flex: 1,
    flexDirection: "row",
    gap: space[6],
    paddingLeft: DESKTOP_RAIL_WIDTH + DESKTOP_BEZEL_MARGIN,
    paddingRight: DESKTOP_BEZEL_MARGIN,
    paddingBottom: DESKTOP_BEZEL_MARGIN,
  },
  desktopStepRail: {
    width: DESKTOP_WIZARD_RAIL_WIDTH,
    flexShrink: 0,
    alignSelf: "flex-start",
  },
  desktopStepRailHeader: {
    marginBottom: space[5],
    gap: space[1],
  },
  // Orange is allowed on steppers and progress (TOKENS §2).
  desktopStepEyebrow: {
    ...type.label,
    textTransform: "uppercase",
    color: color.accentText,
  },
  desktopStepRailTitle: {
    ...type.h1,
    color: color.text1,
  },
  desktopFormPane: {
    flex: 1,
    maxWidth: DESKTOP_WIZARD_FORM_MAX_WIDTH,
    minWidth: 0,
    borderRadius: radius.xl,
    backgroundColor: color.card,
    ...edge.edge,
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
    color: color.errorText,
  },
  body: {
    // 24, the same gutter as the trip wizard (TripCreatorWidthParity).
    paddingHorizontal: space[6],
    paddingTop: space[4],
    paddingBottom: space[7],
  },
  eyebrow: {
    ...type.label,
    textTransform: "uppercase",
    color: color.accentText,
    marginBottom: space[1],
  },
  stepTitle: {
    ...type.title,
    color: color.text1,
    marginBottom: space[1],
  },
  // #4420 — a title with no subheading keeps the same gap to the step body.
  stepTitleAlone: {
    marginBottom: space[6],
  },
  stepSub: {
    ...type.small,
    color: color.text2,
    marginBottom: space[6],
  },
  cityReport: { marginTop: space[4] },
  stepBodyWrap: {
    // step body content
  },
  toastWrap: {
    position: "absolute",
    left: 0,
    right: 0,
    top: 0,
    paddingTop: space[6],
    paddingHorizontal: space[4],
  },
});
