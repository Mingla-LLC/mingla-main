import React from "react";
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// CI installs the renderer but not a separate @types package. Keep the narrow
// test boundary explicit, matching the existing #976 runtime suites.
type MountedNode = { props: any; findByType: (type: string) => MountedNode; findAllByType: (type: string) => MountedNode[] };
type MountedTree = { root: MountedNode; unmount: () => void };
const TestRenderer = require("react-test-renderer") as {
  create: (element: React.ReactElement) => MountedTree;
  act: (callback: () => void | Promise<void>) => void | Promise<void>;
};
const { act } = TestRenderer;

jest.mock("react-native", () => ({
  AppState: { addEventListener: () => ({ remove: () => undefined }) },
  StyleSheet: { create: (value: unknown) => value, absoluteFillObject: {} },
  Platform: { OS: "ios", select: (value: Record<string, unknown>) => value.ios },
  View: "View", Text: "Text", Pressable: "Pressable", Image: "Image",
}));
jest.mock("@react-native-async-storage/async-storage", () => ({
  __esModule: true,
  default: { getItem: () => Promise.resolve(null), setItem: () => Promise.resolve(), removeItem: () => Promise.resolve() },
}));
jest.mock("../../../utils/liveEventConverter", () => ({ convertDraftToLiveEvent: () => null }));

import { buildDraftEvent, useDraftEventStore, type DraftEvent } from "../../../store/draftEventStore";
import { forgetServerCoverBase, recordServerCoverBase, type ServerDraftCover } from "../../../utils/draftCoverBase";
import * as coverHook from "../../../hooks/useServerCoverAdoption";

