/**
 * ORCH-0821 — AriChatScreen
 * Main composition of the Ari chat surface.
 *
 * Composition order:
 *   - AiDisclosureModal (if user hasn't acknowledged yet)
 *   - Header (drawer button + title + settings link)
 *   - ConversationDrawer (overlay)
 *   - MessageList (with optional pending ToolProposalCard)
 *   - AriThreadLoadingState (restoring / opening a thread)
 *   - InputBar at bottom (keyboard-aware via KeyboardAvoidingView)
 *   - Toast (canonical app-wide toast — supports tap, close button, swipe-up to dismiss)
 */

import React, { useContext, useRef, useState } from "react";
import {
  AccessibilityInfo,
  Keyboard,
  Linking,
  Platform,
  Pressable,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from "react-native";
import { Redirect, useLocalSearchParams, useRouter } from "expo-router";
import { useQueryClient } from "@tanstack/react-query";
import * as expoRouter from "expo-router";
import { useResponsiveLayout } from "../../hooks/useResponsiveLayout";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Menu, Settings } from "lucide-react-native";

import {
  ariPalette,
  ariThread,
  color,
  materials,
  radius,
  space,
  type,
} from "../../constants/designSystem";
import { AriOrb } from "../../components/ari/AriOrb";
import { AiDisclosureModal } from "../../components/ari/AiDisclosureModal";
import { ConversationDrawer } from "../../components/ari/ConversationDrawer";
import {
  AriEmptyStateLayoutContext,
  EmptyState,
} from "../../components/ari/EmptyState";
import { ComposerColumn } from "../../components/ari/ComposerColumn";
import { InputBar } from "../../components/ari/InputBar";
import { MessageList } from "../../components/ari/MessageList";
import {
  ARI_FLOW_UPLOAD_COPY,
  type AriFlowPlaceMode,
  type AriFlowUploadKind,
} from "../../components/ari/ariFlowCards";
import type { ConfirmOutcome } from "../../components/ari/toolProposalTypes";
import { ARI_TURN_COPY } from "../../components/ari/ariTurnModel";
import { AriAttachmentTray } from "../../components/ari/AriAttachmentCards";
import { AriAttachmentSourceSheet } from "../../components/ari/AriAttachmentSourceSheet";
import {
  ariReturnPath,
  isBrandEditRoute,
  withReturnTo,
} from "../../utils/brandEditReturn";
import { setupHandoff } from "./setupFlowRoute";
import { brandSiteKeys } from "../../sites/brandSiteKeys";
import {
  ARI_THREAD_OPEN_TIMEOUT_MS,
  AriThreadLoadingState,
  useStalled,
} from "./AriThreadLoadingState";
import { Button } from "../../components/ui/Button";
import { agentQueryKeys } from "../../hooks/agentQueryKeys";
import {
  ariRenditionCopyText,
  buildAriRenditionSubmission,
} from "../../components/ari/renditions/ariRenditionProtocol";
import { HUGE_TEXT } from "../../components/ui/balancedText";
import { Toast } from "../../components/ui/Toast";
// #4389 AB — Ari's one top bar composes the shared brand chip (never a brand
// TopBar with rightSlot=, I-37).
import { BrandChip } from "../../components/ui/BrandChip";
import { WorkspaceRouteContext } from "../../components/ui/hostShellContext";
import { AriBrandSwitchConfirmSheet } from "../../components/ari/AriBrandSwitchConfirmSheet";
import { ARI_BRAND_BAR_COPY } from "../../components/ari/ariBrandBarCopy";
import { trackBrandSetup } from "../../components/brand/brandSetupAnalytics";
import type { Brand } from "../../store/currentBrandStore";
import { usePickBrand } from "../../hooks/usePickBrand";
// #4389 A1–A5 — setup cards from the server checklist; digits redacted before send.
import {
  AriCreateBrandNotice,
  AriSensitiveNotice,
  AriSetupCard,
  AriSkipPaymentsCard,
} from "../../components/ari/AriSetupCard";
import {
  a3NoticeFor,
  type A3Notice,
} from "../../components/ari/ariCreateBrandOutcome";
import { ARI_SETUP_COPY } from "../../components/ari/ariSetupCopy";
import {
  redactSensitiveDigits,
  wantsToSkipPayments,
} from "../../components/ari/ariRedaction";
import {
  useBrandSetupChecklist,
  useMarkBrandSetupFreeOnly,
} from "../../hooks/useBrandSetupChecklist";
import {
  ariDraftFor,
  decideAriBrandSwitch,
  stashAriDraft,
  type AriDraftsByBrand,
} from "./ariBrandSwitch";
import { useShareNetworkState } from "../../components/ui/useShareNetworkState";
import type {
  AgentChoiceSubmissionV2,
  AriFlowAnswer,
  AriFlowPlaceValue,
} from "../../services/agentChatService";
import {
  ARI_PROPOSAL_EXPIRED_COPY,
  ariChatErrorCopy,
  flowTakenOverCopy,
  shouldReportAriChatError,
} from "./ariChatErrorCopy";
import { isAriProposalExpired } from "./ariProposalExpiry";
import {
  claimWebsiteSetupAutoAudit,
  websiteSetupKickoffKey,
} from "./websiteSetupAutoAudit";
import { copyAddressText as copyTextToClipboard } from "../../utils/copyAddressText";
import { submitAriMessageFeedback } from "../../services/ariFeedbackService";

import { useAgentChat } from "../../hooks/useAgentChat";
import { isAriFailureMessageForPending } from "../../services/ariFailureParity";
import { useAriAttachments } from "../../hooks/useAriAttachments";
import { useAriPreferences } from "../../hooks/useAriPreferences";
import { useConfirmPendingAction } from "../../hooks/useConfirmPendingAction";
import { useConversationList } from "../../hooks/useConversationList";
import { useBrands } from "../../hooks/useBrands";
import { useCurrentBrand } from "../../hooks/useCurrentBrand";
import { useCurrentBrandStore } from "../../store/currentBrandStore";
import { useAuth } from "../../context/AuthContext";
// #4304 part 3 — First Home with Ari (greeting, chips and top bar by stage).
import { useFirstRunStageContext } from "../../context/FirstRunStageContext";
import { useShellTabBarVisible } from "../../context/TabBarVisibilityContext";
import {
  FirstRunGreeting,
  FirstRunSetupStage,
} from "../../components/ari/FirstRunGreeting";
import { useFirstRunStore } from "../../store/firstRunStore";
import { useHubCreatorStore } from "../../store/hubCreatorStore";
import { useAriSeedStore } from "../../store/ariSeedStore";
import {
  type FirstRunChip,
  FIRST_RUN_BRAND_WIZARD_ROUTE,
  NO_BRAND_PLACEHOLDER,
  firstRunCreateTarget,
  firstRunGreeting,
  isFirstRunLocked,
  noBrandSetupCardLayout,
} from "../../utils/firstRunState";
import type {
  AgentMessage,
  AriFirstRunHint,
} from "../../services/agentChatService";
import {
  carrySitePromptMessage,
  takeCarriedSitePromptMessage,
  useSitePromptDraftHandoff,
} from "../../hooks/useSitePromptDraftHandoff";
import { parseSitePromptDraftId } from "../../utils/sitePromptDraft";
import {
  ariConversationScopeKey,
  ariWebsiteSetupConversationScopeKey,
  hasStoredAriConversationSelection,
  resolveRestoredAriConversation,
  useAriConversationSelectionStore,
} from "../../store/ariConversationSelectionStore";
// #1841 [keyboard-guard-blind-spots] — the composer's keyboard height now comes
// from a react-native-keyboard-controller-backed wrapper instead of a bespoke
// Keyboard.addListener pair. See src/wrappers/useKeyboardHeight.native.ts for
// why `useGenericKeyboardHandler` + `onStart` is the frame-timing equivalent of
// the iOS `keyboardWillShow` listener it replaces. `Keyboard` stays imported for
// `Keyboard.dismiss()`, which is not a listener and is not in scope for
// orch-0892.
import { useKeyboardHeight } from "../../wrappers/useKeyboardHeight";
// #4572 item 16 — the Ari composer rides the keyboard frame by frame with the
// keyboard-controller KeyboardAvoidingView (the #4173 messages pattern, via
// the platform wrapper: a plain View on web) and sits FLUSH on it: no Done
// bar and no clearance while the composer is focused. Every other field keeps
// the Done bar; this flag is the one switch.
import { KeyboardAvoidingView } from "../../wrappers/SmartKeyboardAvoidingView";
import { setDoneBarSuppressed } from "../../wrappers/doneBarSuppression";
import { composerKeyboardOffsetFor } from "./ariComposerKeyboardFrame";
import {
  AriThemeContext,
  useResolvedAriTheme,
} from "../../components/ari/ariTheme";

// Height the floating BottomNav capsule occupies above the safe-area bottom.
// Matches NAV_HEIGHT (64) + paddingTop (8) + paddingBottom (≥8) in
// (tabs)/_layout.tsx — leave 80pt clearance when the keyboard is closed
// so the input bar doesn't tuck behind the nav.
const TAB_BAR_CLEARANCE_PX = 80;

/**
 * #3355 P3 — expo-router's focus effect when the router provides it (tests
 * and embedded hosts that stub the router simply skip handoff-return checks;
 * the owner's next message re-checks on the server anyway).
 */
const useFocusEffectSafe: (effect: () => void | (() => void)) => void =
  typeof (expoRouter as { useFocusEffect?: unknown }).useFocusEffect ===
  "function"
    ? (
        expoRouter as unknown as {
          useFocusEffect: (effect: () => void | (() => void)) => void;
        }
      ).useFocusEffect
    : () => undefined;

/**
 * ORCH-1103 REWORK 3 — true when a confirm error means the pending action was
 * simply no longer "pending" (executed / cancelled / expired / raced), as
 * opposed to a real failure. The edge fn's confirmAgentAction collapses the
 * server `code` to "EDGE_ERROR" but preserves the human message verbatim, so we
 * match the WRONG_STATE / race phrasings. Such taps are a no-op (clear the stale
 * card silently), never the alarming red error toast.
 */
function isAlreadyResolvedError(message: string): boolean {
  const m = message.toLowerCase();
  return (
    m.includes("current status:") || // "Cannot confirm — current status: executed|cancelled|expired"
    m.includes("already handled") // "Race detected — this action was already handled"
  );
}

type Recovery = { code: string; title: string; body: string; action?: string };

const RecoveryPanel: React.FC<{ recovery: Recovery; onAction: () => void }> = ({
  recovery,
  onAction,
}) => {
  const [focused, setFocused] = useState(false);
  return (
    <View style={styles.recoveryPanel} accessibilityRole="alert">
      <Text style={styles.recoveryTitle}>{recovery.title}</Text>
      <Text style={styles.recoveryBody}>{recovery.body}</Text>
      {recovery.action ? (
        <Pressable
          onPress={onAction}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          style={({ pressed }) => [
            styles.recoveryAction,
            pressed && styles.pressed,
            focused && styles.recoveryActionFocused,
          ]}
          accessibilityRole="button"
          accessibilityLabel={recovery.action}
        >
          <Text style={styles.recoveryActionText}>{recovery.action}</Text>
        </Pressable>
      ) : null}
    </View>
  );
};

/**
 * #4572 item 16 — how far the EMPTY-STATE hero's visible region must stop short
 * of the composer's resting spot while the keyboard is up. This is content
 * clamping only: the composer itself is NOT positioned from React state any
 * more (it rides the keyboard in a KeyboardAvoidingView), so no keyboard
 * height drives the composer's own layout. The composer's pill ends
 * `space[2]` above the keyboard (its container's own padding), so that is the
 * rise measured against its resting spot.
 */
const composerRiseFor = (
  keyboardHeight: number,
  restingOccupiedPx: number,
): number =>
  // Closed, keyboardHeight is 0 and space[2] is below every resting value, so
  // this is 0 (no ternary on purpose: the keyboard gate bans one here).
  Math.max(0, keyboardHeight + space[2] - restingOccupiedPx);

/*
 * #3355 — the in-chat logo / cover upload (Brand details' own pickers).
 * Loaded only when a live upload handoff is on screen, so the picker
 * modules never join this screen's boot path or its render suites.
 */
// #3355 P7 — the address picker on Ari's "Where is it?" event card.
// #3355 — the brand switcher loads when the owner opens it, as on Home (#3493).
const LazyBrandSwitcherSheet = React.lazy(async () => {
  const mod = await import("../../components/brand/BrandSwitcherSheet");
  return { default: mod.BrandSwitcherSheet };
});
// #4304 / #4389 AB — Messages + bell on the first-run bar (no Home tab to
// reach them). Evaluated only when a first-run host is on Ari: a module-scope
// import pulls the notifications graph (expo-constants) into every render
// suite that mounts this screen. TopBar already ships in the boot bundle
// (Home imports it), so a deferred require adds no chunk.
const LazyMessagesAndBell = React.lazy(async () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const mod =
    require("../../components/ui/TopBar") as typeof import("../../components/ui/TopBar");
  return { default: mod.TopBarMessagesAndBell };
});
const AriFlowPlaceCard = React.lazy(() =>
  import("../../components/ari/AriFlowPlaceCard").then((module) => ({
    default: module.AriFlowPlaceCard,
  })),
);
const AriFlowUploadCard = React.lazy(() =>
  import("../../components/ari/AriFlowUploadCard").then((module) => ({
    default: module.AriFlowUploadCard,
  })),
);

