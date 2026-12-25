import { useState, useEffect, useCallback, useRef } from "react";
import { motion as Motion, AnimatePresence } from "framer-motion";
import { useAuth } from "./context/AuthContext";
import { LoginScreen } from "./components/LoginScreen";
import { InviteSetupScreen } from "./components/InviteSetupScreen";
import { InviteAcceptScreen } from "./components/InviteAcceptScreen";
import { AppShell } from "./components/layout/AppShell";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { ToastContainer } from "./components/ui/Toast";
import { PageLoader } from "./components/ui/Spinner";
import { CommandPalette } from "./components/CommandPalette";
import { Button } from "./components/ui/Button";
import { useToast } from "./context/ToastContext";
import { NAV_ITEMS } from "./lib/constants";
import { applyRouteFallback, pageTitle, resolveRoute } from "./lib/access";
// Issue #4130 (Wave 0) — retired page ids and where they now live.
import { isRetiredPageId, redirectFallback, redirectHash } from "./lib/adminRoutes";
import { carryPanels } from "./lib/workspacePanels";
// #4130 Wave 4a: Hosts and creators and Inbound leads are built pages now.
import { AutomationsPage } from "./pages/AutomationsPage";
import { WorkSettingsPage } from "./pages/WorkSettingsPage";
import { WorkReviewPage } from "./pages/WorkReviewPage";
// #4130 (Wave 4b): the System and Explorer app pages, built as designed.
import { PlacePoolPage } from "./pages/PlacePoolPage";
import { PlatformHealthPage } from "./pages/PlatformHealthPage";
import { FeatureFlagsPage } from "./pages/FeatureFlagsPage";
import { SmsCountriesPage } from "./pages/SmsCountriesPage";
import { SettingsPage } from "./pages/SettingsPage";
import { AdminPage } from "./pages/AdminPage";
import { INVITE_ROUTE, parseInviteHash } from "./lib/inviteLink";
// Issue #3802 — the home page of the two non-admin team roles (#/home).
import { RoleHomePage } from "./pages/RoleHomePage";
import { TeamDashboardPage } from "./pages/TeamDashboardPage";
import { OverviewPage } from "./pages/OverviewPage";
import { SubscriptionManagementPage } from "./pages/SubscriptionManagementPage";
import { PricingPage } from "./pages/PricingPage";
// #4420 — Support (the inbox and People and roles). Community is retired; its
// old addresses redirect (lib/adminRoutes.js).
// #4383 — Communications: what we tell hosts and explorers, each its own screen.
import { CommunicationsOverviewPage } from "./pages/communications/CommunicationsOverviewPage";
import { PushPage } from "./pages/communications/PushPage";
import { AnnouncementsPage } from "./pages/communications/AnnouncementsPage";
// #4420 — the Feature guide's own screen (the Roadmap screen is retired).
import { FeatureGuidePage } from "./pages/communications/FeatureGuidePage";
import { EmailPage } from "./pages/EmailPage";
import { EmailHealthPage } from "./pages/EmailHealthPage";
import { BlogPage } from "./pages/communications/BlogPage";
import { LinksPage } from "./pages/communications/LinksPage";
import { BrandGroupsPage } from "./pages/communications/BrandGroupsPage";
import { FlowsPage } from "./pages/FlowsPage";
import { WebsitePagesPage } from "./pages/WebsitePagesPage";
// ORCH-1273 — Business offerings console (READ-ONLY): Offerings
// (#/business-offerings). Detail views deep-link via ?offeringId=. Venues now
// open inside Brands (#4130).
import { OfferingsConsolePage } from "./pages/OfferingsConsolePage";
// #4130 (Wave 3) — People (Users + business People) and Brands (Brand Sites,
// Venues and Venue claims inside each brand).
import { PeoplePage } from "./pages/PeoplePage";
import { BrandsPage, VenueClaimsPage } from "./pages/BrandsPage";
// ORCH-1274 — Business Money console (READ-ONLY): Payments (#/business-payments),
// Orders (#/business-orders), Money ledger (#/business-money-ledger).
import { BusinessPaymentsPage } from "./pages/BusinessPaymentsPage";
import { BusinessOrdersPage } from "./pages/BusinessOrdersPage";
import { BusinessMoneyLedgerPage } from "./pages/BusinessMoneyLedgerPage";
// #4130 Wave 2a — Mingla money: revenue, profit and host money per currency.
import { MinglaMoneyPage } from "./pages/MinglaMoneyPage";
// ISSUE-862 WP1 — Full Rooms Ad Engine (Meta channel + 4 fail-close stubs;
// hash route #/ad-engine). Minimal functional surface; #864 owns the builder.
import { AdEnginePage } from "./pages/AdEnginePage";
// ISSUE-864 WP4 — Campaign Builder wizard (#/campaign-builder) + campaign
// surface with launch/pause/sync + review_detail cause→fix (#/campaigns).
import { CampaignBuilderPage } from "./pages/CampaignBuilderPage";
import { CampaignsPage } from "./pages/CampaignsPage";
import { RefundOperationsPage } from "./pages/RefundOperationsPage";
// #4928 S6: Payments › Checkout recovery (#/checkout-recovery), staff only.
import { CheckoutRecoveryPage } from "./pages/CheckoutRecoveryPage";
// #4912: Explorer app › City and event report (#/explorer-report), staff only.
import { ExplorerReportPage } from "./pages/ExplorerReportPage";
// #5023: Business › Host city report (#/host-city-report), staff only.
import { HostCityReportPage } from "./pages/HostCityReportPage";
// #4912: Explorer app › New explorer nudge (#/explorer-save-nudge), staff only.
import { ExplorerSaveNudgePage } from "./pages/ExplorerSaveNudgePage";
import { WorkBoardPage } from "./pages/WorkBoardPage";
import { AGENT_LOG_REDIRECT, AgentLogPage } from "./pages/AgentLogPage";
// Issue #3802 (Wave 4) — connect your own agent (#/agent).
import { AgentPage } from "./pages/AgentPage";
// Issue #4294 — approve a Claude app (#/connect, full screen) and the
// owner's Company tools page (#/company-tools).
import { ConnectScreen } from "./components/ConnectScreen";
import { CompanyToolsPage } from "./pages/CompanyToolsPage";
import { keepConnectRequest, parseConnectHash } from "./services/minglaConnectorService";
import { GuidePage } from "./pages/GuidePage";
import { ContentCalendarPage } from "./pages/ContentCalendarPage";
// #4255 W4: Messages replaced Notifications (#/notifications redirects).
import { MessagesPage } from "./pages/MessagesPage";
import { DataRoomPage } from "./pages/DataRoomPage";
import { AriImprovementLabPage } from "./pages/AriImprovementLabPage";
import { CareersPage } from "./pages/CareersPage";
// Issue #3872 — the Creator Program pages: Creators, Gigs, Mingla Locals,
// Disputes. #4130 + #3872: listed under Hosts and creators in Outreach.
import { ProgramGigsPage } from "./pages/ProgramGigsPage";
import { ProgramDisputesPage } from "./pages/ProgramDisputesPage";
// ORCH-1008: 6 pages deleted (Seed, ContentModeration, Analytics, Reports,
//   BetaFeedback, TableBrowser). Sidebar flattened; System dropdown removed.
//   See SPEC_ORCH-1008_ADMIN_SHELL_PRUNE_INTELLIGENCE_OVERVIEW.md §2 + §3.
// ORCH-1014: PhotoLabelingPage + PhotoScorerPage DELETED — DEC-099 Cut 1
//   cleanup; the Gemini intelligence pipeline (ORCH-1008/1013) replaces
//   what they did. NAV is now 10 items.
// ORCH-0671: PhotoPoolManagementPage DELETED — bouncer-blind ghost page replaced by Photos tab on Place Pool page.
// ORCH-0640 ch08: AIValidationPage + CardPoolManagementPage DELETED.