// Mount the complete real wizard component with its real hooks/store. Compile
// TypeScript syntax only; substitute native chrome/step rendering and unrelated
// validation/payment/intelligence boundaries. All wizard callbacks, state,
// adoption, autosave bookkeeping and publish handling execute unchanged.
function loadWizard(kind: "event" | "rsvp"): React.ComponentType<any> {
  const file = kind === "event" ? path.resolve(__dirname, "../EventCreatorWizard.tsx") : path.resolve(__dirname, "../../rsvp/RsvpCreatorWizard.tsx");
  const source = fs.readFileSync(file, "utf8");
  const output = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText;
  const leaf = (name: string) => (props: any) => React.createElement(name, props, props.children);
  const boundaryRequire = (name: string): any => {
    if (name === "react") return React;
    if (name === "react-native") return require("react-native");
    if (name.endsWith("/draftEventStore")) return { buildDraftEvent, useDraftEventStore };
    if (name.endsWith("/useServerCoverAdoption")) return coverHook;
    if (name.endsWith("/designSystem")) return require("../../../constants/designSystem");
    if (name.endsWith("/desktopLayout")) return require("../../../constants/desktopLayout");
    if (name === "expo-router") return { useRouter: () => ({ replace: jest.fn(), push: jest.fn() }) };
    if (name === "react-native-safe-area-context") return { useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) };
    if (name.endsWith("/SmartScrollView")) return { ScrollView: React.forwardRef((props: any, _ref) => React.createElement("ScrollView", props, props.children)) };
    if (name.endsWith("/useKeyboardIsVisible")) return { useKeyboardIsVisible: () => false };
    if (name.endsWith("/useResponsiveLayout")) return { useResponsiveLayout: () => ({ isWideDesktop: false }) };
    if (name.endsWith("/useScrollToTopOnStepChange")) return require("../../../hooks/useScrollToTopOnStepChange");
    if (name.endsWith("/useBrandStripeStatus")) return { useBrandStripeStatus: () => ({ data: "ready" }) };
    if (name.endsWith("/draftEventValidation")) return { validatePublish: () => [], validateStep: () => [], computePublishability: () => ({ status: "ready" }) };
    if (name.endsWith("/draftRsvpValidation")) return { validateRsvpPublish: () => [], validateRsvpStep: () => [] };
    if (name.endsWith("/draftEventPristine")) return { isDraftEventPristine: () => false };
    // #4572 7e — the brand-zone default is pure, so it is supplied REAL.
    if (name.endsWith("/timezones")) return jest.requireActual("../../../utils/timezones");
    if (name.endsWith("/brandPayout")) return { payoutGateStatus: () => "ready" };
    if (name.endsWith("/chipInPayoutReadiness")) return { isChipInPayoutReady: () => true };
    if (name.endsWith("/paidPublishGuards") || name.endsWith("/rsvpRpcFailure")) return {};
    // #3645 — pure, so it is supplied REAL: the order of "save, then publish".
    if (name.endsWith("/rsvpPublishWithoutChipIns")) return jest.requireActual("../../../utils/rsvpPublishWithoutChipIns");
    // [TEST-MOD-APPROVED #3645] Organiser Terms publish door — settled accepted so
    // cover-timing assertions stay on cover alone (same pattern as invite stubs).
    if (name.endsWith("/useOrganiserTermsPublishGate")) {
      return {
        useOrganiserTermsPublishGate: () => ({
          blockPaidPublishUntilAccepted: () => false,
          gateElement: null,
        }),
        ORGANISER_TERMS_PUBLISH_RETRY_TOAST: "Accept the Organiser Terms, then tap Publish again.",
      };
    } // [TEST-MOD-APPROVED #3645]
    if (name.endsWith("/refundPolicyTerms")) return { OfferingRefundTermsError: class extends Error {} };
    // [TEST-MOD #4548] the guest pack working copy (nothing pending in this suite).
    if (name.endsWith("/guestPackGate")) return {
      guestPackEventIdForDraft: (id: string) => (id.startsWith("d_") ? null : id),
      hasPendingGuestPack: () => false,
      flushGuestPack: async () => ({ ok: true, saved: false }),
      releaseGuestPackSession: () => undefined,
      subscribeGuestPack: () => () => undefined,
      useGuestPackPending: () => false,
    };
    if (name.endsWith("/recurrenceRule")) return { expandRecurrenceToDates: () => [] };
    if (name === "@mingla/brand-assets") return { MINGLA_BUSINESS_LOGO: 1 };
    if (name.endsWith("/createDeferredTurnoutIntelProvider")) return { createDeferredTurnoutIntelProvider: () => leaf("IntelProvider") };
    // [TEST-MOD-APPROVED #1780] #1780/#3446 wizard imports, classified explicitly (no catch-all).
    // Session/native chrome, stubbed like the router/keyboard/layout hooks above: auth is only read for
    // signOut on the invite step's re-auth exit; hardware back is a no-op off Android (#3446).
    if (name.endsWith("/context/AuthContext")) return { useAuth: () => ({ signOut: async () => undefined }) }; // [TEST-MOD-APPROVED #1780]
    if (name.endsWith("/hooks/useWizardHardwareBack")) return { useWizardHardwareBack: () => undefined }; // [TEST-MOD-APPROVED #1780]
    // [TEST-MOD-APPROVED #1780] Invite rollout boundaries, stubbed as the Experience wizard suites do
    // (db5cd22fe): flag settled OFF and a settled saved plan with zero people. That is the rollback-ready
    // state, so the wizard keeps the pre-#1780 step walk (Continue skips the invite step) and the plain
    // publish ConfirmDialog, and invite readiness can never be what enables or blocks Publish here: every
    // Publish assertion in this suite still turns on cover timing alone. Fixtures are built once per load
    // so the hooks return stable identities across renders, as the real query results would.
    if (name.endsWith("/hooks/useFeatureFlag")) { const settledOff = { data: false, isPending: false, isFetching: false, isError: false }; return { useFeatureFlag: () => settledOff }; } // [TEST-MOD-APPROVED #1780]
    // [TEST-MOD-APPROVED #1780] ONE settled empty summary per load, shared by the
    // hook classifier below and by the lazy module's bridge, so the wizard sees
    // the same stable identity whichever way it reads the saved selection.
    const settledIdle = { isPending: false, isFetching: false, isError: false }; // [TEST-MOD-APPROVED #1780]
    const emptyPlan = { eventId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", eventType: kind, selectionRevision: 0, selectedCount: 0, brandPersonIds: [], selectionHash: "0".repeat(64), state: "draft", publishedSelectionRevision: null, updatedAt: null }; // [TEST-MOD-APPROVED #1780]
    const inviteSummaryStub = { plan: { ...settledIdle, data: emptyPlan }, quote: { ...settledIdle, data: undefined }, refreshAuthoritative: async () => ({ plan: emptyPlan, quote: null }) }; // [TEST-MOD-APPROVED #1780]
    if (name.endsWith("/hooks/useOfferingInvitePlan")) { // [TEST-MOD-APPROVED #1780]
      return { useOfferingInvitePlanSummary: () => inviteSummaryStub }; // [TEST-MOD-APPROVED #1780]
    } // [TEST-MOD-APPROVED #1780]
    // [TEST-MOD-APPROVED #1780] Invite UI renders as named leaves, like the step bodies below. The module
    // exports three components (the step, the preview-step review summary, the invite publish dialog), so
    // it is mapped by module rather than by the single-export leaf pattern.
    if (name.endsWith("/invites/LazyInvitePeopleStep")) return { InvitePlanSummaryBridge: ({ onChange }: { onChange: (s: unknown) => void }) => { const R = require("react"); R.useEffect(() => { onChange(inviteSummaryStub); }, [onChange]); return null; }, PENDING_WIZARD_INVITE_SUMMARY: { plan: { data: undefined, isPending: true, isFetching: true, isError: false }, quote: { data: undefined, isPending: true, isFetching: true, isError: false }, refreshAuthoritative: async () => ({ plan: null, quote: null }) }, InvitePeopleStep: leaf("InvitePeopleStep"), InvitePlanReviewSummary: leaf("InvitePlanReviewSummary"), InvitePeoplePublishConfirmation: leaf("InvitePeoplePublishConfirmation") }; // [TEST-MOD-APPROVED #1780] lazy owner, same inert leaves
    if (name.endsWith("/invites/InvitePeopleStep")) return { InvitePeopleStep: leaf("InvitePeopleStep"), InvitePlanReviewSummary: leaf("InvitePlanReviewSummary"), InvitePeoplePublishConfirmation: leaf("InvitePeoplePublishConfirmation") }; // [TEST-MOD-APPROVED #1780]
    if (name.endsWith("/lazySettingsSteps")) return { CreatorStep6SettingsLazy: leaf("CreatorStep6Settings"), RsvpStep5SetupLazy: leaf("RsvpStep5Setup") }; // issue #3827: the two settings steps load lazily; same inert leaves
    if (name.endsWith("/LazyCreatorStep1Basics")) return { CreatorStep1Basics: leaf("CreatorStep1Basics") }; // #4572 route-only lazy boundary; same inert step leaf
    if (name.endsWith("/LazyCreatorStep2When")) return { CreatorStep2When: leaf("CreatorStep2When") }; // [TEST-MOD-APPROVED #3872] route-only lazy boundary; same inert step leaf
    if (name.endsWith("/LazyCreatorStep5Tickets")) return { CreatorStep5Tickets: leaf("CreatorStep5Tickets") }; // #3281 route-only lazy boundary; same inert step leaf
    if (name.endsWith("/LazyCreatorStep3Where")) return { CreatorStep3Where: leaf("CreatorStep3Where") }; // #3281 bundle movement: route-only lazy boundary; same inert step leaf
    if (name.endsWith("/useEventDateKeys")) return { useEventDateKeys: () => ({ data: undefined }) }; // #3281 sold-date keys; unused by these hosts
    // [TEST-MOD-APPROVED #4420] the Event wizard's footer is the shared StepperFooter; it renders the same Button leaves.
    if (name.endsWith("/ui/Stepper")) return { Stepper: leaf("Stepper"), StepperFooter: (p: any) => React.createElement(React.Fragment, null, p.previousLabel !== undefined && p.onBack !== undefined ? React.createElement("Button", { label: p.previousLabel, onPress: p.onBack, disabled: p.backDisabled === true }) : null, React.createElement("Button", { label: p.continueLabel, onPress: p.onContinue, disabled: p.continueDisabled === true, loading: p.continueLoading === true, testID: p.continueTestID })) };
    const exportName = name.split("/").pop()!;
    if (/^(Button|ConfirmDialog|GlassCard|Icon|IconChrome|Stepper|TopBar|Toast|CreatorStep\d\w+|RsvpStep\d\w+|PublishErrorsSheet)$/.test(exportName)) return { [exportName]: leaf(exportName) };
    // #4420 — the unsaved-changes rules and guard hook are pure / web-inert: real modules.
    if (exportName === "unsavedChangesGuard") return jest.requireActual("../../../utils/unsavedChangesGuard");
    // #4420 — the wizards' invite publish gate (pure; real module).
    if (exportName === "wizardInvitePublishGate") return jest.requireActual("../../invites/wizardInvitePublishGate");
    if (exportName === "useUnsavedChangesGuard") return jest.requireActual("../../../hooks/useUnsavedChangesGuard");
    // [TEST-MOD-APPROVED #4490] the wizard reads the brand / device time zone (pure; real module).
    if (exportName === "timezones") return jest.requireActual("../../../utils/timezones");
    // [TEST-MOD-APPROVED #4490] 07-A: the wizards read whether the event is at a venue (server venue link); no venue in these hosts.
    if (exportName === "useEventAtVenue") return { useEventAtVenue: () => false };
    throw new Error(`Unclassified wizard boundary: ${name}`);
  };
  const module = { exports: {} as Record<string, React.ComponentType<any>> };
  new Function("require", "module", "exports", output)(boundaryRequire, module, module.exports);
  return module.exports[kind === "event" ? "EventCreatorWizard" : "RsvpCreatorWizard"];
}

