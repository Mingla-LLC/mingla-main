/**
 * Ve1+Ve2 — physical venue onboarding: pool match → category (optional) → wizard.
 *
 * ORCH-1263 [claim-adoption] — the gate now runs the DESIGN §4 match moment:
 * ClaimMatchCard (evolution of the retired PoolMatchCard) with presence facts
 * + claim_state; "Yes, this is me" fires the AUTHED adoption-detail fetch
 * (D-B copy-on-start — zero server writes) and enters the 9-step claim
 * wizard; claimed/pending places are blocked politely AT THE GATE
 * (I-PROPOSED-1263-CLAIMED-STATE-FRONT-LOADED); a persisted claim draft
 * renders the resume card (DESIGN §8.4); claim submit success shows the
 * §8.1 pending copy.
 *
 * Issue #1685 [venue-draft-multi] — TWO DOORS, ONE FILE:
 *   - `/venue/create` (no `draft` param) is the CREATE door. It mints a fresh
 *     `dv_*` draft and opens the name gate, ALWAYS. It never reads an existing
 *     draft, so "+" -> "Create venue listing" can no longer drop the operator
 *     into the middle of the wizard on the Address step.
 *   - `/venue/create?draft=<id>` is the ONLY resume door, reached from the Home
 *     "Finish adding <venue name>" to-do row.
 * I-PROPOSED-1685-CREATE-DOOR-NEVER-RESUMES.
 */