export interface AriChatScreenProps {
  /**
   * #2830 — render inside a host that already owns the page chrome.
   *
   * The Website workspace puts Ari in the right-hand column of a split view
   * beside a live draft preview. In that position the screen must NOT pad for
   * the device notch (its container already did) and must NOT draw its own
   * "Ari" title bar (the workspace names the page). Everything else — the
   * conversation, the composer, tool proposals, the drawer — is identical, so
   * the split view and the tab cannot drift into two different Aris.
   */
  embedded?: boolean;
  /**
   * #2830 — Ari beside the Website setup form, on that one screen. The setup
   * conversation has no route of its own: the brand and step come from here.
   */
  setup?: {
    brandId: string;
    step: string | null;
    /** The run's chat, when the run is this person's. */
    conversationId: string | null;
    /** Whether the run's state has answered yet; nothing is sent before. */
    runKnown?: boolean;
    onOpenStep: (step: string) => void;
    onClose: () => void;
    /** The field the open card asks about, for the form beside it. */
    onFlowField?: (fieldKey: string | null) => void;
    /** "Add it myself": bring this field into view on the form. */
    onFocusField?: (fieldKey: string) => void;
    /** The part the run is on, so the form beside it can follow. */
    onFlowStep?: (stepKey: string | null) => void;
  };
  /**
   * #4420 — Help & Support's Support column embeds this same chat (no other
   * behaviour change). It has no tab bar under it, and it reads the visible
   * conversation so "Talk to a person" can carry the host's last question.
   */
  withoutTabBar?: boolean;
  onConversationChange?: (snapshot: AriConversationSnapshot) => void;
}

/** #4420 — the conversation as the host currently sees it. */
export interface AriConversationSnapshot {
  conversationId: string | null;
  messages: readonly AgentMessage[];
}