const EventWizard = loadWizard("event");
const RsvpWizard = loadWizard("rsvp");
const ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const VIDEO = "https://example.invalid/finished-video.mp4";
const cover: ServerDraftCover = { coverMediaUrl: VIDEO, coverMediaType: "video", coverMediaPosterUrl: null, coverMediaProvider: null, coverMediaSourceUrl: null, coverMediaCredit: null, coverMediaCreditUrl: null, coverMediaAlt: null };
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(yes => { resolve = yes; });
  return { promise, resolve };
}
function seed(isRsvp: boolean): DraftEvent {
  const draft = { ...buildDraftEvent("brand", ID, "2026-09-15T00:00:00Z"), serverSlug: "draft", isRsvp, name: "Cover timing", clientRevision: 1 };
  useDraftEventStore.setState({ drafts: [draft], draftEditMeta: {} });
  recordServerCoverBase(ID, null);
  return draft;
}
const roots: MountedTree[] = [];
beforeEach(() => { jest.useFakeTimers(); forgetServerCoverBase(); });
afterEach(() => { act(() => { roots.splice(0).forEach(root => root.unmount()); }); jest.useRealTimers(); });

test.each(["event", "rsvp"] as const)("#3439 %s: completed cover arriving by autosave echo clears the publishing block", async kind => {
  const initial = seed(kind === "rsvp");
  const read = deferred<ServerDraftCover | null>();
  const fetchServerCover = jest.fn(() => read.promise);
  const Wizard = kind === "event" ? EventWizard : RsvpWizard;
  let root!: MountedTree;
  await act(async () => { root = TestRenderer.create(<Wizard draft={initial} brand={null} isCreateMode={false} initialStep={3} fetchServerCover={fetchServerCover} onExit={() => undefined} onOpenPreview={() => undefined} />); });
  roots.push(root);
  await act(async () => { root.root.findByType("CreatorStep4Cover").props.onCoverVideoProcessingChange(true); });
  // Real store echo while the pending server read has not returned yet.
  await act(async () => { expect(useDraftEventStore.getState().upsertServerDraft({ ...useDraftEventStore.getState().getDraft(ID)!, ...cover })).toBe(true); });
  expect(useDraftEventStore.getState().getDraft(ID)?.coverMediaUrl).toBe(VIDEO);
  await act(async () => { read.resolve(cover); await read.promise; });
  // Move through the actual wizard Continue handlers to reach the publish dock.
  for (let step = 3; step < (kind === "event" ? 6 : 5); step++) {
    await act(async () => { root.root.findAllByType("Button").find(node => node.props.label === "Continue")!.props.onPress(); });
  }
  await act(async () => { jest.advanceTimersByTime(15_000); });
  expect(fetchServerCover.mock.calls.length).toBeGreaterThan(1);
  const publish = root.root.findAllByType("Button").find(node => String(node.props.label).startsWith("Publish"))!;
  expect(publish.props.disabled).toBe(false);
});