import React, { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
// ORCH-0892-B v2: ScrollView via SmartScrollView wrapper (KAS native /
// passthrough web). KeyboardAvoidingView removed. Per SPEC §7.F.
import { ScrollView } from "../../src/wrappers/SmartScrollView";
import { useLocalSearchParams, useNavigation, useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import {
  radius as radiusTokens,
  color,
  space,
  type,
} from "../../src/constants/designSystem";
import { useAuth } from "../../src/context/AuthContext";
import {
  ClaimMatchCard,
  sortMatchesForGate,
} from "../../src/components/brand/ClaimMatchCard";
import { VenueCategoryPicker } from "../../src/components/brand/VenueCategoryPicker";
import { VenueCreatorWizard } from "../../src/components/venue/VenueCreatorWizard";
import { CreatedVenueSetupNeeds } from "../../src/components/venue/features/CreatedVenueSetupNeeds";
import {
  venueCreateCloseGoesBack,
  venueWizardResumeProgress,
} from "../../src/components/venue/venueWizardValidation";
import { Button } from "../../src/components/ui/Button";
import { EventCoverMedia } from "../../src/components/ui/EventCoverMedia";
import { Icon } from "../../src/components/ui/Icon";
import { IconChrome } from "../../src/components/ui/IconChrome";
import { Input } from "../../src/components/ui/Input";
import { usePoolMatchSearch } from "../../src/hooks/usePoolMatchSearch";
import { useCurrentBrand } from "../../src/hooks/useCurrentBrand";
import { useFeatureFlag } from "../../src/hooks/useFeatureFlag";
import { useDraftVenueStore } from "../../src/store/draftVenueStore";
import {
  fetchPlaceAdoptionDetail,
  PlaceNotAvailableError,
} from "../../src/services/poolSearchService";
import {
  prefillDraftFromAdoption,
  prefillDraftFromPoolMatch,
} from "../../src/utils/prefillDraftFromPoolMatch";
import { slugifyBrandSlug } from "../../src/utils/brandSlugify";
import {
  hoursAfterTypeChange,
  stayStartingHoursForPrefill,
} from "../../src/utils/stayDefaultHours";
import type { PoolMatch } from "../../src/types/poolMatch";
import type { VenueCategory } from "../../src/types/brand";
import { HELP_SUPPORT_NEW_CONVERSATION_ROUTE } from "../../src/constants/supportHostFacing"; // #4734 SC-19: a host's "Message support" starts a Mingla Support conversation.

type Phase = "gate" | "category" | "wizard" | "success";

/**
 * Issue #1685 — called ONLY on the RESUME branch, and only after
 * `activateDraft(...)` has returned true. That is the fix for the second latent
 * defect: the phase can no longer be computed at mount from a possibly
 * unhydrated store, and it is no longer gated behind a brand-activation effect
 * that no-ops when the brand already matches.
 */
function resolveInitialPhase(fromPoolParam: boolean): Phase {
  const st = useDraftVenueStore.getState();
  // ?pool=1 continues to mean wizard-resume for pool-linked drafts (claim or
  // legacy — the durable deep-link contract).
  if (fromPoolParam && st.placePoolId !== null) {
    return "wizard";
  }
  // ORCH-1263 (DESIGN §8.4) — a persisted claim draft re-enters at the GATE:
  // the resume card owns re-entry (Resume claim / Start over).
  if (st.claim !== null) {
    return "gate";
  }
  if (fromPoolParam || st.placePoolId !== null) {
    return "wizard";
  }
  if (st.workingName.trim().length >= 2 && st.venueCategory !== null) {
    return "wizard";
  }
  if (st.workingName.trim().length >= 2) {
    return "category";
  }
  return "gate";
}

export default function VenueCreateRoute(): React.ReactElement {
  const router = useRouter();
  const params = useLocalSearchParams<{ pool?: string; draft?: string }>();
  const fromPoolParam = params.pool === "1";
  // Issue #1685 — the resume door's only input. Absent/empty = the create door.
  const requestedDraftId =
    typeof params.draft === "string" && params.draft.length > 0
      ? params.draft
      : null;
  const insets = useSafeAreaInsets();
  const { user, isAuthReady } = useAuth();
  // META-ORCH-1255 — the wizard drafts + creates under the CURRENT brand.
  const currentBrand = useCurrentBrand();
  const createDraft = useDraftVenueStore((s) => s.createDraft);
  const activateDraft = useDraftVenueStore((s) => s.activateDraft);
  const deleteActiveDraft = useDraftVenueStore((s) => s.deleteActiveDraft);
  const patch = useDraftVenueStore((s) => s.patch);
  const workingName = useDraftVenueStore((s) => s.workingName);
  const placePoolId = useDraftVenueStore((s) => s.placePoolId);
  const venueCategory = useDraftVenueStore((s) => s.venueCategory);
  const claimDraft = useDraftVenueStore((s) => s.claim);
  const draftStep = useDraftVenueStore((s) => s.step);
  const draftDisplayName = useDraftVenueStore((s) => s.displayName);
  const stayAuthoringFlag = useFeatureFlag("STAY_VENUE_AUTHORING");
  const stayAuthoringEnabled = stayAuthoringFlag.data === true;

  // Issue #1685 — NO mount-time initialiser. The phase is decided by the entry
  // effect below, against hydrated, brand-correct state.
  const [phase, setPhase] = useState<Phase>("gate");
  // Issue #1685 — nothing renders until the entry effect has decided which door
  // this is. Without this the gate would paint one frame with the PREVIOUS
  // draft's name still in the input before the fresh draft blanks it.
  const [entryResolved, setEntryResolved] = useState<boolean>(false);
  const [poolNote, setPoolNote] = useState<string | null>(null);
  const [coverWarning, setCoverWarning] = useState<string | null>(null);
  // META-ORCH-1255 — the created venue id, so Done lands on ITS management page.
  const [createdVenueId, setCreatedVenueId] = useState<string | null>(null);
  // ORCH-1263 — claim submit success renders the §8.1 pending copy.
  const [successName, setSuccessName] = useState<string | null>(null);
  const [successWasClaim, setSuccessWasClaim] = useState(false);
  // ORCH-1263 — per-match YES state: detail fetch in flight / failed / the
  // place turned out unavailable mid-race (blocked-card swap backstop).
  const [yesLoadingId, setYesLoadingId] = useState<string | null>(null);
  const [fetchErrorIds, setFetchErrorIds] = useState<Set<string>>(new Set());
  const [unavailableIds, setUnavailableIds] = useState<Set<string>>(new Set());
  const [confirmStartOver, setConfirmStartOver] = useState(false);

  // META-ORCH-1009 Sub-E: the venue draft is now AsyncStorage-persisted, which
  // hydrates asynchronously. We must NOT read the draft (to pick the resume
  // phase) or run the empty-draft reset below until hydration completes —
  // otherwise a cold start reads defaults and wipes the persisted draft. Mirror
  // the proven event/create.tsx hydration gate.
  const [hydrated, setHydrated] = useState<boolean>(() =>
    useDraftVenueStore.persist.hasHydrated(),
  );
  useEffect(() => {
    if (hydrated) return undefined;
    const unsub = useDraftVenueStore.persist.onFinishHydration(() => {
      setHydrated(true);
    });
    // Defensive re-check for the rare microtask race between the initial
    // hasHydrated() read and this effect mounting.
    if (useDraftVenueStore.persist.hasHydrated()) setHydrated(true);
    return unsub;
  }, [hydrated]);

  // Issue #1685 — THE ENTRY DECISION, made exactly once per mount, and only
  // against hydrated state with a resolved brand (#1461: a null brand is a
  // loading state, never a completed entry).
  //
  // WHY THE CREATE BRANCH MINTS UNCONDITIONALLY: "+" -> "Create venue listing"
  // is a CREATE button, not a resume button. It must open "What's your venue
  // called?" with an empty field EVERY time, no matter what is already stored.
  // Resuming is a deliberate act that happens only through the Home
  // "Finish adding <venue>" row, i.e. only through `?draft=<id>`.
  // `createDraft` parks the outgoing draft under its own id first, so nothing
  // is lost by pressing "+" (META-ORCH-1009 Sub-E).
  //
  // `setPhase("gate")` on the create branch is UNCONDITIONAL and MUST NOT be
  // replaced by `resolveInitialPhase(...)`. A blank draft happens to resolve to
  // "gate" today; that is a coincidence a future field could break, and the
  // unconditional form is the contract.
  // See I-PROPOSED-1685-CREATE-DOOR-NEVER-RESUMES.
  const entryResolvedRef = useRef<boolean>(false);
  const resolvedBrandRef = useRef<string | null>(null);
  useEffect(() => {
    if (entryResolvedRef.current) return;
    if (!hydrated || !isAuthReady || user === null || currentBrand === null) {
      return;
    }
    entryResolvedRef.current = true;
    resolvedBrandRef.current = currentBrand.id;
    if (
      requestedDraftId !== null &&
      activateDraft(requestedDraftId, currentBrand.id)
    ) {
      // RESUME door — the phase is derived from the now-active, hydrated draft.
      setPhase(resolveInitialPhase(fromPoolParam));
      setEntryResolved(true);
      return;
    }
    // CREATE door. An unknown or cross-brand `?draft=` id lands here too: a
    // stale link behaves exactly like pressing "+", never a blank screen and
    // never a silent wrong-draft resume (Constitution #3).
    const mintedId = createDraft(currentBrand.id);
    setPhase("gate");
    setEntryResolved(true);
    // `setParams` (not replace/push) — same-route param update, no history
    // entry. On web it puts the id in the address bar so a refresh resumes this
    // draft instead of minting a second one.
    router.setParams({ draft: mintedId });
  }, [
    activateDraft,
    createDraft,
    currentBrand,
    fromPoolParam,
    hydrated,
    isAuthReady,
    requestedDraftId,
    router,
    user,
  ]);

  // Issue #1685 — in-route brand switch. The outgoing brand's draft is parked
  // under its own id by `createDraft`, so nothing is lost; the incoming brand
  // gets a FRESH create, consistent with the create-door rule above.
  //
  // The guard is a resolution ref rather than the subscribed `activeBrandId`
  // because both effects run in the same commit: the subscribed value is still
  // the pre-entry one when this body executes, which would double-mint on the
  // very first mount of a device holding another brand's draft.
  useEffect(() => {
    const resolvedBrandId = resolvedBrandRef.current;
    if (!hydrated || currentBrand === null) return;
    if (resolvedBrandId === null || resolvedBrandId === currentBrand.id) return;
    resolvedBrandRef.current = currentBrand.id;
    const mintedId = createDraft(currentBrand.id);
    setPhase("gate");
    setPoolNote(null);
    router.setParams({ draft: mintedId });
  }, [createDraft, currentBrand, hydrated, router]);

  const {
    matches: poolMatches,
    loading: poolSearchLoading,
    error: poolSearchError,
    retry: retryPoolSearch,
    retryWaiting: poolSearchRetryWaiting,
  } = usePoolMatchSearch(phase === "gate" ? workingName : "");

  useEffect(() => {
    if (!isAuthReady) return;
    if (user === null) {
      router.replace("/(tabs)/home" as never);
    }
  }, [isAuthReady, router, user]);

  // #4490 click-test D4 — X goes back only when there is a real screen behind
  // the wizard. Opened by a direct link (nothing behind) or from another
  // create screen (back would reopen the wizard), it lands on Hub › Venues.
  const navigation = useNavigation();
  const handleClose = useCallback((): void => {
    const state = navigation.getState?.() as
      | { index?: number; routes?: readonly { name?: string }[] }
      | undefined;
    const index = state?.index ?? 0;
    const previous = index > 0 ? state?.routes?.[index - 1]?.name ?? null : null;
    if (venueCreateCloseGoesBack(previous)) {
      router.back();
      return;
    }
    router.replace("/(tabs)/hub/listing" as never);
  }, [navigation, router]);

  const goToCategory = useCallback((): void => {
    const n = workingName.trim();
    if (n.length < 2) {
      setPoolNote("Enter at least 2 characters.");
      return;
    }
    setPoolNote(null);
    // ORCH-1263 §B3 — No/Skip clears the adoption block with the pool link.
    patch({
      displayName: n,
      slug: slugifyBrandSlug(n),
      placePoolId: null,
      claim: null,
    });
    setPhase("category");
  }, [patch, workingName]);

  // ORCH-1263 §B3 — "Yes, this is me": authed adoption-detail fetch, then the
  // claim wizard. Copy-on-start (D-B): the ONLY effect of YES is a client
  // draft fill — zero server writes.
  const handleYes = useCallback(
    async (match: PoolMatch): Promise<void> => {
      setYesLoadingId(match.id);
      setPoolNote(null);
      try {
        const detail = await fetchPlaceAdoptionDetail(match.id);
        const { photoUris: _legacy, ...prefill } = prefillDraftFromAdoption(
          match,
          detail,
        );
        // #4691 — a confident hotel with no directory hours starts all day.
        patch({ ...prefill, hours: stayStartingHoursForPrefill(prefill) });
        setPhase("wizard");
      } catch (e) {
        if (e instanceof PlaceNotAvailableError) {
          // Race backstop (DESIGN §4.2): the place stopped being claimable
          // between search and YES — swap the card to the blocked state.
          setUnavailableIds((prev) => new Set(prev).add(match.id));
        } else {
          // Explicit fallback, never silent: the primary relabels
          // "Continue anyway" (lean whitelist prefill).
          setFetchErrorIds((prev) => new Set(prev).add(match.id));
        }
      } finally {
        setYesLoadingId(null);
      }
    },
    [patch],
  );

  const handleContinueAnyway = useCallback(
    (match: PoolMatch): void => {
      const { photoUris: _legacy, ...prefill } =
        prefillDraftFromPoolMatch(match);
      // #4691 — a confident hotel with no directory hours starts all day.
      patch({ ...prefill, hours: stayStartingHoursForPrefill(prefill) });
      setPoolNote(null);
      setPhase("wizard");
    },
    [patch],
  );

  const handleMessageSupport = useCallback((): void => {
    router.push(HELP_SUPPORT_NEW_CONVERSATION_ROUTE as never);
  }, [router]);

  const handleGateContinue = useCallback((): void => {
    goToCategory();
  }, [goToCategory]);

  const handleCategoryContinue = useCallback((): void => {
    if (venueCategory === null) return;
    setPhase("wizard");
  }, [venueCategory]);

  const handleStartOver = useCallback((): void => {
    // Issue #1685 — throw away THIS claim draft only. `reset(currentBrand.id)`
    // would destroy every other half-built venue the brand holds, which is the
    // exact data loss this work item exists to prevent. The no-argument reset
    // stays reserved for logout.
    deleteActiveDraft();
    // Starting over immediately mints the replacement draft, so the gate the
    // operator lands on is a real, addressable, parkable draft. Without this the
    // top-level fields would have no id: anything typed next could not be parked
    // and would never surface as a "Finish adding …" row (Sub-E regression).
    if (currentBrand !== null) {
      const mintedId = createDraft(currentBrand.id);
      router.setParams({ draft: mintedId });
    }
    setConfirmStartOver(false);
    setPhase("gate");
    setPoolNote(null);
  }, [createDraft, currentBrand, deleteActiveDraft, router]);

  if (!isAuthReady || user === null || !hydrated || !entryResolved) {
    return <View style={[styles.root, { paddingTop: insets.top }]} />;
  }

  if (phase === "wizard") {
    return (
      <VenueCreatorWizard
        onClose={handleClose}
        onDone={(warning, venueId, submittedName, wasClaim = false) => {
          setCoverWarning(warning ?? null);
          setCreatedVenueId(venueId ?? null);
          setSuccessName(submittedName ?? null);
          setSuccessWasClaim(wasClaim);
          setPhase("success");
        }}
      />
    );
  }

  if (phase === "success") {
    return (
      <View
        style={[
          styles.root,
          { paddingTop: insets.top, paddingHorizontal: space[6] },
        ]}
      >
        <View style={styles.successInner}>
          <Text style={styles.successTitle}>
            {successName !== null
              ? `That's it — ${successName} is in review`
              : "Your venue is in review"}
          </Text>
          <Text style={styles.successBody}>
            {successWasClaim
              ? "Your listing stays live while we verify it's really you. Approval usually lands within 4 business hours."
              : "Your listing is not live yet. You can finish its setup in Venue Hub while Mingla reviews it."}
          </Text>
          {coverWarning !== null ? (
            <Text style={styles.successWarning}>{coverWarning}</Text>
          ) : null}
          {createdVenueId !== null && !successWasClaim ? (
            <CreatedVenueSetupNeeds
              brandId={currentBrand?.id ?? null}
              venueId={createdVenueId}
              onOpen={(target) =>
                router.replace(`/venue/${createdVenueId}?module=${target}` as never)
              }
            />
          ) : null}
          <Button
            label="Done"
            variant="primary"
            size="lg"
            onPress={() =>
              // META-ORCH-1255 — land on the NEW venue's management page.
              router.replace(
                (createdVenueId !== null
                  ? `/venue/${createdVenueId}`
                  : "/(tabs)/home") as never,
              )
            }
          />
        </View>
      </View>
    );
  }

  // ORCH-1263 (DESIGN §8.4) — persisted claim draft for the CURRENT brand →
  // resume card above the name input. The abandon boundary stays clean:
  // nothing server-side ever happened.
  const showResumeCard = phase === "gate" && claimDraft !== null;
  // #3390 — counted from the wizard's real step list (the card is claim-only).
  const resumeProgress = venueWizardResumeProgress(draftStep, true);
  const resumePhoto = claimDraft?.keptGalleryUrls[0] ?? null;

  // Blocked variants sort below available (DESIGN §4.5); race-discovered
  // unavailability overrides a stale "available" claimState.
  const gateMatches = sortMatchesForGate(
    poolMatches.map((m) =>
      unavailableIds.has(m.id) && m.claimState === "available"
        ? { ...m, claimState: "pending" as const }
        : m,
    ),
  );

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <View style={styles.chrome}>
        <IconChrome
          icon="chevL"
          accessibilityLabel={phase === "category" ? "Back to venue name" : "Back"}
          // #4490 N14: one Back on the type step (this one), not two.
          onPress={phase === "category" ? () => setPhase("gate") : handleClose}
        />
        <Text style={styles.chromeTitle}>Add a venue</Text>
        <View style={{ width: 36 }} />
      </View>

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.section}
        keyboardShouldPersistTaps="handled"
      >
        {phase === "gate" ? (
          <>
            {showResumeCard ? (
              <View style={styles.resumeCard} testID="claim-resume-card">
                <View style={styles.resumeRow}>
                  <View style={styles.resumePhoto}>
                    <EventCoverMedia
                      hue={25}
                      mediaUrl={resumePhoto}
                      mediaType={resumePhoto !== null ? "image" : null}
                      radius={radiusTokens.md}
                      label="Claim draft venue photo"
                      height={56}
                      width={56}
                    />
                  </View>
                  <View style={styles.resumeCol}>
                    <Text style={styles.resumeName} numberOfLines={1}>
                      {draftDisplayName.trim() || workingName.trim()}
                    </Text>
                    <Text style={styles.resumeStep}>
                      You&apos;re on step {resumeProgress.current} of{" "}
                      {resumeProgress.total} — nearly there.
                    </Text>
                  </View>
                </View>
                {confirmStartOver ? (
                  <>
                    <Text style={styles.resumeConfirm}>
                      Throw away this claim draft?
                    </Text>
                    <View style={styles.resumeActions}>
                      <Button
                        label="Start over"
                        variant="destructive"
                        size="md"
                        onPress={handleStartOver}
                        testID="claim-resume-startover-confirm"
                      />
                      <Button
                        label="Cancel"
                        variant="ghost"
                        size="sm"
                        onPress={() => setConfirmStartOver(false)}
                      />
                    </View>
                  </>
                ) : (
                  <View style={styles.resumeActions}>
                    <Button
                      label="Resume claim"
                      variant="primary"
                      size="md"
                      onPress={() => setPhase("wizard")}
                      testID="claim-resume-resume"
                    />
                    <Button
                      label="Start over"
                      variant="ghost"
                      size="sm"
                      onPress={() => setConfirmStartOver(true)}
                      testID="claim-resume-startover"
                    />
                  </View>
                )}
              </View>
            ) : null}
            <Text style={styles.h1}>What’s your venue called?</Text>
            <Text style={styles.sub}>
              We’ll check our directory so we can prefill your listing when we
              know you.
            </Text>
            <Input
              variant="text"
              value={workingName}
              onChangeText={(t) =>
                // ORCH-1263 — while a claim draft exists, typing must NOT
                // sever its pool link (the resume card owns re-entry; a fresh
                // search requires Start over). No claim draft → pre-1263
                // behavior: typing re-arms the gate.
                patch(
                  claimDraft === null
                    ? { workingName: t, placePoolId: null }
                    : { workingName: t },
                )
              }
              placeholder="Venue name"
              accessibilityLabel="Venue working name"
            />
            {/* #4490 N37: the line's room is kept, so Continue never moves under the pointer. */}
            <Text style={[styles.hint, styles.searchLine]} accessibilityLiveRegion="polite">
              {poolSearchLoading ? "Searching our directory…" : " "}
            </Text>
            {poolSearchError !== null ? (
              <>
                <Text style={styles.warn}>{poolSearchError}</Text>
                {/* #3040 B-C17 — a real way to try again (only editing the
                    name used to re-run the search). Held 6 s after a 429. */}
                <Button
                  label="Retry"
                  variant="secondary"
                  size="sm"
                  onPress={retryPoolSearch}
                  disabled={poolSearchRetryWaiting}
                  accessibilityLabel="Retry the directory search"
                />
              </>
            ) : null}
            {gateMatches.length > 0 && placePoolId === null ? (
              <View style={styles.matchList}>
                {/* ClaimMatchCard = the DESIGN §4 evolution of PoolMatchCard. */}
                {gateMatches.map((match) => (
                  <ClaimMatchCard
                    key={match.id}
                    match={match}
                    loading={yesLoadingId === match.id}
                    fetchError={fetchErrorIds.has(match.id)}
                    onYes={() => void handleYes(match)}
                    onContinueAnyway={() => handleContinueAnyway(match)}
                    onNo={goToCategory}
                    onSkip={goToCategory}
                    onMessageSupport={handleMessageSupport}
                    testID={`pool-match-card-${match.id}`}
                  />
                ))}
              </View>
            ) : null}
            {poolNote !== null ? (
              <Text style={styles.warn}>{poolNote}</Text>
            ) : null}
            <Button
              label="Continue without a match"
              variant="primary"
              size="lg"
              onPress={handleGateContinue}
            />
          </>
        ) : (
          <>
            <Text style={styles.h1}>What kind of place is it?</Text>
            <VenueCategoryPicker
              value={venueCategory}
              onChange={(v: VenueCategory) => {
                // #4691 — a hotel starts open every day, all day; hours the
                // host already changed are kept.
                const hours = hoursAfterTypeChange(
                  useDraftVenueStore.getState().hours,
                  v,
                );
                patch(
                  hours === null ? { venueCategory: v } : { venueCategory: v, hours },
                );
              }}
              // #4420 (round-3 item 11, decision 11-14) — Add a venue always
              // lists Stay. The server-owned STAY_VENUE_AUTHORING switch still
              // decides whether it can be picked (and the server refuses a
              // gated submit); Seth turns it on with this release.
              includeStay
              stayDisabled={!stayAuthoringEnabled}
              // #4490 — show which features each of the nine types starts with.
              showPreset
              testID="venue-category-picker"
            />

          </>
        )}
      </ScrollView>
      {phase === "category" ? (
        // #4490 N14: Continue stays in view under the nine type cards.
        <View style={[styles.footer, { paddingBottom: insets.bottom + space[3] }]}>
          <View style={styles.footerInner}>
            {/* B1: fullWidth makes Continue stretch to the same insets as the
                category cards above it (previously it shrank to content width,
                so the cards read as wider than the button). */}
            <Button
              label="Continue"
              variant="primary"
              size="lg"
              fullWidth
              disabled={
                venueCategory === null ||
                (venueCategory === "stay" && !stayAuthoringEnabled)
              }
              onPress={handleCategoryContinue}
            />
          </View>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: color.canvas,
  },
  chrome: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: space[4],
    paddingVertical: space[2],
  },
  chromeTitle: {
    fontSize: type.body.fontSize,
    fontWeight: "700",
    color: color.text1,
  },
  scroll: {
    flex: 1,
  },
  section: {
    flexGrow: 1,
    gap: space[4],
    paddingHorizontal: space[6],
    paddingTop: space[4],
    paddingBottom: space[7],
    // #4490 N14: a readable column at 1440, not a 1300-wide field and button.
    width: "100%",
    maxWidth: 720,
    alignSelf: "center",
  },
  footer: {
    borderTopWidth: 1,
    borderTopColor: color.line,
    backgroundColor: color.canvas,
    paddingTop: space[3],
    paddingHorizontal: space[6],
  },
  footerInner: { width: "100%", maxWidth: 720 - space[6] * 2, alignSelf: "center" },
  h1: {
    fontSize: type.h1.fontSize,
    fontWeight: type.h1.fontWeight,
    color: color.text1,
  },
  sub: {
    fontSize: type.small.fontSize,
    color: color.text2,
  },
  hint: {
    fontSize: type.caption.fontSize,
    color: color.text3,
  },
  searchLine: { minHeight: 18 },
  warn: {
    fontSize: type.caption.fontSize,
    color: color.accentText,
  },
  matchList: {
    gap: space[4],
  },
  backRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[1],
    marginBottom: space[2],
  },
  backText: {
    fontSize: type.small.fontSize,
    color: color.text2,
  },
  // ORCH-1263 — resume card (DESIGN §8.4; flat elevated tint — opaque-safe on
  // Android per the deckBlock family).
  resumeCard: {
    gap: space[2],
    padding: space[4],
    borderRadius: radiusTokens.lg,
    backgroundColor: color.fill.tile,
    borderWidth: 1,
    borderColor: color.lineStrong,
  },
  resumeRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[4],
  },
  resumePhoto: {
    width: 56,
    height: 56,
    borderRadius: radiusTokens.md,
    overflow: "hidden",
  },
  resumeCol: {
    flex: 1,
    gap: 2,
  },
  resumeName: {
    fontSize: type.body.fontSize,
    fontWeight: "700",
    color: color.text1,
  },
  resumeStep: {
    fontSize: type.caption.fontSize,
    lineHeight: type.caption.lineHeight,
    fontWeight: type.caption.fontWeight,
    letterSpacing: type.caption.letterSpacing,
    color: color.text2,
  },
  resumeConfirm: {
    fontSize: type.small.fontSize,
    fontWeight: "600",
    color: color.text1,
  },
  resumeActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[2],
  },
  successInner: {
    flex: 1,
    width: "100%",
    maxWidth: 560,
    alignSelf: "center",
    justifyContent: "center",
    gap: space[6],
    paddingBottom: space[7],
  },
  successTitle: {
    fontSize: type.h1.fontSize,
    fontWeight: "700",
    color: color.text1,
  },
  successBody: {
    fontSize: type.body.fontSize,
    color: color.text2,
    lineHeight: 22,
  },
  successWarning: {
    fontSize: type.body.fontSize,
    color: color.text2,
    lineHeight: 22,
    marginTop: space[2],
  },
});