export const AriChatScreen: React.FC<AriChatScreenProps> = ({
  embedded: embeddedProp = false,
  setup,
  withoutTabBar = false,
  onConversationChange,
}) => {
  const embedded = embeddedProp || setup !== undefined;
  const router = useRouter();
  const queryClient = useQueryClient();
  /*
   * #2830 — the Website split view is a MODE of this screen, not a second
   * screen. A separate route importing this module gave it a second consumer,
   * and Metro hoists anything shared between two chunks into the boot payload
   * every Business user downloads: a measured 133KB for people who may never
   * open Ari. Rendering the draft beside the conversation here keeps one
   * consumer and the same two-column layout.
   */
  const { isWideDesktop } = useResponsiveLayout();
  const [ariPaneWidth, setAriPaneWidth] = useState<number | null>(null);
  const sitesParams = useLocalSearchParams<{
    sitesIntent?: string | string[];
    brandId?: string | string[];
    setupPart?: string | string[];
    /** #4339 — a usemingla.com website description waiting to be claimed. */
    draft?: string | string[];
  }>();
  const sitesIntent = Array.isArray(sitesParams.sitesIntent)
    ? sitesParams.sitesIntent[0]
    : sitesParams.sitesIntent;
  const routeBrandId = Array.isArray(sitesParams.brandId)
    ? sitesParams.brandId[0]
    : sitesParams.brandId;
  const sitesBrandId = setup ? setup.brandId : routeBrandId;
  const requestedSetupPart = Array.isArray(sitesParams.setupPart)
    ? sitesParams.setupPart[0]
    : sitesParams.setupPart;
  const routeSetupPart =
    typeof requestedSetupPart === "string" && requestedSetupPart.length > 0
      ? requestedSetupPart
      : null;
  const setupPart = setup ? setup.step : routeSetupPart;
  const websiteSetup = setup !== undefined;
  // #2830 — Website setup has no tab bar, and neither has Ari embedded in
  // Help & Support (#4420, withoutTabBar), so nothing here clears one: the
  // composer, its resting lift and the empty hero all read this one value.
  // #4579/#4572 — and none when the (tabs) shell does not draw one (a
  // first-run host, #4420 B5): the shell owns that rule, this only reads it.
  const shellShowsTabBar = useShellTabBarVisible();
  const noTabBar = websiteSetup || withoutTabBar || !shellShowsTabBar;
  const BOTTOM_NAV_CLEARANCE_PX = noTabBar ? 0 : TAB_BAR_CLEARANCE_PX;
  // An old address: setup lives on the one setup screen now.
  const legacySetupRoute =
    !setup &&
    sitesIntent === "setup" &&
    typeof routeBrandId === "string" &&
    routeBrandId.length > 0;
  const websiteSplit =
    (sitesIntent === "edit" || websiteSetup) &&
    typeof sitesBrandId === "string" &&
    sitesBrandId.length > 0;
  const insets = useSafeAreaInsets();
  const hugeText = useWindowDimensions().fontScale >= HUGE_TEXT;
  // #4599 — the Ari screen's light / dark theme (dark on phones until a
  // build follows the device; see ariTheme.ts).
  const ariTheme = useResolvedAriTheme();
  const online = useShareNetworkState();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  // #1841 — library-backed; 0 on web and while the keyboard is closed. Same
  // value, same timing as the deleted listener pair; no bespoke plumbing.
  const keyboardHeight = useKeyboardHeight();
  const [attachmentSourceOpen, setAttachmentSourceOpen] = useState(false);
  // P2-6: the empty-state hero clears the real composer column (tray, failure
  // details, helper and pill), measured without the keyboard lift.
  const [composerContentHeight, setComposerContentHeight] = useState(60);
  // R-2: the height of the hero's own (keyboard-independent) box, measured.
  // It is what keeps the hero ANCHORED — the scroll content keeps this height
  // whatever the keyboard does, so opening the keyboard shrinks the viewport
  // instead of re-centering the orb.
  const [emptyHeroBoxHeight, setEmptyHeroBoxHeight] = useState(0);
  const [draftText, setDraftText] = useState("");
  const composerInputRef = useRef<React.ElementRef<typeof TextInput> | null>(
    null,
  );
  // #4572 — never strand the "no Done bar" flag if the screen goes away focused.
  React.useEffect(() => (): void => setDoneBarSuppressed(false), []);
  // #4572 retest P1-1 — the keyboard-controller KeyboardAvoidingView reads its
  // OWN onLayout frame, which is relative to its parent (`styles.kav`), and
  // compares it with the keyboard's top in SCREEN space. Everything above
  // that parent (status bar, Ari top bar, banners) was missing from the sum,
  // so the composer stopped that far short and ended under the keyboard
  // (measured on iOS 26.5: 57-101pt). The parent's window Y, measured, is the
  // view's `keyboardVerticalOffset`, which puts both in screen space.
  const composerHostRef = useRef<View | null>(null);
  const [composerHostWindowY, setComposerHostWindowY] = useState(0);
  const measureComposerHost = React.useCallback((): void => {
    composerHostRef.current?.measureInWindow((_x, y) => {
      if (!Number.isFinite(y)) return;
      // Android: measureInWindow starts under the status bar (see the helper).
      const next = composerKeyboardOffsetFor(
        y,
        Platform.OS,
        StatusBar.currentHeight,
      );
      setComposerHostWindowY((previous) =>
        previous === next ? previous : next,
      );
    });
  }, []);
  const [brandSwitcherOpen, setBrandSwitcherOpen] = useState(false);
  // #4453 — the chip names the brand the route names (`/ari?brandId=`), read by the root shell.
  const routeBrand = useContext(WorkspaceRouteContext).brand;
  // #4389 R-16 — a pick held while Ari is answering, waiting for the host.
  const [heldBrandPick, setHeldBrandPick] = useState<Brand | null>(null);
  const pickBrand = usePickBrand();
  // #4389 AR-14 — the unsent message per brand (it used to be cleared).
  const draftsByBrandRef = useRef<AriDraftsByBrand>({});
  const draftTextRef = useRef("");
  draftTextRef.current = draftText;
  const [draftKeptFor, setDraftKeptFor] = useState<string | null>(null);
  const [switchedToast, setSwitchedToast] = useState<string | null>(null);
  // #4389 A5 — a number was hidden from the last message.
  const [sensitiveHidden, setSensitiveHidden] = useState(false);
  // #4389 AR-12 — "skip payments" shows the K1 words as a card.
  const [skipCard, setSkipCard] = useState<
    "ask" | "saving" | "saved" | "error" | null
  >(null);
  // #4389 A3 — duplicate found / expired, shown as cards (not plain text).
  const [a3Notice, setA3Notice] = useState<A3Notice | null>(null);
  const [rateLimitUntil, setRateLimitUntil] = useState<number | null>(null);
  const [cooldownNow, setCooldownNow] = useState(() => Date.now());
  // ORCH-1101 REWORK Bug #6 — dismiss the AI-disclosure sheet the instant the
  // CTA is tapped, decoupled from the acknowledge mutation's network round-trip
  // + profile-query refetch. Previously the sheet only closed when the refetched
  // profile reported a non-null ai_disclosure_acknowledged_at — so on a slow (or
  // failed) refetch the button "did nothing". This local flag is the source of
  // truth for dismissal; the mutation still persists in the background.
  const [disclosureDismissed, setDisclosureDismissed] = useState(false);
  // ORCH-1103 REWORK 3 — cover attached AFTER a create-and-attach commit, keyed
  // by the (now-executed) pending_action_id. The executed tool_result row was
  // written before the cover landed, so its cover is null; this override lets
  // the receipt render the cover the user actually attached. Keyed (not a single
  // slot) so a stale override can never bleed onto a different brand's receipt.
  const [attachedCovers, setAttachedCovers] = useState<
    Record<string, { url: string | null; type: string | null }>
  >({});

  // The composer sits in a KeyboardAvoidingView whose frame ends ABOVE a
  // resting spacer (the floating tab bar's room), so the library pads it by
  // only the part of the keyboard that rises past that spacer: it holds still
  // until the keyboard reaches it, then rides the keyboard frame by frame and
  // ends flush on it. `keyboardHeight` above only feeds content clamping and
  // alignment, never the composer's position. The bespoke Keyboard.addListener
  // pair that used to live here was deleted by #1841; do not reinstate it.

  const prefs = useAriPreferences();
  const { user } = useAuth();
  const accountId = user?.id ?? null;
  const currentBrandId = useCurrentBrandStore((state) => state.currentBrandId);
  const setCurrentBrandId = useCurrentBrandStore(
    (state) => state.setCurrentBrandId,
  );
  React.useEffect(() => {
    if (
      websiteSplit &&
      typeof sitesBrandId === "string" &&
      sitesBrandId.length > 0 &&
      currentBrandId !== sitesBrandId
    ) {
      setCurrentBrandId(sitesBrandId);
    }
  }, [currentBrandId, setCurrentBrandId, sitesBrandId, websiteSplit]);
  const currentBrand = useCurrentBrand();
  const selectedBrandId = currentBrand?.id ?? null;
  // #4304 — States A (no brand) and B (nothing made yet). Computed once by the
  // (tabs) layout; `pending` outside it, so every other surface is unchanged.
  const firstRunContext = useFirstRunStageContext();
  const firstRunStage =
    !setup && !websiteSplit && isFirstRunLocked(firstRunContext.stage)
      ? (firstRunContext.stage as "no_brand" | "empty_brand")
      : null;
  const firstRunUserId = firstRunContext.userId;
  const rememberedFirstRun = useFirstRunStore((state) =>
    firstRunUserId !== null ? (state.intents[firstRunUserId] ?? null) : null,
  );
  const rememberFirstRunIntent = useFirstRunStore(
    (state) => state.rememberIntent,
  );
  const clearFirstRunIntent = useFirstRunStore((state) => state.clearIntent);
  const conversations = useConversationList(selectedBrandId);
  const conversationScopeKey = websiteSetup
    ? ariWebsiteSetupConversationScopeKey(accountId, selectedBrandId)
    : ariConversationScopeKey(accountId, selectedBrandId);
  const storedConversationSelections = useAriConversationSelectionStore(
    (state) => state.selections,
  );
  const conversationSelectionHydrated = useAriConversationSelectionStore(
    (state) => state.hasHydrated,
  );
  const setStoredConversationSelection = useAriConversationSelectionStore(
    (state) => state.setSelection,
  );
  // ORCH-1103 — brand name lookup for delete/update target display +
  // type-to-confirm matching. Mirrors the prompt-known brand list.
  const brands = useBrands(accountId);
  const brandNamesById = React.useMemo<Record<string, string>>(() => {
    const out: Record<string, string> = {};
    for (const b of brands.data ?? []) out[b.id] = b.displayName;
    return out;
  }, [brands.data]);

  const persistConversationSelection = React.useCallback(
    (conversationId: string | null): void => {
      if (conversationScopeKey) {
        setStoredConversationSelection(conversationScopeKey, conversationId);
      }
    },
    [conversationScopeKey, setStoredConversationSelection],
  );
  const surface = websiteSplit ? ("website" as const) : ("main" as const);
  const chat = useAgentChat(
    null,
    selectedBrandId,
    persistConversationSelection,
  );
  React.useEffect(() => chat.setSurface(surface), [chat.setSurface, surface]);
  React.useEffect(
    () => chat.setWorkflowContext(websiteSetup ? "website_setup" : null),
    [chat.setWorkflowContext, websiteSetup],
  );
  React.useEffect(() => {
    onConversationChange?.({
      conversationId: chat.conversationId,
      messages: chat.messages,
    });
  }, [chat.conversationId, chat.messages, onConversationChange]);
  const attachments = useAriAttachments({
    brandId: selectedBrandId,
    conversationId: chat.conversationId,
    surface,
  });
  const [restoredConversationScope, setRestoredConversationScope] =
    React.useState<string | null>(null);

  React.useEffect(() => {
    if (!conversationScopeKey || !selectedBrandId) {
      setRestoredConversationScope(null);
      return;
    }
    if (
      !conversationSelectionHydrated ||
      conversations.isLoading ||
      conversations.isError ||
      restoredConversationScope === conversationScopeKey
    )
      return;

    const hasStoredSelection = hasStoredAriConversationSelection(
      storedConversationSelections,
      conversationScopeKey,
    );
    // A first Website setup visit starts a dedicated thread instead of
    // adopting the newest brand conversation (which may contain an active
    // event plan). Once created, that setup thread restores normally.
    const storedSelection = hasStoredSelection
      ? storedConversationSelections[conversationScopeKey]
      : websiteSetup
        ? null
        : undefined;
    const restoredConversationId = resolveRestoredAriConversation(
      storedSelection,
      conversations.conversations,
      selectedBrandId,
    );
    chat.setConversationId(restoredConversationId);
    setRestoredConversationScope(conversationScopeKey);
  }, [
    chat.setConversationId,
    conversationScopeKey,
    conversationSelectionHydrated,
    conversations.conversations,
    conversations.isError,
    conversations.isLoading,
    restoredConversationScope,
    selectedBrandId,
    storedConversationSelections,
    websiteSetup,
  ]);
  const previousBrandId = React.useRef(selectedBrandId);
  const brandScopeStable = previousBrandId.current === selectedBrandId;
  // #4420 — wide desktop keeps past conversations open in a side pane beside
  // the chat (mockup ari-chat__conversation-drawer); phone and narrow web keep
  // the sheet. Setup, embedded and the website split keep their own layout.
  const historyPane = isWideDesktop && !setup && !embedded && !websiteSplit;

  React.useEffect(() => {
    if (previousBrandId.current === selectedBrandId) return;
    const leftBrandId = previousBrandId.current;
    previousBrandId.current = selectedBrandId;
    setDrawerOpen(false);
    setAttachmentSourceOpen(false);
    // #4389 AR-14 — keep what was typed for the brand we left; bring back
    // what was typed for this one.
    const leftDraft = draftTextRef.current;
    draftsByBrandRef.current = stashAriDraft(
      draftsByBrandRef.current,
      leftBrandId,
      leftDraft,
    );
    setDraftText(ariDraftFor(draftsByBrandRef.current, selectedBrandId));
    setDraftKeptFor(
      leftDraft.trim().length > 0 && leftBrandId !== null
        ? (brandNamesById[leftBrandId] ?? null)
        : null,
    );
    setLocalError(null);
    setRateLimitUntil(null);
    setSkipCard(null);
    setA3Notice(null);
    Keyboard.dismiss();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs on a brand change only; names are read at that moment.
  }, [currentBrand?.displayName, selectedBrandId]);
  // #4389 AR-13 — a confirmation is sent with the brand it is shown under.
  const confirm = useConfirmPendingAction(chat.conversationId, selectedBrandId);

  // #4389 A2 — the selected brand's setup card, from the server checklist.
  const setupChecklist = useBrandSetupChecklist(
    !setup && !websiteSplit ? selectedBrandId : null,
    { passive: true },
  );
  const setupData = setupChecklist.data;
  const markFreeOnly = useMarkBrandSetupFreeOnly(selectedBrandId);
  const seenIncompleteRef = useRef<Set<string>>(new Set());
  const [allSetShownFor, setAllSetShownFor] = useState<string | null>(null);
  React.useEffect(() => {
    if (selectedBrandId === null || setupData === undefined) return;
    if (!setupData.facts.complete) {
      seenIncompleteRef.current.add(selectedBrandId);
    } else if (seenIncompleteRef.current.has(selectedBrandId)) {
      // Complete collapses to "All set" once (AR-9).
      seenIncompleteRef.current.delete(selectedBrandId);
      setAllSetShownFor(selectedBrandId);
    }
  }, [selectedBrandId, setupData]);
  const openBrandSetup = (step?: "pay"): void => {
    if (selectedBrandId === null) {
      router.push("/brand/new" as never);
      return;
    }
    router.push(
      `/brand/${selectedBrandId}/setup${step ? `?step=${step}` : ""}` as never,
    );
  };

  // #4389 R-16 — switching while Ari is answering asks first. The answer
  // keeps writing to the old conversation on the server.
  const ariAnswering = chat.isSending || chat.activeTurn != null;
  // #4599 — the composer's Send ↔ Stop and hint follow the one live turn.
  const ariWorking = chat.isSending || chat.activeTurn?.stoppable === true;
  const stoppableTurnId =
    chat.activeTurn?.stoppable === true ? chat.activeTurn.clientTurnId : null;
  const handleBeforeBrandPick = (brand: Brand): boolean => {
    const decision = decideAriBrandSwitch({
      currentBrandId: selectedBrandId,
      nextBrandId: brand.id,
      answering: ariAnswering,
    });
    if (decision === "confirm") {
      setHeldBrandPick(brand);
      return false;
    }
    if (decision === "apply") {
      trackBrandSetup("ari_brand_switched", {
        brand_id: brand.id,
        while_streaming: false,
      });
    }
    return true;
  };
  const handleBrandPicked = (brand: Brand): void => {
    if (brand.id !== selectedBrandId) {
      setSwitchedToast(ARI_BRAND_BAR_COPY.switched(brand.displayName));
    }
  };

  // #4304 — Home's "Ask Ari to do something…" hands its text over in memory.
  // A request from Home is a new ask, so it opens a NEW conversation rather
  // than landing in whatever thread was open last. It waits until the last
  // thread has been restored (otherwise the restore would pull the old thread
  // back over the new one), then clears the selection — which is also saved,
  // so a later restore keeps the new chat. The text lands in the composer
  // once; sending stays the host's tap.
  const ariSeed = useAriSeedStore((state) => state.seed);
  const conversationRestored =
    conversationScopeKey !== null &&
    restoredConversationScope === conversationScopeKey;
  React.useEffect(() => {
    if (ariSeed === null || !conversationRestored) return;
    const seed = useAriSeedStore.getState().takeSeed();
    if (seed === null) return;
    chat.setConversationId(null);
    setDraftText(seed);
    requestAnimationFrame(() => composerInputRef.current?.focus());
  }, [ariSeed, chat.setConversationId, conversationRestored]);

  // #4304 — State A's opening words come back in State B's composer, so the
  // first draft is made from what the host already said.
  const firstRunPrefilledBrandRef = useRef<string | null>(null);
  const rememberedFirstRunText = rememberedFirstRun?.text ?? null;
  React.useEffect(() => {
    if (
      firstRunStage !== "empty_brand" ||
      selectedBrandId === null ||
      rememberedFirstRunText === null ||
      firstRunPrefilledBrandRef.current === selectedBrandId
    )
      return;
    firstRunPrefilledBrandRef.current = selectedBrandId;
    setDraftText(rememberedFirstRunText);
  }, [firstRunStage, rememberedFirstRunText, selectedBrandId]);

  const disclosureNeeded =
    !disclosureDismissed &&
    !prefs.isLoading &&
    prefs.profile?.ai_disclosure_acknowledged_at == null;

  const handleAcceptDisclosure = (): void => {
    // Dismiss immediately (Bug #6) — the sheet must close on tap regardless of
    // network latency. Persist in the background; if it fails, surface the error
    // via the existing toast so the consent silently-lost case is visible rather
    // than swallowed (the old `.catch(() => undefined)` hid every failure).
    setDisclosureDismissed(true);
    prefs.acknowledge().catch((err: unknown) => {
      // Keep the typed failure boundary explicit for diagnostics while the
      // host-facing message remains stable and does not expose raw exceptions.
      void err;
      setLocalError(
        "Couldn't save your preference — it'll ask again next time.",
      );
    });
  };

  const handleSend = (
    text: string,
    firstRunHint?: AriFirstRunHint | null,
  ): boolean => {
    if (!online) {
      setLocalError("You’re offline. Reconnect to send.");
      return false;
    }
    if (rateLimitUntil !== null && rateLimitUntil > Date.now()) return false;
    const selectedFiles = attachments.consumeReady();
    if (selectedFiles === null) return false;
    if (!text.trim() && selectedFiles.length === 0) return false;
    // #4389 AR-3 — bank, card and ID numbers never leave the phone.
    const safe = redactSensitiveDigits(text);
    text = safe.text;
    setSensitiveHidden(safe.redacted);
    if (
      selectedBrandId !== null &&
      setupData !== undefined &&
      !setupData.facts.complete &&
      setupData.facts.freeOnlyAt === null &&
      wantsToSkipPayments(text)
    ) {
      setSkipCard("ask");
    }
    // Composer ownership transfers to one local row in this synchronous event.
    setDraftText("");
    setDraftKeptFor(null);
    setAllSetShownFor(null);
    setLocalError(null);
    // #4304 — while first-run is locked every turn carries the stage and what
    // the host said they host, so Ari sets up the brand first and then offers
    // the matching draft. Context only: the message stays the owner's words.
    const hint: AriFirstRunHint | null =
      firstRunHint !== undefined
        ? firstRunHint
        : firstRunStage !== null
          ? { stage: firstRunStage, intent: rememberedFirstRun?.intent ?? null }
          : null;
    if (
      firstRunStage === "no_brand" &&
      firstRunUserId !== null &&
      firstRunHint === undefined
    ) {
      // The host's own opening words ("make me a rooftop party") are kept for
      // the first draft once the brand exists. Only the opening message: a
      // later reply is the brand's name, not the idea.
      if (noMessages && text.trim() && !rememberedFirstRun?.text) {
        rememberFirstRunIntent(firstRunUserId, {
          intent: rememberedFirstRun?.intent ?? null,
          text: text.trim(),
        });
      }
    }
    if (firstRunStage === "empty_brand" && firstRunUserId !== null) {
      // State B's first message carries the remembered intent; it is spent.
      clearFirstRunIntent(firstRunUserId);
    }
    void chat
      .sendMessage(text, selectedFiles, { firstRun: hint })
      .then((result) => {
        if (result.kind === "error") {
          // P2-2: a stop the person asked for is represented only by its row or
          // callout — never an error toast or a non-fatal report.
          if (
            result.code === "TURN_STOPPED" ||
            result.code === "STOP_BEFORE_ACCEPTANCE"
          )
            return;
          if (
            [
              "BRAND_CONTEXT_REQUIRED",
              "BRAND_ACCESS_DENIED",
              "CONVERSATION_BRAND_MISMATCH",
              "LEGACY_CONVERSATION_UNSCOPED",
              "TENANT_SCOPE_UNAVAILABLE",
              "UNAUTHORIZED",
            ].includes(result.code)
          ) {
          } else if (result.code === "RATE_LIMITED") {
            const parsedUntil = result.cooldown_until
              ? Date.parse(result.cooldown_until)
              : Number.NaN;
            const fallbackMs =
              Math.max(1, result.retry_after_seconds ?? 5) * 1000;
            setRateLimitUntil(
              Number.isFinite(parsedUntil) && parsedUntil > Date.now()
                ? parsedUntil
                : Date.now() + fallbackMs,
            );
            setCooldownNow(Date.now());
          } else {
            // #3184 — every code has honest copy in ariChatErrorCopy; "check your
            // connection" is shown only for TRANSPORT_UNAVAILABLE, a request that
            // never reached Mingla. A refusal is never blamed on the network.
            // #3186 — the generic fallback used to swallow this class entirely: the
            // user saw a toast, nothing reached Sentry, and a total outage looked
            // like flaky wifi. Anything we have no copy for is by definition a code
            // we did not anticipate, which is precisely what must be reported.
            if (shouldReportAriChatError(result.code)) {
              // Loaded LAZILY, on purpose. A module-scope import of the diagnostics
              // barrel pulls @sentry/react-native's ESM build into every render
              // suite that imports this screen, and the #1890 jest config does not
              // transform it — that broke `issue_1890_ari_composer_clearance` in CI
              // on this PR's first push. Telemetry must never decide whether a
              // screen can be tested, and `reportNonFatal` is already throw-proof,
              // so a failure here cannot reach the chat either.
              void (async () => {
                try {
                  const { reportNonFatal } =
                    await import("../../diagnostics/reportNonFatal");
                  reportNonFatal(
                    "ari_chat",
                    new Error(`ari_chat_unmapped_error:${result.code}`),
                    { ari_error_code: result.code },
                  );
                } catch {
                  // Reporting a fault must never become one.
                }
              })();
            }
            // The failed user turn already owns the same safe copy and its
            // Retry/Edit/Discard controls. Keep the explanation on that row;
            // a second global toast obscures the thread and repeats the error.
          }
          return;
        }
        if (result.kind === "text" && result.handoff_route)
          router.push(result.handoff_route as never);
      })
      .catch((error: unknown) => {
        // #3184 — the screen owns no connection sentence. A throw here has no
        // registry code (the transport layer already returns TRANSPORT_UNAVAILABLE
        // as a result when the request never reached Mingla), so show the
        // module's internal-failure copy instead of blaming the network.
        setLocalError(ariChatErrorCopy("EDGE_ERROR"));
      });
    return true;
  };

  // #4339 §5 — "Prompt your website into existence". A visitor who typed a
  // description on usemingla.com arrives here as /ari?draft=<id> after sign-in
  // or sign-up. Once the account, the AI disclosure, the brand list and the
  // brand's last conversation have settled, the draft is claimed once and its
  // description is sent as the host's first message in a NEW conversation, so
  // Ari starts the website build straight away (with no brand, Ari's website
  // rules make creating the brand part zero). A missing, expired or claimed
  // draft opens Ari normally. The id is dropped from the address afterwards.
  const sitePromptDraftId =
    setup === undefined && !websiteSplit
      ? parseSitePromptDraftId(sitesParams.draft)
      : null;
  const brandCount = brands.data?.length ?? 0;
  const sitePromptReady =
    sitePromptDraftId !== null &&
    accountId !== null &&
    online &&
    !prefs.isLoading &&
    !disclosureNeeded &&
    brands.isSuccess &&
    (brandCount === 0 || (selectedBrandId !== null && conversationRestored));
  // #4572 item 16 (Seth) — the keyboard goes away by tap-outside, swipe-down
  // AND Send. Only the composer's own Send dismisses it (programmatic sends —
  // a claimed draft, a chip — never touch the keyboard), only once the turn
  // was accepted, and only on native (web has no soft keyboard). Dismissing
  // blurs the field, so its onBlur lowers the no-Done-bar flag as usual.
  const handleComposerSend = (text: string): boolean => {
    const accepted = handleSend(text);
    if (accepted && Platform.OS !== "web") Keyboard.dismiss();
    return accepted;
  };
  const handleSendRef = useRef(handleSend);
  handleSendRef.current = handleSend;
  useSitePromptDraftHandoff({
    draftId: sitePromptDraftId,
    ready: sitePromptReady,
    onMessage: (message) => {
      chat.setConversationId(null);
      // No brand yet: the request also rides across brand creation (below).
      if (brandCount === 0) carrySitePromptMessage(message);
      // A send that cannot go now (rate limit) keeps the words in the composer.
      if (!handleSendRef.current(message)) setDraftText(message);
    },
    onSettled: () => router.setParams({ draft: undefined } as never),
  });
  // The brand Ari just created is selected and its own conversation restored
  // (State B): send the carried website request there once, so the build
  // continues without the host retyping or re-sending it.
  React.useEffect(() => {
    if (
      firstRunStage !== "empty_brand" ||
      selectedBrandId === null ||
      !conversationRestored ||
      rememberedFirstRunText === null ||
      !takeCarriedSitePromptMessage(rememberedFirstRunText)
    )
      return;
    firstRunPrefilledBrandRef.current = selectedBrandId;
    chat.setConversationId(null);
    if (!handleSendRef.current(rememberedFirstRunText))
      setDraftText(rememberedFirstRunText);
  }, [
    chat.setConversationId,
    conversationRestored,
    firstRunStage,
    rememberedFirstRunText,
    selectedBrandId,
  ]);

  // #4304 — a State B greeting chip is sent as the host's own message, with the
  // chip's intent as context. (#4572: State A has no pills any more; what the
  // host runs is still remembered from the words they type in the composer.)
  const handleFirstRunChip = (chip: FirstRunChip): void => {
    if (firstRunStage === null) return;
    handleSend(chip.label, { stage: firstRunStage, intent: chip.id });
  };

  // #4764 — "Set it up myself": the manual path, never an Ari message. It
  // opens the same creator the Create tab opens (the (tabs) shell mounts the
  // sheet on /ari) and does not clear the remembered intent.
  const handleFirstRunManual = (): void => {
    if (firstRunCreateTarget(firstRunContext.stage) === "brand_wizard") {
      router.push(FIRST_RUN_BRAND_WIZARD_ROUTE as never);
      return;
    }
    useHubCreatorStore.getState().open();
  };

  const handleChoice = async (
    submission: AgentChoiceSubmissionV2,
    label: string,
  ): Promise<void> => {
    if (!online) {
      setLocalError("You're offline. Reconnect to continue this plan.");
      return;
    }
    const result = await chat.sendChoice(submission, label);
    if (result.kind === "error") {
      setLocalError(
        result.code === "CHOICE_STALE"
          ? "That choice is no longer active. Ari refreshed the current step."
          : ariChatErrorCopy(result.code),
      );
    } else if (result.kind === "text" && result.handoff_route) {
      router.push(result.handoff_route as never);
    }
  };

  // #3355 P3 — a flow card answer travels as a structured, bound answer.
  // When the card opens a Host page (a handoff), coming back to this screen
  // asks the server to re-check (flow_resume), never sends a message.
  const flowHandoffOpenRef = React.useRef(false);
  const handleFlowAnswer = async (
    answer: AriFlowAnswer,
    label: string,
  ): Promise<void> => {
    if (!online) {
      setLocalError("You're offline — I'll pick up here when you're back.");
      return;
    }
    const result = await chat.sendFlowAnswer(answer, label);
    if (result.kind === "error") {
      setLocalError(ariChatErrorCopy(result.code));
    } else if (result.kind === "question_stale") {
      setLocalError(
        result.taken_over_text ??
          "That question was replaced by a newer one, so nothing changed.",
      );
    } else if (result.kind === "text" && result.handoff_route) {
      flowHandoffOpenRef.current = true;
      openSetupRoute(result.handoff_route);
    }
  };
  // #2830 — beside the form, a card that opens Brand details or the plan is a
  // step on this same screen; a creator keeps its way back.
  const openSetupRoute = (route: string): void => {
    if (setup) {
      const handoff = setupHandoff(
        route,
        setup.brandId,
        chat.flowState?.current_field_key,
      );
      if (handoff) {
        const step = handoff.step;
        flowHandoffOpenRef.current = false;
        setup.onOpenStep(step);
        if (handoff.field) setup.onFocusField?.(handoff.field);
        void chat.resumeFlow("handoff_return");
        return;
      }
      if (/^\/(trip|event|experience)\/create\b/.test(route)) {
        router.push(
          withReturnTo(
            route,
            // Ari was open: the way back reopens it (?ari=1).
            `/brand/${setup.brandId}/website/setup?step=first_offering&ari=1`,
          ) as never,
        );
        return;
      }
    }
    router.push(route as never);
  };
  // #2830 P4 — a card button that opens a Host page is a route, not an
  // answer: it posts nothing in the owner's name. Coming back re-checks.
  const handleFlowRoute = (route: string): void => {
    flowHandoffOpenRef.current = true;
    if (setup) {
      openSetupRoute(route);
      return;
    }
    // #3355 bug 18 — Brand Edit returns here after a save, even when it has no
    // back history (a direct web load used to land the owner on Account).
    router.push(
      (isBrandEditRoute(route)
        ? withReturnTo(
            route,
            ariReturnPath({
              brandId: sitesBrandId,
              sitesIntent,
              setupPart,
            }),
          )
        : route) as never,
    );
  };
  useFocusEffectSafe(
    React.useCallback(() => {
      if (!flowHandoffOpenRef.current) return;
      flowHandoffOpenRef.current = false;
      void chat.resumeFlow("handoff_return");
    }, [chat.resumeFlow]),
  );

  const handleConfirm = async (
    editedArgs?: Record<string, unknown>,
    // ORCH-1103 Q7 — when the create commit is fired ONLY to obtain a brandId
    // for the cover picker (create-row-first / attach-second), the proposal card
    // must stay mounted so it can host the picker and transition to the receipt
    // itself. In that case we DON'T clear the pending action here; the card
    // clears it via onAttachDone once the cover attach finishes.
    keepPending?: boolean,
    batchIndexes?: number[],
  ): Promise<ConfirmOutcome> => {
    if (!chat.pendingAction) return { ok: false };
    setLocalError(null);
    setA3Notice(null);
    const proposal = chat.pendingAction;
    // D-1: watch the proposal's own turn; its callout appears only once
    // approved_action_started arrives and clears when this confirm resolves.
    chat.beginConfirmedActivity(chat.pendingAction.pending_action_id);
    try {
      let result: Awaited<ReturnType<typeof confirm.confirm>>;
      try {
        result = await confirm.confirm(
          chat.pendingAction.pending_action_id,
          editedArgs,
          websiteSetup ? "website_setup" : undefined,
          batchIndexes,
        );
      } catch {
        const message = ariChatErrorCopy("EDGE_ERROR");
        try {
          const canonical = await chat.refreshMessages();
          if (
            canonical.some((row) =>
              isAriFailureMessageForPending(row, proposal.pending_action_id),
            )
          ) {
            chat.clearPendingAction();
            void chat.resumeFlow("resume");
            return { ok: false, terminal: "resolved" };
          }
        } catch {
          // The local copy below is the fallback when canonical history cannot load.
        }
        setLocalError(message);
        return { ok: false, error: message };
      }
      // #2830 (D-3) — a timed-out approval saved nothing. Say so, and never
      // fall through to the success path (an older server's 200
      // `expired_regenerate` used to clear the card as if it had worked).
      if (isAriProposalExpired(result)) {
        const message = ARI_PROPOSAL_EXPIRED_COPY;
        const expiredCard = a3NoticeFor({
          toolName: proposal.tool_name,
          args: proposal.tool_args,
          code: null,
          expired: true,
        });
        if (expiredCard !== null) setA3Notice(expiredCard);
        else setLocalError(message);
        chat.clearPendingAction();
        // #3355 P3: the server knows the current step; ask it, don't guess.
        void chat.resumeFlow("resume");
        return { ok: false, error: message, terminal: "expired" };
      }
      if (result.kind === "error") {
        // ORCH-1103 REWORK 3 — guard the already-executed / expired / raced case.
        // If the pending action is no longer "pending" the edge fn returns
        // WRONG_STATE ("Cannot confirm — current status: executed" / "…cancelled"
        // / "…expired") or a race ("already handled"). A normal tap must NOT raise
        // the alarming red error toast for an action that was simply already
        // resolved — it's a no-op: silently clear the now-stale card. (The primary
        // fix removes the re-confirm affordance entirely; this is the belt for any
        // other path that lands on a non-pending action.)
        // #2830 — a teammate took this setup over: say why, never quietly clear.
        if (result.code === "FLOW_TAKEN_OVER") {
          // The registry sentence with the teammate's name; never raw server text.
          const words = flowTakenOverCopy(result.message);
          setLocalError(words);
          chat.clearPendingAction();
          return { ok: false, error: words, terminal: "resolved" };
        }
        if (isAlreadyResolvedError(result.message)) {
          chat.clearPendingAction();
          return { ok: false, terminal: "resolved" };
        }
        // #4389 AR-13 — the card belongs to the brand it was made for.
        if (result.code === "BRAND_MISMATCH") {
          setLocalError(ARI_SETUP_COPY.brandMismatch);
          return { ok: false, error: ARI_SETUP_COPY.brandMismatch };
        }
        const duplicate = a3NoticeFor({
          toolName: proposal.tool_name,
          args: proposal.tool_args,
          code: result.code,
          message: result.message,
          expired: false,
          brandNamesById,
        });
        if (duplicate !== null) {
          setA3Notice(duplicate);
          chat.clearPendingAction();
          return { ok: false, terminal: "resolved" };
        }
        const message = ariChatErrorCopy(result.code);
        try {
          const canonical = await chat.refreshMessages();
          if (
            canonical.some((row) =>
              isAriFailureMessageForPending(row, proposal.pending_action_id),
            )
          ) {
            chat.clearPendingAction();
            void chat.resumeFlow("resume");
            return { ok: false, terminal: "resolved" };
          }
        } catch {
          // The local copy below is the fallback when the durable row cannot load.
        }
        setLocalError(message);
        // #3355 P7: a refused write inside a flow comes back with the step
        // re-presented (the server saved it); read it so the chat never
        // dead-ends on "That didn't go through".
        void chat.resumeFlow("resume");
        return { ok: false, error: message };
      }
      if (result.kind === "proposal_replaced") {
        chat.clearPendingAction();
        return { ok: false };
      }
      // ORCH-1103 — surface the freshly-created/updated brand id to the proposal
      // card so the Q7 create-row-first / attach-second cover flow can re-target
      // the picker to a real brandId. The executed result shape is
      // { brand: { id, ... } } for create_brand / update_brand.
      let brandId: string | undefined;
      if (result.kind === "executed") {
        const r = result.result as
          { brand?: { id?: string } } | null | undefined;
        if (typeof r?.brand?.id === "string") brandId = r.brand.id;
      }
      if (!keepPending) chat.clearPendingAction();
      // #3355 P3 (I-ARI-NO-CLIENT-AUTHORED-CONTINUATION): the confirm response
      // carries the next step, already saved by the server as Ari's message.
      // This screen never sends a message on the owner's behalf.
      if (result.kind === "executed") {
        chat.applyFlowState(result.flow_state);
      }
      return { ok: true, brandId };
    } finally {
      chat.finishConfirmedActivity();
    }
  };

  const handleCancelProposal = async (): Promise<void> => {
    if (!chat.pendingAction) return;
    setLocalError(null);
    try {
      const result = await confirm.cancel(chat.pendingAction.pending_action_id);
      if (result.kind === "error") {
        setLocalError(ariChatErrorCopy(result.code));
        return;
      }
      chat.clearPendingAction();
    } catch {
      setLocalError("Couldn't cancel — try again.");
    }
  };

  const handleSelectConversation = (id: string | null): void => {
    chat.setConversationId(id);
    chat.clearPendingAction();
  };

  const displayError = localError ?? chat.errorMessage;
  const conversationSelectionReady =
    conversationScopeKey === null ||
    restoredConversationScope === conversationScopeKey;
  // #4420 (device round 2): the thread-open state never spins forever. A
  // failed conversation list (it never restores) or a load that outlasts
  // ARI_THREAD_OPEN_TIMEOUT_MS shows an error with Try again (Constitution 3).
  const threadOpening =
    !conversationSelectionReady ||
    Boolean(chat.conversationId && chat.isLoadingMessages);
  const [threadRetryKey, setThreadRetryKey] = React.useState(0);
  const threadStalled = useStalled(
    threadOpening,
    ARI_THREAD_OPEN_TIMEOUT_MS,
    threadRetryKey,
  );
  const threadOpenFailed =
    threadOpening &&
    (threadStalled || (!conversationSelectionReady && conversations.isError));
  const retryThreadOpen = (): void => {
    setThreadRetryKey((key) => key + 1);
    void conversations.refetch();
    if (chat.conversationId) {
      void queryClient.refetchQueries({
        queryKey: agentQueryKeys.messages(chat.conversationId),
      });
    }
  };
  const noMessages =
    conversationSelectionReady &&
    chat.messages.length === 0 &&
    chat.conversationId == null;

  /*
   * #2830 — entering Website setup is itself the request for the first audit.
   * It runs once per mounted setup entry, after the correct brand and existing
   * conversation are restored, so Ari's first answer is the rundown rather
   * than a generic greeting. The server plan remains the authority: this
   * message tells Ari to read it and expressly forbids draft creation.
   */
  React.useEffect(() => {
    if (
      !websiteSetup ||
      typeof sitesBrandId !== "string" ||
      sitesBrandId !== selectedBrandId ||
      !conversationSelectionReady ||
      chat.isLoadingMessages ||
      chat.isSending ||
      chat.pendingAction ||
      disclosureNeeded ||
      !online
    )
      return;
    // #2830 — claimed at module scope so a remount cannot re-send it, once
    // per brand (a move to another part is not a new start), and never over
    // a live run of this person's: that run's chat is opened and resumed.
    const auditKey = websiteSetupKickoffKey({
      brandId: sitesBrandId,
      part: setupPart ?? null,
      runKnown: setup?.runKnown !== false,
      liveRunConversationId: setup?.conversationId ?? null,
    });
    if (auditKey === null) return;
    if (!claimWebsiteSetupAutoAudit(auditKey)) return;
    // #2830 P4 — a structured request, never a scripted message in the
    // owner's name: the bubble reads "Set up my Website", the server builds
    // the instruction, and the flow engine re-presents the current step.
    // The audit key stays claimed even when the send fails. Clearing it would
    // re-arm this effect as soon as isSending flips back, re-sending on every
    // failure (a rate limit then sustains itself forever). A failed start is
    // retried by the owner from the failed message's Retry, never by a loop.
    void chat
      .startWebsiteSetup(setupPart ?? null)
      .then((result) => {
        if (result.kind === "error") {
          setLocalError(
            "Ari couldn’t start the Website audit. Use Retry on the message when you’re ready.",
          );
        }
      })
      .catch(() => {
        setLocalError("Ari couldn’t start the Website audit. Try again.");
      });
  }, [
    chat.isLoadingMessages,
    chat.isSending,
    chat.pendingAction,
    chat.startWebsiteSetup,
    conversationSelectionReady,
    disclosureNeeded,
    online,
    selectedBrandId,
    setup?.conversationId,
    setup?.runKnown,
    setupPart,
    sitesBrandId,
    websiteSetup,
  ]);
  // #2830 — the run's own chat, wherever it was started. Removes the
  // second-device dead end ("You already have Website setup open…").
  const setupConversationId = setup?.conversationId ?? null;
  React.useEffect(() => {
    if (setupConversationId && setupConversationId !== chat.conversationId) {
      chat.setConversationId(setupConversationId);
    }
    // Only when the run's chat changes: the owner's own moves stay theirs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [setupConversationId]);
  // #2830 — each answer shows up in the field beside the chat, without a wait.
  const setupBrand = setup?.brandId ?? null;
  const flowArtefactId = chat.flowState?.current_artefact_id ?? null;
  const pendingId = chat.pendingAction?.pending_action_id ?? null;
  React.useEffect(() => {
    if (!setupBrand) return;
    void queryClient.invalidateQueries({
      queryKey: brandSiteKeys.plan(setupBrand),
    });
  }, [flowArtefactId, pendingId, queryClient, setupBrand]);
  const onFlowField = setup?.onFlowField;
  const flowFieldKey = chat.flowState?.current_field_key ?? null;
  React.useEffect(() => {
    onFlowField?.(flowFieldKey);
  }, [flowFieldKey, onFlowField]);
  const onFlowStep = setup?.onFlowStep;
  const flowStepKey = chat.flowState?.current_step_key ?? null;
  React.useEffect(() => {
    onFlowStep?.(flowStepKey);
  }, [flowStepKey, onFlowStep]);
  const activeConversation = conversations.conversations.find(
    (item) => item.id === chat.conversationId,
  );
  const legacyReadOnly =
    !!selectedBrandId && activeConversation?.brand_id === null;
  const brandSelectionRequired =
    !selectedBrandId && (brands.data?.length ?? 0) > 0;
  const brandName = currentBrand?.displayName ?? "selected brand";
  // #3429 REWORK-2 R-2 — the empty state is an absolute overlay whose bottom
  // padding is deliberately keyboard-independent (that is what stops the orb
  // jumping when the keyboard opens). The composer, however, DOES rise by the
  // keyboard height, so with the keyboard up it was drawing straight over the
  // first-run copy — on an iPhone SE the body sentence was cut mid-word.
  //
  // This is how far the composer's top edge rises above its resting position.
  // It is applied as a bottom margin on the hero's VISIBLE REGION only, never
  // to the hero's own box, so:
  //   - the visible region's bottom edge is clamped to the composer's top
  //     edge, so the two rectangles can never intersect;
  //   - the content box keeps the hero box's full resting height, so the orb
  //     and headline stay exactly where they were (no jump).
  //
  // #3429 REWORK-4 N-1 — what the clamp excludes is TRIMMED, not scrollable.
  // An earlier version of this comment promised the excluded content "stays
  // reachable by scrolling"; it never was. The box below is deliberately not a
  // ScrollView (see there), so nothing scrolls and no gesture brings trimmed
  // content back — only dismissing the keyboard does. Because trimming is
  // real, WHAT gets trimmed matters, and that is decided inside EmptyState:
  // the clamp is handed to it through AriEmptyStateLayoutContext so complete
  // rows and orb sizes step down rather than rendering clipped fragments.
  // Web has no soft keyboard, so this is 0 there and nothing changes.
  const composerRestingOccupiedPx =
    Math.max(insets.bottom, space[4]) + BOTTOM_NAV_CLEARANCE_PX;
  const composerRisePx = composerRiseFor(
    keyboardHeight,
    composerRestingOccupiedPx,
  );
  const emptyHeroComposerClamp = Math.max(0, composerRisePx + space[2]);
  // #3429 REWORK-4 N-1 — the hero's drop order is EmptyState's to enforce, and
  // this is the only number it needs from the screen.
  const emptyStateLayout = React.useMemo(
    () => ({ viewportBottomClampPx: emptyHeroComposerClamp }),
    [emptyHeroComposerClamp],
  );
  const rateLimited = rateLimitUntil !== null && rateLimitUntil > cooldownNow;
  const cooldownSeconds = rateLimited
    ? Math.max(1, Math.ceil((rateLimitUntil - cooldownNow) / 1000))
    : 0;

  React.useEffect(() => {
    if (!rateLimited) {
      if (rateLimitUntil !== null) setRateLimitUntil(null);
      return;
    }
    const timer = setInterval(() => setCooldownNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [rateLimitUntil, rateLimited]);
  const recovery: Recovery | null =
    legacyReadOnly || chat.errorCode === "LEGACY_CONVERSATION_UNSCOPED"
      ? {
          code: "LEGACY_CONVERSATION_UNSCOPED",
          title: "This older chat is read-only",
          body: "It was not saved to a brand, so Ari cannot safely continue it.",
          action: `Start a new chat for ${brandName}`,
        }
      : chat.errorCode === "BRAND_ACCESS_DENIED"
        ? {
            code: chat.errorCode,
            title: "You no longer have access to this brand",
            body: "Choose a brand you can access to start a new chat.",
            action: "Choose a brand",
          }
        : chat.errorCode === "CONVERSATION_BRAND_MISMATCH"
          ? {
              code: chat.errorCode,
              title: "This chat belongs to another brand",
              body: "Ari will not move a conversation between brands.",
              action: `Start a new chat for ${brandName}`,
            }
          : chat.errorCode === "TENANT_SCOPE_UNAVAILABLE"
            ? {
                code: chat.errorCode,
                title: "Ari cannot verify your brand right now",
                body: "Nothing was sent. Try again in a moment.",
                action: "Try again",
              }
            : chat.errorCode === "UNAUTHORIZED"
              ? {
                  code: chat.errorCode,
                  title: "Your session expired",
                  body: "Sign in again to keep chatting with Ari.",
                  action: "Sign in",
                }
              : brandSelectionRequired ||
                  chat.errorCode === "BRAND_CONTEXT_REQUIRED"
                ? {
                    code: "BRAND_CONTEXT_REQUIRED",
                    title: "Choose a brand to chat with Ari",
                    body: "Ari keeps each conversation tied to one brand.",
                    action: "Choose a brand",
                  }
                : null;

  React.useEffect(() => {
    if (recovery)
      AccessibilityInfo.announceForAccessibility(
        `${recovery.title}. ${recovery.body}`,
      );
  }, [recovery?.code]);

  const handleRecovery = (): void => {
    if (recovery?.code === "TENANT_SCOPE_UNAVAILABLE") {
      void chat.retryTenantRecovery().catch(() => {
        setLocalError("Ari couldn’t retry that message.");
      });
    } else if (recovery?.code === "UNAUTHORIZED") {
      router.replace("/" as never);
    } else if (
      recovery?.code === "BRAND_CONTEXT_REQUIRED" ||
      recovery?.code === "BRAND_ACCESS_DENIED"
    ) {
      setBrandSwitcherOpen(true);
    } else {
      chat.setConversationId(null);
      chat.clearErrorMessage();
    }
  };

  // #4304 — the composer is drawn either at the bottom (every surface) or,
  // for a first-run host on wide desktop, centred under the greeting.
  const noBrandStage = firstRunStage === "no_brand";
  const emptyBrandCopy =
    firstRunStage === "empty_brand"
      ? firstRunGreeting({
          brandName: currentBrand?.displayName ?? null,
          remembered: rememberedFirstRun?.intent ?? null,
          // #4389 — never "set up" unless brand_setup is complete.
          setupComplete: setupData?.facts.complete === true,
          canCreate: firstRunContext.canCreate,
        })
      : null;
  const firstRunCentred =
    (emptyBrandCopy !== null || noBrandStage) && noMessages && isWideDesktop;
  const firstRunChipsDisabled =
    chat.isSending || rateLimited || !online || !conversationSelectionReady;
  // #4389 A1 — the first-landing setup card: works with no AI call (AR-1).
  const firstRunSetupCard = noBrandStage ? (
    <AriSetupCard
      brandName={null}
      layout={noBrandSetupCardLayout({
        isWideDesktop,
        isWeb: Platform.OS === "web",
        paneWidth: ariPaneWidth,
      })}
      doneCount={0}
      onSetUp={() => router.push("/brand/new" as never)}
      onWithAri={
        firstRunChipsDisabled
          ? undefined
          : () =>
              handleSend(ARI_SETUP_COPY.a1.withAriMessage, {
                stage: "no_brand",
                intent: "brand",
              })
      }
    />
  ) : null;
  const composerBlock = recovery ? (
    <RecoveryPanel recovery={recovery} onAction={handleRecovery} />
  ) : (
    <ComposerColumn
      onLayout={(event) => {
        const next = Math.round(event.nativeEvent.layout.height);
        setComposerContentHeight((previous) =>
          previous === next ? previous : next,
        );
      }}
      above={<>
      {sensitiveHidden ? (
        <AriSensitiveNotice
          onOpen={() => {
            setSensitiveHidden(false);
            openBrandSetup("pay");
          }}
        />
      ) : null}
      {a3Notice !== null ? (
        <AriCreateBrandNotice
          notice={a3Notice}
          onContinue={() => {
            const id = a3Notice.kind === "duplicate" ? a3Notice.brandId : null;
            setA3Notice(null);
            router.push(
              (id !== null ? `/brand/${id}/setup` : "/brand/new") as never,
            );
          }}
          onCreateNew={() => {
            // /brand/new shows N1 first when a draft exists.
            setA3Notice(null);
            router.push("/brand/new" as never);
          }}
        />
      ) : null}
      {skipCard !== null && selectedBrandId !== null ? (
        <AriSkipPaymentsCard
          platform={
            Platform.OS === "ios"
              ? "ios"
              : Platform.OS === "android"
                ? "android"
                : "web"
          }
          state={skipCard}
          onBankNow={() => {
            setSkipCard(null);
            openBrandSetup("pay");
          }}
          onFreeOnly={() => {
            setSkipCard("saving");
            markFreeOnly.mutate(undefined, {
              onSuccess: () => setSkipCard("saved"),
              onError: (error) => {
                console.warn("[ari] free events only failed", error);
                setSkipCard("error");
              },
            });
          }}
        />
      ) : null}
      {firstRunStage !== "no_brand" &&
      selectedBrandId !== null &&
      !setup &&
      !websiteSplit ? (
        allSetShownFor === selectedBrandId ? (
          <AriSetupCard
            brandName={brandName}
            doneCount={4}
            state="complete"
            onSetUp={() => openBrandSetup()}
          />
        ) : setupChecklist.isError ? (
          <AriSetupCard
            brandName={brandName}
            doneCount={0}
            state="error"
            onSetUp={() => openBrandSetup()}
            onRetry={() => void setupChecklist.refetch()}
          />
        ) : setupData !== undefined &&
          !setupData.facts.complete &&
          setupData.facts.freeOnlyAt === null ? (
          <AriSetupCard
            brandName={brandName}
            doneCount={setupData.doneCount}
            waitingFor={setupData.facts.waitingFor}
            onSetUp={() => openBrandSetup()}
          />
        ) : null
      ) : null}
      {draftKeptFor !== null ? (
        <Text style={styles.draftKept} testID="ari-draft-kept">
          {ARI_BRAND_BAR_COPY.draftKept(draftKeptFor)}
        </Text>
      ) : null}
      {!online ? (
        <RecoveryPanel
          recovery={{
            code: "OFFLINE",
            title: "You’re offline",
            body: "Reconnect to send.",
          }}
          onAction={() => undefined}
        />
      ) : null}
      {rateLimited ? (
        <RecoveryPanel
          recovery={{
            code: "RATE_LIMITED",
            title: "You have reached today’s chat limit",
            body: `Sending is paused. Try again in ${cooldownSeconds} ${cooldownSeconds === 1 ? "second" : "seconds"}.`,
          }}
          onAction={() => undefined}
        />
      ) : null}
      {attachments.errorMessage ? (
        <View style={styles.attachmentError} accessibilityRole="alert">
          <Text style={styles.attachmentErrorText}>
            {attachments.errorMessage}
          </Text>
          {attachments.photoPermissionRecovery ? (
            <View style={styles.attachmentRecoveryActions}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Choose documents instead"
                onPress={() => void attachments.addFiles("documents")}
                style={styles.attachmentRecoveryAction}
              >
                <Text style={styles.attachmentRecoveryActionText}>
                  Choose documents
                </Text>
              </Pressable>
              {attachments.photoPermissionRecovery.canOpenSettings ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Open photo permissions in Settings"
                  onPress={() => void attachments.openPhotoPermissionSettings()}
                  style={styles.attachmentRecoveryAction}
                >
                  <Text style={styles.attachmentRecoveryActionText}>
                    Open Settings
                  </Text>
                </Pressable>
              ) : null}
            </View>
          ) : null}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Dismiss attachment message"
            onPress={attachments.clearError}
            style={styles.attachmentErrorDismiss}
          >
            <Text style={styles.attachmentErrorDismissText}>Dismiss</Text>
          </Pressable>
        </View>
      ) : null}
      <AriAttachmentTray
        attachments={attachments.attachments}
        onRemove={attachments.removeAttachment}
        onRetry={(localId) => void attachments.retryAttachment(localId)}
        onRemoveAll={attachments.removeAll}
      />
      {ariWorking ? (
        <Text style={styles.composerHelper} accessibilityLiveRegion="polite">
          {ARI_TURN_COPY.composerHint}
        </Text>
      ) : null}
      </>}
    >
      <InputBar
        onSend={handleComposerSend}
        value={draftText}
        onChangeText={setDraftText}
        inputRef={composerInputRef}
        hasReadyAttachments={
          attachments.attachments.length > 0 && attachments.allReady
        }
        disabled={brands.isLoading || !conversationSelectionReady}
        sendDisabled={
          chat.isSending || rateLimited || !online || !attachments.allReady
        }
        // #4599 — the field stays editable while Ari works; Send becomes
        // Stop. A second send waits for the active turn (the hook's
        // dispatch gate), so the typed text is simply kept.
        working={ariWorking}
        onStop={
          stoppableTurnId
            ? () => void chat.stopTurn(stoppableTurnId)
            : undefined
        }
        attachDisabled={!online || !attachments.canAttachMore}
        placeholder={
          !conversationSelectionReady
            ? "Restoring your chat…"
            : !online
              ? "Reconnect to continue…"
              : brands.isLoading
                ? "Checking brand access…"
                : rateLimited
                  ? "Sending paused…"
                  : noBrandStage && noMessages
                    ? NO_BRAND_PLACEHOLDER
                    : emptyBrandCopy !== null && noMessages
                      ? emptyBrandCopy.placeholder
                      : "Ask Ari…"
        }
        onFocus={() => {
          setDoneBarSuppressed(true);
          // #4572 retest P1-1 — re-measure before the keyboard rises:
          // the host's own onLayout does not fire when something
          // ABOVE its parent moves it on screen.
          measureComposerHost();
        }}
        onBlur={() => setDoneBarSuppressed(false)}
        onAttach={() => {
          if (Platform.OS === "web") void attachments.addFiles("all");
          else setAttachmentSourceOpen(true);
        }}
      />
    </ComposerColumn>
  );

  if (legacySetupRoute) {
    return (
      <Redirect
        href={
          `/brand/${encodeURIComponent(routeBrandId as string)}/website/setup?ari=1${routeSetupPart ? `&step=${encodeURIComponent(routeSetupPart)}` : ""}` as never
        }
      />
    );
  }

  // #4599 — the Ari screen provides its theme to every Ari component.
  const screen = (
    <View
      style={[
        styles.host,
        { backgroundColor: ariTheme.canvas },
        { paddingTop: embedded ? 0 : insets.top },
        // #2830 — draft LEFT, conversation RIGHT, on wide desktop only. At
        // 390pt a split column gives neither half enough room, so the phone
        // keeps the full-width conversation it already had.
        websiteSplit && !websiteSetup && isWideDesktop
          ? styles.websiteSplitHost
          : null,
        historyPane ? styles.historyHost : null,
      ]}
    >
      {historyPane ? (
        <ConversationDrawer
          presentation="pane"
          visible={brandScopeStable}
          onClose={() => setDrawerOpen(false)}
          conversations={brandScopeStable ? conversations.conversations : []}
          activeId={chat.conversationId}
          onSelect={handleSelectConversation}
          selectedBrandName={brandName}
          hasSelectedBrand={!!selectedBrandId}
          isLoading={conversations.isLoading || !brandScopeStable}
          isError={conversations.isError}
          onRetry={conversations.refetch}
          surface={surface}
        />
      ) : null}
      {/*
        #3583 — "EDIT WITH ARI" NOW SAYS SO ON A PHONE.
        The website context used to render only when `websiteSplit &&
        isWideDesktop`, and `isWideDesktop` is false on every native build, so
        tapping "Edit with Ari" from the Website workspace on iOS or Android
        landed the owner in a generic Ari conversation with nothing saying it
        concerned their website and no way back to it. The WIDE-DESKTOP
        condition still owns the two-COLUMN split (at 390pt a split column
        gives neither half enough room — #2830's finding stands); what it must
        not own is whether the owner is told where they are. On a phone the
        same context renders as a banner above the conversation.
      */}
      {websiteSetup ? null : websiteSplit ? (
        <View
          style={[
            styles.websiteDraftPane,
            isWideDesktop ? null : styles.websiteDraftBanner,
          ]}
          testID="ari-website-draft"
        >
          <Text style={styles.websiteDraftLabel}>Website draft</Text>
          <Text style={styles.websiteDraftBody}>
            Ari edits this website. Open a private preview from the Website
            workspace to see the exact draft, then publish there — publishing
            stays a separate, deliberate step.
          </Text>
          <Pressable
            accessibilityRole="button"
            onPress={() =>
              router.push(`/brand/${sitesBrandId}/website` as never)
            }
            style={styles.websiteDraftAction}
          >
            <Text style={styles.websiteDraftActionLabel}>
              Back to the Website workspace
            </Text>
          </Pressable>
        </View>
      ) : null}
      <View
        style={[
          styles.ariPane,
          websiteSplit && !websiteSetup && isWideDesktop
            ? styles.websiteAriPane
            : null,
        ]}
        onLayout={(event) => {
          // #4572 item 16 (P2-1): the no-brand card picks its layout by this width.
          const next = Math.round(event.nativeEvent.layout.width);
          setAriPaneWidth((previous) => (previous === next ? previous : next));
        }}
      >
        {/* #4389 AB — Ari's one top bar: the brand chip (same as Home), then
          Chats and Ari settings. First run (no Home tab) keeps Messages and
          the bell before them. The centred "Ari · Mingla Intelligence"
          header is gone from the tab; the Website setup and embedded
          surfaces keep their own header below. */}
        {!setup && !embedded ? (
          <View
            style={[styles.ariBar, { borderBottomColor: ariTheme.line }]}
            testID="ari-top-bar"
          >
            <View style={styles.ariBarLeft}>
              <BrandChip
                onPress={() => setBrandSwitcherOpen(true)}
                brand={routeBrand?.brand}
                brandLoading={routeBrand?.pending}
                fullNameLabel
                testID="ari-brand-chip"
              />
            </View>
            <View style={styles.ariBarRight}>
              {firstRunStage !== null ? (
                <React.Suspense fallback={null}>
                  <LazyMessagesAndBell />
                </React.Suspense>
              ) : null}
              {historyPane ? null : (
                <Pressable
                  onPress={() => setDrawerOpen(true)}
                  style={({ pressed }) => [
                    styles.iconBtn,
                    pressed && styles.pressed,
                  ]}
                  accessibilityRole="button"
                  accessibilityLabel={ARI_BRAND_BAR_COPY.chats}
                  testID="ari-bar-chats"
                >
                  <Menu size={24} color={ariTheme.text1} strokeWidth={2} />
                </Pressable>
              )}
              <Pressable
                onPress={() => router.push("/ari/settings" as never)}
                style={({ pressed }) => [
                  styles.iconBtn,
                  pressed && styles.pressed,
                ]}
                accessibilityRole="button"
                accessibilityLabel={ARI_BRAND_BAR_COPY.settings}
                testID="ari-bar-settings"
              >
                <Settings size={22} color={ariTheme.text1} strokeWidth={2} />
              </Pressable>
            </View>
          </View>
        ) : null}
        {/* Header — the embedding host owns the page title, so it is dropped
          there rather than stacking two headers in one column. */}
        {setup || embedded ? (
          <View
            style={[
              styles.header,
              { borderBottomColor: ariTheme.line },
              embedded ? styles.headerEmbedded : null,
            ]}
          >
            {setup ? (
              // One thread per setup: no drawer here, and the way out instead.
              <Pressable
                onPress={setup.onClose}
                style={({ pressed }) => [
                  styles.iconBtn,
                  pressed && styles.pressed,
                ]}
                accessibilityRole="button"
                accessibilityLabel="Close Ari"
                testID="ari-setup-close"
              >
                <Text style={styles.titleMeta}>Close</Text>
              </Pressable>
            ) : (
              <Pressable
                onPress={() => setDrawerOpen(true)}
                style={({ pressed }) => [
                  styles.iconBtn,
                  pressed && styles.pressed,
                ]}
                accessibilityRole="button"
                accessibilityLabel="Show conversations"
              >
                <Menu size={24} color={ariTheme.text1} strokeWidth={2} />
              </Pressable>
            )}
            <View style={styles.headerTitle}>
              <AriOrb size="md" decorative />
              <View style={styles.headerIdentityCopy}>
                <Text style={[styles.title, { color: ariTheme.text1 }]}>
                  Ari
                </Text>
                <Text style={[styles.titleMeta, { color: ariTheme.text3 }]}>
                  MINGLA INTELLIGENCE
                </Text>
              </View>
            </View>
            {setup ? null : (
              <Pressable
                onPress={() => router.push("/ari/settings" as never)}
                style={({ pressed }) => [
                  styles.iconBtn,
                  pressed && styles.pressed,
                ]}
                accessibilityRole="button"
                accessibilityLabel="Open Ari settings"
              >
                <Settings size={22} color={ariTheme.text1} strokeWidth={2} />
              </Pressable>
            )}
          </View>
        ) : null}

        <Toast
          visible={!!displayError}
          kind="error"
          message={displayError ?? ""}
          onDismiss={() => {
            // Both state sources MUST clear or the toast re-mounts on the
            // next render frame (since displayError = localError ?? chat.errorMessage).
            setLocalError(null);
            chat.clearErrorMessage();
          }}
        />

        <View
          ref={composerHostRef}
          style={styles.kav}
          onLayout={measureComposerHost}
          testID="ari-composer-host"
        >
          {/* #4420 (Seth): restoring which thread to open is the same
              moment as opening it: one centred loading state, not a
              gutterless orb beside an empty caret pill. */}
          {threadOpening ? (
            <AriThreadLoadingState
              failed={threadOpenFailed}
              retry={
                <Button
                  label="Try again"
                  variant="secondary"
                  size="md"
                  onPress={retryThreadOpen}
                  accessibilityLabel="Try opening the conversation again"
                />
              }
            />
          ) : noMessages && noBrandStage ? (
            // #4572 item 16 — State A: the setup card is the only content.
            <FirstRunSetupStage
              card={firstRunSetupCard}
              desktop={firstRunCentred}
              composer={composerBlock}
              keyboardOpen={keyboardHeight > 0}
            />
          ) : noMessages && emptyBrandCopy !== null ? (
            firstRunCentred ? (
              <FirstRunGreeting
                copy={emptyBrandCopy}
                onChip={handleFirstRunChip}
                onManual={handleFirstRunManual}
                desktop
                composer={composerBlock}
                disabled={firstRunChipsDisabled}
              />
            ) : (
              <>
                <View
                  style={[
                    styles.firstRunOverlay,
                    {
                      paddingBottom:
                        Math.max(insets.bottom, space[4]) +
                        BOTTOM_NAV_CLEARANCE_PX +
                        60 +
                        Math.max(0, composerContentHeight - 60) +
                        // Keyboard up: lift the greeting above the risen composer.
                        composerRisePx,
                    },
                  ]}
                >
                  <View style={styles.firstRunOverlayInner}>
                    <FirstRunGreeting
                      copy={emptyBrandCopy}
                      onChip={handleFirstRunChip}
                      onManual={handleFirstRunManual}
                      compact={keyboardHeight > 0}
                      disabled={firstRunChipsDisabled}
                    />
                  </View>
                </View>
                {/* The greeting is an absolute overlay, so the column needs this
                  spacer (as the plain empty state has) to keep the composer at
                  the bottom; without it the composer rose to the top bar. */}
                <View
                  style={styles.flexSpacer}
                  pointerEvents="none"
                  testID="ari-first-run-spacer"
                />
              </>
            )
          ) : noMessages ? (
            <>
              {/* Hero lives in an absolute overlay so the composer rising with the
                keyboard can NOT squeeze the flex column and re-center (jump) the
                orb. Its paddingBottom keeps the hero above the resting composer
                and is keyboard-independent, so it stays put when the keyboard
                opens. Tapping anywhere dismisses the keyboard — the only escape
                on a multiline composer where Return inserts a newline.
                REWORK-2 R-2: the hero box below is still keyboard-independent
                (that is the no-jump contract). The keyboard lift is applied to
                the SCROLL VIEWPORT inside it instead, clamping the viewport's
                bottom edge to the composer's top edge. */}
              <View
                style={[
                  styles.emptyOverlay,
                  {
                    paddingBottom:
                      Math.max(insets.bottom, space[4]) +
                      BOTTOM_NAV_CLEARANCE_PX +
                      60 +
                      Math.max(0, composerContentHeight - 60),
                  },
                ]}
              >
                {/* This wrapper is the hero's resting box: it fills the padded
                  overlay and the clamp never touches it, so its measured
                  height is the keyboard-independent height the scroll content
                  keeps. That is what anchors the orb. */}
                <View
                  style={styles.emptyHeroBox}
                  onLayout={(event) => {
                    const next = Math.round(event.nativeEvent.layout.height);
                    setEmptyHeroBoxHeight((previous) =>
                      previous === next ? previous : next,
                    );
                  }}
                >
                  {/* The clamp lands HERE, on the visible region: this Pressable
                    is both the tap-to-dismiss target and — because an
                    accessibilityRole flattens its subtree — the single node a
                    screen reader and an accessibility-frame dump see for the
                    empty state. Clamping it is what makes that rectangle stop
                    at the composer's top edge instead of running underneath it.
                    The dismiss target should not extend under the composer
                    either. The box inside keeps the measured RESTING height,
                    so the orb does not move when the keyboard opens. */}
                  <Pressable
                    style={[
                      styles.emptyHeroPress,
                      { marginBottom: emptyHeroComposerClamp },
                    ]}
                    onPress={() => Keyboard.dismiss()}
                    accessibilityRole="button"
                    accessibilityLabel="Dismiss keyboard"
                  >
                    {/* Deliberately NOT a ScrollView: the ORCH-0892 / #1841
                      gate blocks a react-native ScrollView in a file that has a
                      TextInput, and it is right to — a scroller near a focused
                      field belongs to the keyboard library. Nothing here hosts
                      a field, and this box must NOT be keyboard-aware: an
                      auto-scrolling container would reintroduce exactly the orb
                      jump ORCH-1057 removed. A plain box whose content keeps the
                      measured RESTING height is what anchors the hero, and
                      dismissing the keyboard (tap anywhere here) restores the
                      full height.

                      #3429 REWORK-4 N-1: because this box keeps the RESTING
                      height while the Pressable above it shrinks to the clamp,
                      this box's own bottom is trimmed — there is no scrolling
                      and no gesture that recovers it. EmptyState therefore owns
                      the drop order and gets the clamp through the context so
                      it can step down whole elements without clipping. */}
                    <View
                      style={[
                        styles.emptyHeroContent,
                        { minHeight: emptyHeroBoxHeight },
                      ]}
                    >
                      <AriEmptyStateLayoutContext.Provider
                        value={emptyStateLayout}
                      >
                        <EmptyState />
                      </AriEmptyStateLayoutContext.Provider>
                    </View>
                  </Pressable>
                </View>
              </View>
              <View style={styles.flexSpacer} pointerEvents="none" />
            </>
          ) : (
            <View style={[styles.flexSpacer, hugeText && styles.threadRoom]}>
            <MessageList
              conversationId={chat.conversationId}
              messages={chat.messages}
              pendingAction={chat.pendingAction}
              isExecuting={confirm.isExecuting}
              onConfirm={handleConfirm}
              onCancel={handleCancelProposal}
              activeTurn={chat.activeTurn}
              onActivityPlaybackComplete={chat.finishActivityPlayback}
              onStopTurn={chat.stopTurn}
              onCheckTurnAgain={chat.reconcileActiveTurns}
              onFocusComposer={() =>
                requestAnimationFrame(() => composerInputRef.current?.focus())
              }
              onTryAgainAnswer={(ownerText) => {
                if (!handleSend(ownerText)) setDraftText(ownerText);
              }}
              onSendPrompt={(prompt) => {
                if (!handleSend(prompt)) setDraftText(prompt);
              }}
              onActionError={setLocalError}
              brandNamesById={brandNamesById}
              accountId={accountId}
              onSeedMessage={(text) => {
                setDraftText(text);
                composerInputRef.current?.focus();
              }}
              onRenditionAction={(_message, interaction) => {
                const { behavior } = interaction.action;
                if (behavior.type === "reply") {
                  setDraftText(behavior.message);
                  requestAnimationFrame(() =>
                    composerInputRef.current?.focus(),
                  );
                  return;
                }
                if (behavior.type === "submit") {
                  void handleSend(buildAriRenditionSubmission(interaction));
                  return;
                }
                if (behavior.type === "route") {
                  // #2830 — beside the setup form, "Add it myself" opens the
                  // field on this screen; full-screen Ari keeps Brand edit.
                  if (setup) {
                    openSetupRoute(behavior.route);
                    return;
                  }
                  router.push(behavior.route as never);
                  return;
                }
                if (behavior.type === "external") {
                  void Linking.openURL(behavior.url).catch(() => {
                    setLocalError(
                      "That link could not be opened. Copy it and try again.",
                    );
                  });
                  return;
                }
                if (behavior.type === "confirm") {
                  if (
                    chat.pendingAction?.pending_action_id !==
                    behavior.pending_action_id
                  ) {
                    setLocalError(
                      "This proposal is no longer active. Ask Ari to prepare it again.",
                    );
                    return;
                  }
                  void handleConfirm();
                  return;
                }
                if (behavior.type === "cancel") {
                  if (
                    chat.pendingAction?.pending_action_id !==
                    behavior.pending_action_id
                  ) {
                    setLocalError("This proposal is no longer active.");
                    return;
                  }
                  void handleCancelProposal();
                  return;
                }
                if (behavior.command === "stop" && chat.activeTurn) {
                  void chat.stopTurn(chat.activeTurn.clientTurnId);
                  return;
                }
                if (behavior.command === "retry") {
                  const clientTurnId = _message.client_turn_id;
                  if (clientTurnId) void chat.retryTurn(clientTurnId);
                  else {
                    setDraftText("Retry the last step safely");
                    requestAnimationFrame(() =>
                      composerInputRef.current?.focus(),
                    );
                  }
                  return;
                }
                if (behavior.command === "resume") {
                  setDraftText("Resume this plan from the last safe step");
                  requestAnimationFrame(() =>
                    composerInputRef.current?.focus(),
                  );
                  return;
                }
                if (behavior.command === "copy") {
                  const copy =
                    ariRenditionCopyText(interaction.rendition) ??
                    (interaction.fieldValue || interaction.rendition.body);
                  void copyTextToClipboard(copy).catch(() => {
                    setLocalError(
                      "That text could not be copied. Select it and copy manually.",
                    );
                  });
                }
              }}
              onFeedback={async (messageId, sentiment, reasonCode) => {
                try {
                  await submitAriMessageFeedback({
                    messageId,
                    sentiment,
                    reasonCode,
                  });
                } catch (error) {
                  setLocalError("Ari couldn't save that feedback. Try again.");
                  throw error;
                }
              }}
              // ORCH-1103 REWORK 2 — a disambiguation / no-brand-handoff chip tap
              // sends the chip label as a normal user turn (Q2 conversational
              // feedback; Gemini re-proposes with the resolved target).
              onOpenRoute={(route) => router.push(route as never)}
              onSendChoice={(submission, label) =>
                void handleChoice(submission, label)
              }
              flowState={chat.flowState}
              onFlowAnswer={(answer, label) =>
                void handleFlowAnswer(answer, label)
              }
              onFlowRoute={handleFlowRoute}
              renderFlowUpload={({
                kind,
                disabled,
                onUploaded,
                subjectId,
              }: {
                kind: AriFlowUploadKind;
                disabled: boolean;
                onUploaded: () => void;
                subjectId?: string | null;
              }) => (
                <React.Suspense fallback={null}>
                  <AriFlowUploadCard
                    kind={kind}
                    copy={ARI_FLOW_UPLOAD_COPY[kind]}
                    brandId={selectedBrandId}
                    accountId={accountId}
                    disabled={disabled}
                    onUploaded={onUploaded}
                    eventId={subjectId ?? null}
                  />
                </React.Suspense>
              )}
              renderFlowPlace={({
                disabled,
                onPicked,
                mode,
              }: {
                disabled: boolean;
                onPicked: (place: AriFlowPlaceValue) => void;
                mode: AriFlowPlaceMode;
              }) => (
                <React.Suspense fallback={null}>
                  <AriFlowPlaceCard
                    disabled={disabled}
                    onSubmit={onPicked}
                    mode={mode}
                  />
                </React.Suspense>
              )}
              online={online !== false}
              onRetryTurn={(clientTurnId) => {
                if (!online) {
                  setLocalError(
                    "You're offline. Reconnect to continue this plan.",
                  );
                  return;
                }
                void chat
                  .retryTurn(clientTurnId)
                  .then((result) => {
                    if (result?.kind === "error" && result.code === "OFFLINE") {
                      setLocalError(ariChatErrorCopy(result.code));
                    }
                  })
                  .catch(() => {
                    setLocalError(
                      "Ari could not retry that message. Try again.",
                    );
                  });
              }}
              onContinueTurn={() => {
                if (!handleSend("continue")) {
                  setDraftText("continue");
                }
              }}
              onEditTurn={(clientTurnId) => {
                const restored = chat.editTurn(clientTurnId);
                if (!restored) return;
                setDraftText(restored.text);
                attachments.restoreDrafts(restored.attachments);
                requestAnimationFrame(() => composerInputRef.current?.focus());
              }}
              onDiscardTurn={chat.discardTurn}
              surface={surface}
              choicesDisabled={chat.isSending || !online}
              attachedCovers={attachedCovers}
              onAttachDone={(cover) => {
                // ORCH-1103 REWORK 3 — stash the attached cover against the
                // resolving pending action so the receipt renders it, THEN clear
                // the pending action (which mounts the receipt exactly once).
                const pid = chat.pendingAction?.pending_action_id;
                if (pid && cover && cover.url) {
                  setAttachedCovers((prev) => ({ ...prev, [pid]: cover }));
                }
                chat.clearPendingAction();
              }}
            />
            </View>
          )}

          {firstRunCentred ? null : (
            <>
              {/* #4572 item 16 — the composer rides the keyboard frame by frame
              (the #4173 messages pattern) and sits FLUSH on it. On native the
              KeyboardAvoidingView's frame ends above `composerRestSpacer`
              (the floating tab bar's room), so the library pads it by only
              the part of the keyboard that rises past that spacer: it holds
              still until the keyboard reaches it, then moves with it and
              ends flush, 0pt gap, no Done bar (the flag is raised while the
              field is focused). Keyboard closed, the pill rests exactly where
              it always did. Web has no soft keyboard: the wrapper is a plain
              View and the web padding below is the same as before. */}
              <KeyboardAvoidingView
                behavior="padding"
                style={styles.composerFits}
                keyboardVerticalOffset={composerHostWindowY}
              >
                <View
                  style={[
                    styles.inputWrap,
                    {
                      // ORCH-1101 Bug A (screen side): on WIDE desktop web there is no
                      // soft keyboard and no floating BottomNav capsule (the business
                      // web nav is a left side rail), so a phantom 80px gap below the
                      // composer is wrong there. Wide desktop web → spacing.sm only.
                      //
                      // #3460 [narrow-web-nav-overlap] — that premise is about WIDTH,
                      // not platform: below `WIDE_DESKTOP_MIN_WIDTH` (1024) the web nav
                      // is `MobileWebCapsule`, a floating capsule whose full-width
                      // child captures taps across the whole 80pt band, so narrow web
                      // keeps the same capsule clearance native has. The clearance
                      // follows `isWideDesktop`, the hook the nav itself gates on
                      // (I-DESKTOP-GATE-VIA-HOOK). #2830 — no tab bar on the setup
                      // screen either.
                      //
                      // Native: the container's own spacing.sm is the ONLY space below
                      // the pill; the tab-bar room is the sibling spacer after this
                      // wrapper, so while the keyboard is up the pill is flush.
                      paddingBottom:
                        Platform.OS === "web"
                          ? isWideDesktop
                            ? space[2]
                            : setup
                              ? space[2]
                              : Math.max(insets.bottom, space[4]) +
                                BOTTOM_NAV_CLEARANCE_PX
                          : space[2],
                    },
                  ]}
                >
                  {composerBlock}
                </View>
              </KeyboardAvoidingView>
              {Platform.OS === "web" ? null : (
                <View
                  style={{
                    height: Math.max(0, composerRestingOccupiedPx - space[2]),
                  }}
                  pointerEvents="none"
                  testID="ari-composer-rest-spacer"
                />
              )}
            </>
          )}
        </View>
      </View>

      <ConversationDrawer
        visible={drawerOpen && brandScopeStable && !historyPane}
        onClose={() => setDrawerOpen(false)}
        conversations={conversations.conversations}
        activeId={chat.conversationId}
        onSelect={handleSelectConversation}
        selectedBrandName={brandName}
        hasSelectedBrand={!!selectedBrandId}
        isLoading={conversations.isLoading}
        isError={conversations.isError}
        onRetry={conversations.refetch}
        surface={surface}
      />

      {/* #3355 — the switcher loads when the owner opens it (#3493).
          #4389 AB — titled "Talk to Ari about"; a pick while Ari is
          answering is held for the R-16 question. */}
      {brandSwitcherOpen ? (
        <React.Suspense fallback={null}>
          <LazyBrandSwitcherSheet
            visible
            title={ARI_BRAND_BAR_COPY.switcherTitle}
            onBeforePick={handleBeforeBrandPick}
            onPicked={handleBrandPicked}
            onClose={() => setBrandSwitcherOpen(false)}
          />
        </React.Suspense>
      ) : null}

      <AriBrandSwitchConfirmSheet
        visible={heldBrandPick !== null && !brandSwitcherOpen}
        currentBrandName={currentBrand?.displayName ?? ""}
        nextBrandName={heldBrandPick?.displayName ?? ""}
        onStay={() => setHeldBrandPick(null)}
        onSwitch={() => {
          const brand = heldBrandPick;
          setHeldBrandPick(null);
          if (brand === null) return;
          trackBrandSetup("ari_brand_switched", {
            brand_id: brand.id,
            while_streaming: true,
          });
          pickBrand(brand);
          setSwitchedToast(ARI_BRAND_BAR_COPY.switched(brand.displayName));
        }}
      />

      <Toast
        visible={switchedToast !== null}
        kind="success"
        message={switchedToast ?? ""}
        onDismiss={() => setSwitchedToast(null)}
      />

      <AriAttachmentSourceSheet
        visible={attachmentSourceOpen}
        onClose={() => setAttachmentSourceOpen(false)}
        onSelect={(source) => void attachments.addFiles(source)}
      />

      <AiDisclosureModal
        visible={disclosureNeeded}
        onAccept={handleAcceptDisclosure}
      />
    </View>
  );
  return (
    <AriThemeContext.Provider value={ariTheme}>
      {screen}
    </AriThemeContext.Provider>
  );
};

const styles = StyleSheet.create({
  host: {
    flex: 1,
    backgroundColor: color.canvas,
  },
  ariPane: { flex: 1, minWidth: 0 },
  historyHost: {
    flexDirection: "row",
    gap: space[4],
    padding: space[4],
  },
  websiteAriPane: {
    flexGrow: 0,
    flexShrink: 1,
    flexBasis: 500,
    minWidth: ariThread.websiteAriMinWidth,
    maxWidth: ariThread.websiteAriMaxWidth,
  },
  websiteSplitHost: {
    flexDirection: "row",
    gap: space[6],
    padding: space[4],
  },
  websiteDraftPane: {
    flex: 1.2,
    minWidth: 0,
    gap: space[4],
    padding: space[6],
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: color.line,
    backgroundColor: color.fill.inset,
    justifyContent: "center",
  },
  /*
   * #3583 — the phone variant of the website context. `websiteDraftPane` is a
   * flex:1.2 COLUMN sized to sit beside the conversation; stacked above it on
   * a phone that would eat the screen, so this overrides it to a banner that
   * takes only the height of its own content and leaves the conversation the
   * room it had.
   */
  websiteDraftBanner: {
    flex: 0,
    gap: space[2],
    padding: space[4],
    marginHorizontal: space[4],
    marginTop: space[2],
    justifyContent: "flex-start",
  },
  websiteDraftLabel: {
    ...type.label,
    color: color.text1,
    textTransform: "uppercase",
  },
  websiteDraftBody: { ...type.body, color: color.text2 },
  websiteDraftAction: {
    minHeight: 44,
    justifyContent: "center",
  },
  websiteDraftActionLabel: {
    ...type.btnSm,
    color: color.text1,
  },
  headerEmbedded: {
    display: "none",
  },
  // #4389 AB — Ari's one top bar.
  ariBar: {
    minHeight: 56,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space[2],
    paddingHorizontal: space[4],
    paddingVertical: space[1],
    borderBottomWidth: 1,
    borderBottomColor: color.line,
  },
  ariBarLeft: { flexShrink: 1, minWidth: 0 },
  ariBarRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[1],
    flexShrink: 0,
  },
  draftKept: {
    ...type.caption,
    color: color.text3,
    paddingHorizontal: space[4],
    paddingBottom: space[1],
  },
  firstRunOverlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "center",
  },
  firstRunOverlayInner: {
    flex: 1,
    width: "100%",
    maxWidth: ariThread.threadMaxWidth,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: space[4],
    paddingVertical: space[2],
    borderBottomWidth: 1,
    borderBottomColor: color.line,
  },
  iconBtn: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  headerTitle: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[2],
  },
  headerIdentityCopy: {
    gap: 1,
  },
  title: {
    fontSize: type.h1.fontSize,
    fontWeight: type.h1.fontWeight,
    color: color.text1,
  },
  titleMeta: {
    color: color.text3,
    fontSize: 9,
    lineHeight: 12,
    fontWeight: "700",
    letterSpacing: 1.15,
  },
  pressed: {
    opacity: 0.7,
  },
  kav: {
    flex: 1,
  },
  emptyOverlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "center",
    justifyContent: "center",
    // P2-6: when a tall attachment tray lifts the hero, it clips inside the
    // chat column instead of drawing over the header.
    overflow: "hidden",
  },
  // REWORK-2 R-2 — the hero's resting box (never clamped: it is what the
  // scroll content's minHeight is measured from, and therefore what keeps the
  // orb anchored) and the viewport that IS clamped to the composer's top.
  emptyHeroBox: {
    flex: 1,
    width: "100%",
  },
  emptyHeroContent: {
    flexGrow: 1,
    width: "100%",
  },
  emptyHeroPress: {
    flex: 1,
    width: "100%",
    // The clamp is a margin, so without this the content still PAINTS past the
    // clamped box and is only trimmed at the overlay's own bounds — a sliver of
    // the body sentence kept drawing behind the composer pill even though the
    // accessibility rectangle already stopped at the composer's top edge. Clip
    // here so the drawn box and the measured box are the same box.
    overflow: "hidden",
  },
  flexSpacer: {
    flex: 1,
  },
  // #4931 R4-1 — too much for the room there is: the cards over the box give way, never the box.
  composerFits: { flexShrink: 1, minHeight: 0 },
  // At the largest text a card leaves the conversation some room.
  threadRoom: { minHeight: "35%" },
  inputWrap: {
    flexShrink: 1,
    minHeight: 0,
    paddingHorizontal: space[4],
    paddingTop: space[2],
    width: "100%",
    maxWidth: ariThread.threadMaxWidth,
    alignSelf: "center",
  },
  composerHelper: {
    color: color.text3,
    fontSize: 12,
    lineHeight: 16,
    marginBottom: space[1],
  },
  attachmentError: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: space[2],
    paddingLeft: space[4],
    borderRadius: radius.md,
    backgroundColor: color.errorTint,
  },
  attachmentErrorText: {
    flex: 1,
    color: color.text2,
    fontSize: 14,
    lineHeight: 20,
  },
  attachmentRecoveryActions: {
    flexDirection: "row",
    gap: space[1],
    paddingLeft: space[4],
    paddingBottom: space[2],
    width: "100%",
  },
  attachmentRecoveryAction: {
    minHeight: 40,
    justifyContent: "center",
    paddingHorizontal: space[2],
    borderRadius: radius.sm,
    backgroundColor: color.card,
  },
  attachmentRecoveryActionText: {
    color: color.text1,
    fontSize: 14,
    fontWeight: "600",
  },
  attachmentErrorDismiss: {
    minWidth: 64,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: space[2],
  },
  attachmentErrorDismissText: {
    color: color.errorText,
    fontSize: 14,
    fontWeight: "600",
  },
  recoveryPanel: {
    paddingHorizontal: space[4],
    paddingVertical: space[2],
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.lineStrong,
    backgroundColor:
      Platform.OS === "android" ? materials.pane.solidFill : color.fill.tile,
    overflow: "hidden",
    gap: space[2],
  },
  recoveryTitle: { color: color.text1, fontSize: 15, fontWeight: "600" },
  recoveryBody: { color: color.text2, fontSize: 14, lineHeight: 20 },
  recoveryAction: {
    minHeight: 44,
    width: "100%",
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.md,
    backgroundColor: ariPalette.userBubble,
  },
  recoveryActionFocused:
    Platform.OS === "web"
      ? ({
          outlineWidth: 2,
          outlineStyle: "solid",
          outlineColor: ariPalette.flame,
          outlineOffset: 2,
        } as object)
      : {},
  recoveryActionText: {
    color: color.ink,
    fontWeight: "700",
    textAlign: "center",
  },
});

export default AriChatScreen;

// #4453 — the Website workspace's Ari panel takes Ari's chat machinery through
// this module (components/sites/website/workspace/ariRuntime.ts), so it stays
// in this one on-demand chunk instead of moving onto the boot path
// (I-ARI-CHAT-ONE-CHUNK). All four are already part of this screen's graph.
export { useAgentChat } from "../../hooks/useAgentChat";
export { useConfirmPendingAction } from "../../hooks/useConfirmPendingAction";
export { buildChoiceSubmission } from "../../components/ari/agentChoices";
export { fetchAriTurnStatus } from "../../services/ariTurnService";