test.each(["event", "rsvp"] as const)("#3439 %s: poll-before-echo control adopts the video and clears processing", async kind => {
  const initial = seed(kind === "rsvp");
  const read = deferred<ServerDraftCover | null>();
  const fetchServerCover = jest.fn(() => read.promise);
  const Wizard = kind === "event" ? EventWizard : RsvpWizard;
  let root!: MountedTree;
  await act(async () => { root = TestRenderer.create(<Wizard draft={initial} brand={null} isCreateMode={false} initialStep={3} fetchServerCover={fetchServerCover} onExit={() => undefined} onOpenPreview={() => undefined} />); });
  roots.push(root);
  await act(async () => { root.root.findByType("CreatorStep4Cover").props.onCoverVideoProcessingChange(true); });
  await act(async () => { read.resolve(cover); await read.promise; });
  expect(useDraftEventStore.getState().getDraft(ID)?.coverMediaUrl).toBe(VIDEO);
  for (let step = 3; step < (kind === "event" ? 6 : 5); step++) {
    await act(async () => { root.root.findAllByType("Button").find(node => node.props.label === "Continue")!.props.onPress(); });
  }
  const publish = root.root.findAllByType("Button").find(node => String(node.props.label).startsWith("Publish"))!;
  expect(publish.props.disabled).toBe(false);
});