const PAGES = {
  home: RoleHomePage,
  // ── Home ── #4130 Wave 0: the menu order (lib/constants.js NAV_GROUPS).
  overview: OverviewPage,
  // Issue #3980: everyone who works the pipelines. Needs you (#/drafts) was
  // retired into Work (#4130); #4794 retired message drafts, so #/drafts
  // opens Work (lib/adminRoutes.js).
  "work-board": WorkBoardPage,
  messages: MessagesPage,
  // ── Outreach ── #4847 S1: Hosts and creators, Creators, Mingla Locals and
  // Leads live in Work › Pipeline (their addresses redirect, lib/adminRoutes.js).
  // Grading and Automations are Outreach pages; Work › Settings opens from Work.
  automations: AutomationsPage,
  "work-settings": WorkSettingsPage,
  // #4847 S41: Work › Review (the data move), opened from Work.
  "work-review": WorkReviewPage,
  // Issue #3872: Gigs and Disputes stay pages (S1.4). #/gig-queue redirects to Disputes.
  "program-gigs": ProgramGigsPage,
  "program-disputes": ProgramDisputesPage,
  "content-calendar": ContentCalendarPage,
  // #4820: Outreach › Booking (owners and admins only, lib/access.js).
  "team-dashboard": TeamDashboardPage,
  // ── Support ── #4677: retired. Support lives in Work (the Support panel)
  // and support roles in Team and roles; #/support, #/community and
  // #/community-support redirect (lib/adminRoutes.js).
  // ── Communications ── #4383: Email, Blog and Links page came out of
  // Support, Announcements out of Community; their old tab addresses
  // redirect here (lib/adminRoutes.js). #4420: the Roadmap screen is retired
  // (#/roadmap opens Announcements) and the Feature guide is its own screen.
  communications: CommunicationsOverviewPage,
  push: PushPage,
  announcements: AnnouncementsPage,
  "feature-guide": FeatureGuidePage,
  email: EmailPage,
  // #4962: sender health, holds and sending addresses.
  "email-health": EmailHealthPage,
  blog: BlogPage,
  links: LinksPage,
  // #4452 §7.2: Brand groups left Community for its own screen.
  "brand-groups": BrandGroupsPage,
  // #4452 §7.0
  // #4847 S4: Flows replaces Forms; #/forms, #/grading and #/booking redirect here (lib/adminRoutes.js).
  flows: FlowsPage,
  "website-pages": WebsitePagesPage,
  // ── Business ── #4130 Wave 3: People replaces Users + People; Brands holds
  // Brand Sites, Venues and Venue claims inside each brand.
  people: PeoplePage,
  brands: BrandsPage,
  // #4711: the Venue claims queue, in the menu under Brands with its count.
  claims: VenueClaimsPage,
  // ORCH-1273: Business offerings console (READ-ONLY).
  "business-offerings": OfferingsConsolePage,
  // ── Money ── ORCH-1274 Business Money console; #4130 Mingla money (Wave 2a).
  "mingla-money": MinglaMoneyPage,
  "business-payments": BusinessPaymentsPage,
  "checkout-recovery": CheckoutRecoveryPage,
  "business-orders": BusinessOrdersPage,
  "business-money-ledger": BusinessMoneyLedgerPage,
  "refund-operations": RefundOperationsPage,
  subscriptions: SubscriptionManagementPage,
  pricing: PricingPage,
  // ── Explorer app ── #4130: Launch Cities, Signal Library and Deck tuner
  // folded into Place pool (Cities, Pipeline, a place's score override).
  placepool: PlacePoolPage,
  // #4912: what explorers did by city and by event (a nightly stored report).
  "explorer-report": ExplorerReportPage,
  "host-city-report": HostCityReportPage, // #5023
  "explorer-save-nudge": ExplorerSaveNudgePage,
  // ── Growth ── ISSUE-862 WP1: Full Rooms Ad Engine (hash route #/ad-engine).
  "ad-engine": AdEnginePage,
  // ISSUE-864 WP4: Campaign Builder wizard + campaign surface (launch lives
  // on #/campaigns, never in the builder — I-PROPOSED-864-CREATE-PAUSED).
  "campaign-builder": CampaignBuilderPage,
  campaigns: CampaignsPage,
  // ── Company ── #4130 (Seth): Team and roles (owner only), Careers (its own
  // page again, the access it always had), Data room.
  admin: AdminPage,
  careers: CareersPage,
  "data-room": DataRoomPage,
  // ── System ── #4130: Stripe mode, API health, Queue health in one page;
  // Intelligence Trial history is a section of Settings; Feature flags have
  // their own page (Wave 4b).
  "platform-health": PlatformHealthPage,
  "feature-flags": FeatureFlagsPage,
  "sms-countries": SmsCountriesPage,
  "ari-improvement-lab": AriImprovementLabPage,
  settings: SettingsPage,
  // Issue #4294: owner only (the page says so to anyone else).
  "company-tools": CompanyToolsPage,
  // Issue #3980: #/agent-log stays a page that opens Work > Agent activity.
  "agent-log": AgentLogPage,
  // Issue #3802 (Wave 4): opened by the `crm` area. #4130: from the header's
  // profile menu (My agent) and ? help button (Guide), no longer the menu.
  agent: AgentPage,
  guide: GuidePage,
};

// Issue #3802 — every page id the app knows. Which of them a person may open
// is decided by resolveRoute() from the access the server returned.
const PAGE_IDS = Object.keys(PAGES);

// The page id the address names, exactly as written (first path segment only).
function requestedPageId() {
  return window.location.hash.replace("#/", "").split("?")[0].split("/")[0];
}

// Issue #4294 — a Claude sign-in request arrives as #/connect?... . It is
// kept in this tab's sessionStorage (so it survives Mingla Admin sign-in)
// and taken out of the address bar and the history entry straight away.
function captureConnectRequest() {
  const req = parseConnectHash(window.location.hash);
  if (req) {
    try {
      keepConnectRequest(window.sessionStorage, req);
    } catch {
      // Storage refused: the page then says the link is not valid.
    }
    window.history.replaceState(null, "", "#/connect");
  }
  return requestedPageId() === "connect";
}

// Issue #4130 (Wave 0) — an address of a retired page (and the Community &
// Support console, Wave 6, and #4383's moved tabs) is rewritten to the page that now holds it,
// keeping its query, before any page is chosen (lib/adminRoutes.js).
function canonicalizeLegacyCommunityHashes() {
  const page = requestedPageId();
  const next = redirectHash(window.location.hash);
  if (next) {
    if (window.location.hash !== next) {
      window.history.replaceState(null, "", next);
    }
    return;
  }
  // Issue #3980 (R8, proof fix P2-1) — an old Agent log link, opened fresh
  // from a bookmark or a message, lands straight on Work > Agent activity.
  // Rewriting it here, before any page is chosen, means the "keep the address
  // honest" effect never writes #/agent-log back over the redirect.
  if (page === "agent-log") {
    window.history.replaceState(null, "", AGENT_LOG_REDIRECT);
    return;
  }
}