test.each(["event", "rsvp"] as const)("#3439 %s: a newer host cover choice survives a late server read", async kind => {
  const initial = seed(kind === "rsvp");
  const read = deferred<ServerDraftCover | null>();
  const Wizard = kind === "event" ? EventWizard : RsvpWizard;
  let root!: MountedTree;
  await act(async () => { root = TestRenderer.create(<Wizard draft={initial} brand={null} isCreateMode={false} initialStep={3} fetchServerCover={() => read.promise} onExit={() => undefined} onOpenPreview={() => undefined} />); });
  roots.push(root);
  const photo = "https://example.invalid/newer-host-choice.jpg";
  await act(async () => { root.root.findByType("CreatorStep4Cover").props.updateDraft({ coverMediaUrl: photo, coverMediaType: "image" }); });
  await act(async () => { read.resolve(cover); await read.promise; });
  expect(useDraftEventStore.getState().getDraft(ID)?.coverMediaUrl).toBe(photo);
});

test.each(["event", "rsvp"] as const)("#3439 %s: failed server read retries without erasing the draft", async kind => {
  const initial = seed(kind === "rsvp");
  let calls = 0;
  const fetchServerCover = jest.fn(async () => {
    calls++;
    if (calls === 1) throw new Error("offline fixture");
    return cover;
  });
  const Wizard = kind === "event" ? EventWizard : RsvpWizard;
  let root!: MountedTree;
  await act(async () => { root = TestRenderer.create(<Wizard draft={initial} brand={null} isCreateMode={false} initialStep={3} fetchServerCover={fetchServerCover} onExit={() => undefined} onOpenPreview={() => undefined} />); });
  roots.push(root);
  expect(useDraftEventStore.getState().getDraft(ID)?.coverMediaUrl).toBeNull();
  await act(async () => { root.root.findByType("CreatorStep4Cover").props.onCoverVideoProcessingChange(true); });
  await act(async () => { jest.advanceTimersByTime(5_000); });
  expect(fetchServerCover.mock.calls.length).toBeGreaterThan(1);
  expect(useDraftEventStore.getState().getDraft(ID)?.coverMediaUrl).toBe(VIDEO);
});

test.each(["event", "rsvp"] as const)("#3439 %s: missing server reader does not invent a publishing block", async kind => {
  const initial = seed(kind === "rsvp");
  const Wizard = kind === "event" ? EventWizard : RsvpWizard;
  let root!: MountedTree;
  await act(async () => { root = TestRenderer.create(<Wizard draft={initial} brand={null} isCreateMode={false} initialStep={kind === "event" ? 6 : 5} onExit={() => undefined} onOpenPreview={() => undefined} />); });
  roots.push(root);
  const publish = root.root.findAllByType("Button").find(node => String(node.props.label).startsWith("Publish"))!;
  expect(publish.props.disabled).toBe(false);
});

test("#3439 resumed ticketed wizard must not publish a stale cover before its initial server read completes", async () => {
  const initial = seed(false);
  const read = deferred<ServerDraftCover | null>();
  const published: DraftEvent[] = [];
  let root!: MountedTree;
  await act(async () => { root = TestRenderer.create(<EventWizard draft={initial} brand={null} isCreateMode={false} initialStep={6} fetchServerCover={() => read.promise} onExit={() => undefined} onOpenPreview={() => undefined} onPublishDraft={async (draft: DraftEvent) => { published.push(draft); return { brandSlug: "brand", eventSlug: "event" }; }} />); });
  roots.push(root);
  const publish = root.root.findAllByType("Button").find(node => String(node.props.label).startsWith("Publish"))!;
  if (!publish.props.disabled) {
    await act(async () => { publish.props.onPress(); });
    const dialog = root.root.findAllByType("ConfirmDialog").find(node => node.props.visible)!;
    let confirmation!: Promise<void>;
    await act(async () => { confirmation = dialog.props.onConfirm(); jest.advanceTimersByTime(1_300); await confirmation; });
  }
  // An initial authoritative read is still unresolved and contains a finished
  // cover. Publishing may wait or safely reconcile, but cannot send stale null.
  expect(published.filter(draft => draft.coverMediaUrl == null)).toHaveLength(0);
  await act(async () => { read.resolve(cover); await read.promise; });
});