// An address that names no page reads as the dashboard, as it always has.
// Whether the person may open that page is NOT decided here: resolveRoute()
// decides what is actually shown.
function getTabFromHash() {
  canonicalizeLegacyCommunityHashes();
  const hash = requestedPageId();
  return PAGES[hash] ? hash : "overview";
}

// #4420: the page asked for, and the page to open instead when it is refused
// (an old Product board address falls back to Support), read before the
// address is rewritten.
function readRequest() {
  const fallback = redirectFallback(window.location.hash);
  const requested = getTabFromHash();
  return { requested, fallback: fallback && Object.hasOwn(PAGES, fallback) ? fallback : null };
}

// Did the address name a real page? Only then is a refusal worth a message.
// A retired page's address counts as named (it rewrites to its new home).
function addressNamesPage() {
  const page = requestedPageId();
  // #4130 + #3872: #/gig-queue is a retired id too (it opens Disputes).
  if (isRetiredPageId(page)) return true;
  return Object.hasOwn(PAGES, page);
}

// Issue #3802 — shown when someone is signed in but the app could not find out
// what they may open. Never the dashboard, never a blank page.
function AccessErrorScreen({ onRetry, onSignOut }) {
  const [retrying, setRetrying] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [stillFailing, setStillFailing] = useState(false);

  const handleRetry = async () => {
    setRetrying(true);
    setStillFailing(false);
    try {
      await onRetry();
    } catch (err) {
      console.error("Access retry failed:", err?.message || err);
    } finally {
      // Still on this screen after the attempt means it failed again.
      setRetrying(false);
      setStillFailing(true);
    }
  };

  const handleSignOut = async () => {
    setSigningOut(true);
    try {
      await onSignOut();
    } catch (err) {
      console.error("Sign out failed:", err?.message || err);
      setSigningOut(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center p-6 bg-[--color-background-secondary]">
      <div
        role="alert"
        className="w-full max-w-[420px] rounded-xl border border-[var(--gray-200)] bg-[var(--color-background-primary)] p-6 shadow-[var(--shadow-md)]"
      >
        <h1 className="text-lg font-semibold text-[var(--color-text-primary)]">
          Couldn&apos;t load your access
        </h1>
        <p className="mt-2 text-sm text-[var(--color-text-secondary)]">
          We couldn&apos;t confirm what you can open. Your sign-in is fine.
        </p>
        {stillFailing && !retrying && (
          <p className="mt-2 text-sm text-[var(--color-text-secondary)]" aria-live="polite">
            That didn&apos;t work either. Check your connection and try again.
          </p>
        )}
        <div className="mt-5 flex flex-wrap gap-2">
          <Button variant="primary" loading={retrying} disabled={signingOut} onClick={handleRetry}>
            Try again
          </Button>
          <Button variant="secondary" loading={signingOut} disabled={retrying} onClick={handleSignOut}>
            Sign out
          </Button>
        </div>
      </div>
    </div>
  );
}

const pageTransition = {
  initial: { opacity: 0, y: 8 },
  animate: { opacity: 1, y: 0 },
  exit: { opacity: 0, y: -4 },
  transition: { duration: 0.2, ease: "easeOut" },
};

export default function App() {
  const { session, loading, inviteSetup, access, accessError, retryAccess, signOut } = useAuth();
  const { addToast } = useToast();
  // The page the address asks for, whether the address really named a page,
  // and a counter that moves on every navigation (so asking for the same
  // refused page twice is two events).
  const [nav, setNav] = useState(() => ({
    ...readRequest(),
    named: addressNamesPage(),
    seq: 0,
  }));
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  // Issue #4294: approving a Claude app is its own full screen.
  const [connectOpen, setConnectOpen] = useState(() => captureConnectRequest());

  // Issue #3802 — the secret of a one-time invite link, when the app was opened
  // from one. It lives only in this component's state.
  const [inviteToken, setInviteToken] = useState(() => parseInviteHash(window.location.hash));

  // Take the secret out of the address bar and the history entry straight away.
  useEffect(() => {
    if (parseInviteHash(window.location.hash)) {
      window.history.replaceState(null, "", "#/" + INVITE_ROUTE);
    }
  }, []);

  // Hash → state sync (one-directional: hashchange sets activeTab)
  useEffect(() => {
    const onHashChange = () => {
      // An invite link pasted into a tab that is already open.
      const pasted = parseInviteHash(window.location.hash);
      if (pasted) {
        window.history.replaceState(null, "", "#/" + INVITE_ROUTE);
        setInviteToken(pasted);
      }
      setConnectOpen(captureConnectRequest());
      setNav((prev) => ({
        ...readRequest(),
        named: addressNamesPage(),
        seq: prev.seq + 1,
      }));
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  // Issue #3802 — the page to show is chosen from what this person may open,
  // never from the address alone. A page they may not open is never mounted.
  const signedIn = !!session && !!access;
  const resolved = signedIn
    ? resolveRoute(nav.requested, access, PAGE_IDS)
    : { pageId: null, denied: false, requestedId: nav.requested };
  // #4420: a refused Work board from an old Product board address opens Support.
  const route = signedIn ? applyRouteFallback(resolved, nav.fallback, access, PAGE_IDS) : resolved;

  // Keep the address honest: when the page shown differs from the one asked
  // for (no address, unknown address, or one outside this person's access),
  // rewrite the address without adding a history entry, and say so when the
  // address named a real page that was refused.
  const lastToldRef = useRef(-1);
  useEffect(() => {
    if (!signedIn || inviteToken || connectOpen || !route.pageId) return;
    if (route.denied && nav.named && lastToldRef.current !== nav.seq) {
      lastToldRef.current = nav.seq;
      addToast({
        variant: "warning",
        title: "That page isn't part of your access",
        description: `You're on ${pageTitle(route.pageId, access, NAV_ITEMS)} instead.`,
      });
    }
    if (requestedPageId() !== route.pageId) {
      window.history.replaceState(null, "", "#/" + route.pageId);
    }
  }, [signedIn, inviteToken, connectOpen, route.pageId, route.denied, nav.named, nav.seq, access, addToast]);

  // State → hash sync (activeTab change writes hash)
  const handleTabChange = useCallback((tabId) => {
    // #4847 S14.9: opening another page keeps the workspace panels open.
    window.location.hash = carryPanels(`#/${tabId}`, window.location.hash);
    // hashchange event fires → the handler above records it — no direct setState needed
  }, []);

  // Cmd+K / Ctrl+K to open command palette
  useEffect(() => {
    const handler = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault();
        setCommandPaletteOpen(true);
      }
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, []);

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[--color-background-secondary]">
        <PageLoader />
      </div>
    );
  }

  if (inviteSetup) {
    return <InviteSetupScreen />;
  }

  // An invite link was opened: this screen comes first whether or not somebody
  // is signed in on this browser.
  if (inviteToken) {
    return <InviteAcceptScreen token={inviteToken} onDone={() => setInviteToken(null)} />;
  }

  if (accessError) {
    return <AccessErrorScreen onRetry={retryAccess} onSignOut={signOut} />;
  }

  if (!session) {
    return <LoginScreen />;
  }

  // Issue #4294: decides for itself who may approve (anyone who holds the
  // pipelines area); nothing else is on screen while it does.
  if (connectOpen) {
    return <ConnectScreen />;
  }

  // Signed in, but the server gave this person nothing they can open.
  if (!route.pageId) {
    return <AccessErrorScreen onRetry={retryAccess} onSignOut={signOut} />;
  }

  // Chosen from route.pageId, not from the address: a refused page's component
  // is never mounted, not even for one frame.
  const ActivePage = PAGES[route.pageId];

  return (
    <>
      <AppShell activeTab={route.pageId} onTabChange={handleTabChange} onOpenSearch={() => setCommandPaletteOpen(true)}>
        <AnimatePresence mode="wait">
          <Motion.div
            key={route.pageId}
            initial={pageTransition.initial}
            animate={pageTransition.animate}
            exit={pageTransition.exit}
            transition={pageTransition.transition}
          >
            <ErrorBoundary>
              <ActivePage onTabChange={handleTabChange} />
            </ErrorBoundary>
          </Motion.div>
        </AnimatePresence>
      </AppShell>
      <CommandPalette
        open={commandPaletteOpen}
        onClose={() => setCommandPaletteOpen(false)}
        onNavigate={handleTabChange}
      />
      <ErrorBoundary>
        <ToastContainer />
      </ErrorBoundary>
    </>
  );
}
