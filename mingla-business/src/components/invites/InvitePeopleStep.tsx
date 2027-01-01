import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";

import {
  color,
  radius,
  space,
  type,
} from "../../constants/designSystem";
import {
  addedAndSelectedBanner,
  applyWizardInvitePeopleEdits,
  EMPTY_WIZARD_INVITE_SOURCES,
  effectiveWizardInviteChannels,
  toggleWizardInviteChannel,
  toggleWizardInviteGroup,
  toggleWizardInviteSource,
  WIZARD_INVITE_CHANNEL_LABEL,
  WIZARD_INVITE_CHANNEL_ORDER,
  wizardInviteChannelLine,
  wizardInviteSelection,
  wizardInviteSourcesForPlan,
  type WizardInviteChannel,
  type WizardInviteSourceKey,
  type WizardInviteSources,
} from "../../features/invites/inviteSelectionModel";
import { captureWizardInvite } from "../../features/invites/wizardInviteAnalytics";
import { useBrandFollowerCount } from "../../hooks/useBrandFollowerCount";
import { useOfferingInvitePlan, useOfferingInvitePlanSummary } from "../../hooks/useOfferingInvitePlan";
import {
  createWizardInviteRequestId,
  formatWizardInviteMoney,
  WizardInvitePlanError,
  type WizardInvitePlan,
  type WizardInviteQuote,
  type WizardInviteSelection,
  type WizardOfferingType,
} from "../../services/offeringInvitePlanService";
import type { BrandCircleReachSummary } from "../../services/brandCircleReachSummaryService";
import type { ManualGroupSummary } from "../../types/marketing";
import type { BrandPersonSummary } from "../../types/people";
import { ScrollView } from "../../wrappers/SmartScrollView";
import { Button } from "../ui/Button";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { Sheet } from "../ui/Sheet";
import { QueryClientContext } from "@tanstack/react-query";
import {
  ADD_FROM_MY_CONTACTS,
  useCanUsePhoneContacts,
  splitChannelsForTextLimit,
  ContactImportSheet,
  IMPORT_A_FILE,
} from "./ContactImportSheet";
// #4764 — the texts-left counter and the creator's phone-contacts flow ride
// this chunk (the invite kit) instead of two more lazy chunks: chunks that
// share code push it into the eager web bundle (see invitesKit.ts).
import CreatorContactsFlow from "./CreatorContactsFlow";
import InviteTextAllowanceLine from "./InviteTextAllowanceLine";
import { AvatarLetters } from "../ui/AvatarLetters";

// #4764 — the contacts entry words.
export const PICK_FROM_PHONE = "Pick people from your phone";
export const EMPTY_BOOK_TITLE = "Your Book is empty";
export const EMPTY_BOOK_BODY_PHONE = "Pick people from your phone. They're saved to Your Book and selected here.";
export const EMPTY_BOOK_BODY_WEB = "Upload a CSV of people you know. They're saved to Your Book and selected here.";
export const PHONE_CONTACTS_IN_APP = "Phone contacts are in the Mingla Host app.";
export { addedAndSelectedBanner };
export { canTextMoreLine, overTextLimit, splitChannelsForTextLimit, textsLeftLine } from "./ContactImportSheet";

/**
 * #4764 — after "Add from my contacts" in the creator: the picked people join
 * the Choose people selection (nothing else changes) and Text is ticked when
 * any of them has a phone. Pure, for tests.
 */
export function selectionAfterContactsAdded(
  sources: WizardInviteSources,
  persistedIds: readonly string[],
  channels: readonly WizardInviteChannel[],
  added: { brandPersonIds: readonly string[]; withPhone: readonly string[] },
): { ids: string[]; selection: WizardInviteSelection } {
  const ids = sortedUnique([...persistedIds, ...added.brandPersonIds]);
  const nextChannels = added.withPhone.length > 0 && !channels.includes("sms")
    ? [...channels, "sms" as WizardInviteChannel]
    : [...channels];
  return {
    ids,
    selection: wizardInviteSelection(applyWizardInvitePeopleEdits(sources, [...persistedIds], ids), nextChannels),
  };
}


const OFFERING_LABEL: Record<WizardOfferingType, string> = {
  event: "event",
  rsvp: "RSVP",
  experience: "experience",
  trip: "trip",
};

export type InviteNavigationPhase = "checking" | "saving" | "error" | "ready";

export interface InviteNavigationState {
  phase: InviteNavigationPhase;
  primaryLabel: "Skip invites" | "Review" | "Continue" | "Checking…" | "Saving…" | "Try again";
  blocked: boolean;
  retry: () => void;
}

export interface InvitePeopleStepProps {
  eventId: string | null;
  brandId: string;
  eventType: WizardOfferingType;
  enabled?: boolean;
  showHeader?: boolean;
  onProtectedFlowExit?: () => void;
  onReauthenticate?: () => void;
  /** #4764 — for the phone-contacts flow (optional; falls back to the current brand / "this {offering}"). */
  brandName?: string;
  offeringName?: string;
  dateLabel?: string;
  onPlanChange?: (
    plan: WizardInvitePlan | null,
    quote: WizardInviteQuote | null,
    navigation: InviteNavigationState,
  ) => void;
}

type PendingReceipt = {
  key: string;
  id: string;
  selection: WizardInviteSelection;
  expectedRevision: number;
};

const sortedUnique = (values: string[]): string[] => [...new Set(values)].sort();
const sameIds = (left: string[], right: string[]): boolean =>
  left.length === right.length && left.every((value, index) => value === right[index]);

type InviteAccessFailure = "authentication" | "permission";
const accessFailureFor = (error: unknown): InviteAccessFailure | null => {
  if (!(error instanceof WizardInvitePlanError)) return null;
  if (error.code === "wizard_invite_auth_required") return "authentication";
  if (["wizard_invite_forbidden", "wizard_invite_not_found_or_forbidden"].includes(error.code)) {
    return "permission";
  }
  return null;
};

/**
 * #3682 wave 2 — every follower can be invited, in Your Book or not. Contact
 * details stay hidden: followers outside Your Book are reached through Mingla.
 */
export function followersRowDetail(
  followerCount: number | null | undefined,
  /**
   * #4273 — followers who are NOT in Your Book (the circle reach count), when
   * known. 0 with followers means every follower is also in Your Book.
   */
  outsideBookCount?: number | null,
): string {
  if (followerCount === null || followerCount === undefined) return "Checking count…";
  if (followerCount === 0) return "No followers yet";
  const all = `All ${followerCount} ${followerCount === 1 ? "follower" : "followers"}`;
  return outsideBookCount === 0 ? `${all} · also in Your Book` : all;
}

/** #4273 — the circle count of followers outside Your Book, when it is fresh. */
export function followersOutsideBook(
  summary: BrandCircleReachSummary | null | undefined,
): number | null {
  if (!summary || summary.availability.followers.state !== "ready") return null;
  return summary.counts.followers;
}

/** #4273 / #4962 — Friends of followers is live but has nobody in it yet (it is on by default now). */
export const FRIENDS_OF_FOLLOWERS_EMPTY = "This grows as more people follow you.";

/** Copy shared with the Blast audience picker for the same server state. */
export const FRIENDS_OF_FOLLOWERS_UNAVAILABLE =
  "Not available until people can control extended brand reach in Mingla.";

export interface CircleRowAvailability {
  available: boolean;
  detail: string;
}

/**
 * #3682 — Friends of followers is selectable only when the server says the
 * extended audience is live (the same get_brand_circle_reach availability the
 * Blast picker reads; the plan RPC refuses it on the same three switches).
 * While that is unknown the row stays disabled instead of failing on tap.
 */
export function friendsOfFollowersRowAvailability(input: {
  pending: boolean;
  error: boolean;
  summary: BrandCircleReachSummary | null | undefined;
}): CircleRowAvailability {
  if (input.pending) return { available: false, detail: "Checking current reach…" };
  if (input.error || !input.summary) {
    return { available: false, detail: "Current reach is unavailable." };
  }
  if (input.summary.availability.extended.reason === "controls_not_live") {
    return { available: false, detail: FRIENDS_OF_FOLLOWERS_UNAVAILABLE };
  }
  // #4273 — a live audience with nobody in it yet explains itself instead of
  // offering a tick that adds no one.
  if (input.summary.availability.extended.state === "ready" && input.summary.counts.extended === 0) {
    return { available: false, detail: FRIENDS_OF_FOLLOWERS_EMPTY };
  }
  return { available: true, detail: "Their friends, and people who came to your events" };
}

export function InvitePeopleStep({
  eventId,
  brandId,
  eventType,
  enabled = true,
  showHeader = true,
  onProtectedFlowExit,
  onReauthenticate,
  onPlanChange,
  brandName,
  offeringName,
  dateLabel,
}: InvitePeopleStepProps) {
  const [contactsOpen, setContactsOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [addedBanner, setAddedBanner] = useState<string | null>(null);
  const phoneContacts = useCanUsePhoneContacts();
  // The allowance reads react-query; mounted only under a QueryClient.
  const hasQueryClient = React.useContext(QueryClientContext) !== undefined;
  const [search, setSearch] = useState("");
  const [pickerOpen, setPickerOpen] = useState(false);
  const [desiredIds, setDesiredIds] = useState<string[] | null>(null);
  const [dirtyDescription, setDirtyDescription] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [ambiguous, setAmbiguous] = useState(false);
  const [accessFailure, setAccessFailure] = useState<InviteAccessFailure | null>(null);
  const [staleConflict, setStaleConflict] = useState(false);
  const pendingReceipt = useRef<PendingReceipt | null>(null);
  const observedQuote = useRef<string | null>(null);
  const model = useOfferingInvitePlan({ eventId, brandId, search, enabled });
  const followerCount = useBrandFollowerCount(enabled && brandId.length > 0 ? brandId : null);
  const plan = model.plan.data ?? null;
  const quote = model.quote.data ?? null;
  const persistedIds = useMemo(
    () => sortedUnique(plan?.brandPersonIds ?? []),
    [plan?.brandPersonIds],
  );
  // #4273 — the ticked sources and methods the saved plan holds.
  const persistedSources = useMemo<WizardInviteSources>(
    () => plan ? wizardInviteSourcesForPlan(plan) : EMPTY_WIZARD_INVITE_SOURCES,
    [plan],
  );
  const channels = useMemo<WizardInviteChannel[]>(
    () => effectiveWizardInviteChannels(plan ?? { deliveryChannels: null, selectedCount: 0 }),
    [plan],
  );
  const visibleIds = desiredIds ?? persistedIds;
  const visibleSelected = useMemo(() => new Set(visibleIds), [visibleIds]);
  const people = useMemo(() => {
    const byId = new Map<string, BrandPersonSummary>();
    for (const page of model.people.data?.pages ?? []) {
      for (const person of page.rows) byId.set(person.personId, person);
    }
    return [...byId.values()];
  }, [model.people.data?.pages]);
  const bookCount = model.people.data?.pages[0]?.bookTotal ?? null;
  const isSaving = model.replace.isPending || model.clear.isPending;
  const quoteIsCurrent = Boolean(
    plan && quote && quote.selectionRevision === plan.selectionRevision &&
      quote.selectionHash === plan.selectionHash,
  );
  const isDirty = desiredIds !== null && !sameIds(visibleIds, persistedIds);
  const isChecking = model.plan.isPending || model.quote.isPending || model.quote.isFetching;
  // #4420 — two kinds of failure. An UNSAVED selection (a change the server
  // has not confirmed) holds Continue on "Try again" so it is never lost. A
  // failed READ (the saved list or the delivery estimate would not load) is
  // not the host's to fix: the step shows the error inline with its own Try
  // again and Continue still moves on to Preview, where Publish keeps its own
  // invite guard. Before this, a local or transient estimate failure left the
  // host on a "Try again" that could never succeed.
  const hasUnsavedSelection = isDirty || dirtyDescription !== null || saveError !== null ||
    pendingReceipt.current !== null;
  const hasReadFailure = model.plan.isError || plan === null || model.quote.isError ||
    (plan !== null && !isChecking && !quoteIsCurrent);

  const retry = () => {
    if (pendingReceipt.current !== null) {
      void persistSelection(
        pendingReceipt.current.selection,
        desiredIds,
        dirtyDescription,
        true,
      );
      return;
    }
    if (isDirty && desiredIds !== null) {
      void persistSelection(peopleSelection(desiredIds), desiredIds, dirtyDescription, false);
      return;
    }
    void model.refreshAuthoritative().catch(() => undefined);
  };

  const navigation: InviteNavigationState = isSaving
    ? { phase: "saving", primaryLabel: "Saving…", blocked: true, retry }
    : hasUnsavedSelection
      ? { phase: "error", primaryLabel: "Try again", blocked: false, retry }
      : isChecking && !model.plan.isError
        ? { phase: "checking", primaryLabel: "Checking…", blocked: true, retry }
        : {
          phase: "ready",
          primaryLabel: hasReadFailure || plan === null
            ? "Continue"
            : plan.selectedCount === 0 ? "Skip invites" : "Review",
          blocked: false,
          retry,
        };

  useEffect(() => {
    onPlanChange?.(plan, quoteIsCurrent ? quote : null, navigation);
  }, [
    ambiguous,
    desiredIds,
    dirtyDescription,
    navigation.blocked,
    navigation.phase,
    navigation.primaryLabel,
    onPlanChange,
    plan,
    quote,
    quoteIsCurrent,
    saveError,
  ]);

  useEffect(() => {
    if (!enabled || eventId === null) return;
    captureWizardInvite("wizard_invite_step_viewed", {
      offering_kind: eventType,
      selection_revision: plan?.selectionRevision,
      selected_count: plan?.selectedCount,
    });
  }, [brandId, enabled, eventId, eventType]);

  useEffect(() => {
    if (quoteIsCurrent && quote && observedQuote.current !== quote.quoteHash) {
      observedQuote.current = quote.quoteHash;
      captureWizardInvite("wizard_invite_quote_loaded", {
        offering_kind: eventType,
        selection_revision: quote.selectionRevision,
        selected_count: quote.selectedCount,
        can_receive: quote.canReceiveCount,
        skipped: quote.skippedCount,
        email_count: quote.perChannelReachable.email,
        text_count: quote.perChannelReachable.sms,
        mingla_count: quote.perChannelReachable.push,
        amount_minor: quote.estimatedCostMinor,
      });
    }
  }, [eventType, quote, quoteIsCurrent]);

  useEffect(() => {
    if (model.quote.isError) {
      captureWizardInvite("wizard_invite_quote_failed", {
        offering_kind: eventType,
        selection_revision: plan?.selectionRevision,
        error_code: "quote_unavailable",
      });
    }
  }, [eventType, model.quote.failureCount, model.quote.isError, plan?.selectionRevision]);

  /** #4273 — the saved sources with the "Choose people" edits folded in. */
  function peopleSelection(ids: string[]): WizardInviteSelection {
    return wizardInviteSelection(
      applyWizardInvitePeopleEdits(persistedSources, persistedIds, ids),
      channels,
    );
  }

  /** #4273 — every other source and the methods stay as they are. */
  function toggleSource(key: WizardInviteSourceKey, description: string) {
    void persistSelection(
      wizardInviteSelection(toggleWizardInviteSource(persistedSources, key), channels),
      null,
      description,
      false,
    );
  }

  // #4764 — over the text limit the step splits: Email and Push join the plan
  // once per selection so everyone past the limit is still invited.
  const splitAppliedFor = React.useRef<string | null>(null);
  const applyTextLimitSplit = React.useCallback(() => {
    if (!plan || isSaving || plan.state === "locked") return;
    const next = splitChannelsForTextLimit(channels);
    const key = `${plan.selectionRevision}`;
    if (next === null || splitAppliedFor.current === key) return;
    splitAppliedFor.current = key;
    void persistSelection(wizardInviteSelection(persistedSources, next), null, "Unsaved delivery methods", false);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plan, isSaving, channels, persistedSources]);

  function toggleChannel(channel: WizardInviteChannel) {
    const next = toggleWizardInviteChannel(channels, channel);
    // At least one method stays on; the last ticked chip is disabled anyway.
    if (next === null) return;
    void persistSelection(
      wizardInviteSelection(persistedSources, next),
      null,
      "Unsaved delivery methods",
      false,
    );
  }

  async function persistSelection(
    selection: WizardInviteSelection,
    localDesired: string[] | null,
    description: string | null,
    exactRetry: boolean,
  ): Promise<boolean> {
    if (!plan || isSaving || plan.state === "locked") return false;
    const normalized: WizardInviteSelection = {
      includeEveryone: selection.includeEveryone,
      includeFollowers: selection.includeFollowers,
      includeFriendsOfFollowers: selection.includeFriendsOfFollowers,
      manualGroupIds: sortedUnique(selection.manualGroupIds),
      personIds: sortedUnique(selection.personIds),
      excludedPersonIds: sortedUnique(selection.excludedPersonIds),
      ...(selection.deliveryChannels
        ? { deliveryChannels: [...new Set(selection.deliveryChannels)].sort() }
        : {}),
    };
    const key = JSON.stringify([plan.selectionRevision, normalized]);
    if (localDesired !== null) setDesiredIds(sortedUnique(localDesired));
    if (description !== null) setDirtyDescription(description);
    setSaveError(null);
    try {
      // #4656 — the request id is minted INSIDE the try: with no secure random
      // source it throws a WizardInvitePlanError that lands in saveError below,
      // instead of rejecting a `void persistSelection(...)` promise unseen.
      if (!exactRetry || pendingReceipt.current?.key !== key) {
        pendingReceipt.current = {
          key,
          id: createWizardInviteRequestId(),
          selection: normalized,
          expectedRevision: plan.selectionRevision,
        };
      }
      const receipt = pendingReceipt.current;
      if (receipt === null) return false;
      const next = await model.replace.mutateAsync({
        selection: receipt.selection,
        expectedRevision: receipt.expectedRevision,
        clientRequestId: receipt.id,
      });
      pendingReceipt.current = null;
      setAmbiguous(false);
      setDesiredIds(null);
      setDirtyDescription(null);
      captureWizardInvite("wizard_invite_plan_saved", {
        offering_kind: eventType,
        selection_revision: next.selectionRevision,
        selected_count: next.selectedCount,
      });
      return true;
    } catch (error) {
      let next: Awaited<ReturnType<typeof model.refreshAuthoritative>> | null = null;
      let hydrationError: unknown = null;
      try {
        next = await model.refreshAuthoritative();
      } catch (caught) {
        hydrationError = caught;
      }
      const lostAccess = accessFailureFor(error) ?? accessFailureFor(hydrationError);
      if (lostAccess !== null) {
        setAccessFailure(lostAccess);
        setAmbiguous(false);
        return false;
      }
      const authoritative = sortedUnique(next?.plan.brandPersonIds ?? []);
      const intended = localDesired === null ? null : sortedUnique(localDesired);
      if (next && intended !== null && sameIds(authoritative, intended)) {
        pendingReceipt.current = null;
        setAmbiguous(false);
        setDesiredIds(null);
        setDirtyDescription(null);
        setSaveError(null);
        return true;
      }
      const typed = error instanceof WizardInvitePlanError ? error : null;
      const definitive = typed !== null && !typed.retryable;
      if (typed?.code === "wizard_invite_revision_conflict") {
        setAmbiguous(false);
        setStaleConflict(true);
        captureWizardInvite("wizard_invite_plan_stale", {
          offering_kind: eventType,
          selection_revision: typed.currentRevision ?? undefined,
        });
      } else {
        setAmbiguous(!definitive);
      }
      setSaveError(
        typed?.code === "wizard_invite_selection_too_large"
          ? "You can invite up to 500 people. Remove someone before adding more."
          : typed?.code === "wizard_invite_revision_conflict"
            ? "Your invite selection changed elsewhere. Review the refreshed selection before retrying your retained choice."
          : "We couldn’t save that selection. It is still here and has not been discarded.",
      );
      captureWizardInvite("wizard_invite_plan_save_failed", {
        offering_kind: eventType,
        selection_revision: typed?.currentRevision ?? plan.selectionRevision,
        selected_count: intended?.length,
        error_code: typed?.code ?? "temporarily_unavailable",
      });
      return false;
    }
  }

  const openPicker = () => {
    setDesiredIds(persistedIds);
    setDirtyDescription(null);
    setSaveError(null);
    setAmbiguous(false);
    setStaleConflict(false);
    pendingReceipt.current = null;
    setPickerOpen(true);
  };
  const togglePerson = (personId: string) => {
    if (ambiguous) return;
    const next = new Set(visibleIds);
    if (next.has(personId)) next.delete(personId);
    else next.add(personId);
    setDesiredIds(sortedUnique([...next]));
    setDirtyDescription("Unsaved people selection");
    setSaveError(null);
  };
  const savePicker = async () => {
    if (ambiguous) {
      retry();
      return;
    }
    if (!isDirty) {
      setDesiredIds(null);
      setPickerOpen(false);
      return;
    }
    const saved = await persistSelection(
      peopleSelection(visibleIds),
      visibleIds,
      dirtyDescription,
      false,
    );
    if (saved) setPickerOpen(false);
  };

  const addPeopleToSelection = async (added: { brandPersonIds: string[]; withPhone: string[] }) => {
    if (added.brandPersonIds.length === 0) return;
    const next = selectionAfterContactsAdded(persistedSources, persistedIds, channels, added);
    const saved = await persistSelection(next.selection, next.ids, "Unsaved people selection", false);
    if (saved) setAddedBanner(addedAndSelectedBanner(added.brandPersonIds.length));
  };

  if (!enabled) return null;
  if (eventId === null) {
    return <InviteStepState title="Save the basics first" description="Your invite selection attaches to the saved draft." />;
  }
  if (model.plan.isPending) {
    return <View style={styles.center}><ActivityIndicator color={color.text1} /><Text style={styles.muted}>Loading your saved selection…</Text></View>;
  }
  const resolvedAccessFailure = accessFailure ?? accessFailureFor(model.plan.error) ??
    accessFailureFor(model.quote.error);
  if (resolvedAccessFailure === "authentication") {
    return <InviteStepState title="Your session expired" description="Sign in again before continuing with this protected draft."
      actionLabel="Sign in again" onAction={onReauthenticate} />;
  }
  if (resolvedAccessFailure === "permission") {
    return <InviteStepState title="Your access changed" description="You no longer have access to invite people for this draft."
      actionLabel="Leave this flow" onAction={onProtectedFlowExit} />;
  }
  if (model.plan.isError || plan === null) {
    return <InviteStepState title="We couldn’t load your invite list"
      description="Try again, or continue without changing invites. Publish checks your invites again."
      actionLabel="Try again" onAction={() => void model.refreshAuthoritative().catch(() => undefined)} />;
  }

  return (
    <View style={styles.root} testID={`invite-people-${eventType}`}>
      {showHeader ? <>
        <Text accessibilityRole="header" style={styles.title}>Invite people</Text>
        <Text style={styles.subtitle}>
          Choose who to invite. Nothing sends until this{" "}
          {OFFERING_LABEL[eventType]} is published.
        </Text>
      </> : null}
      <View style={styles.trustBanner} accessibilityRole="summary">
        <Text style={styles.trustTitle}>Nothing sends yet</Text>
        <Text style={styles.trustBody}>Your selections stay with this draft.</Text>
      </View>
      {addedBanner ? <Text accessibilityRole="alert" style={styles.addedBanner} testID="invite-contacts-added-banner">{addedBanner}</Text> : null}
      {bookCount === 0 ? (
        <View style={styles.emptyBookCard} testID="invite-empty-book-card">
          <Text style={styles.sourceTitle}>{EMPTY_BOOK_TITLE}</Text>
          <Text style={styles.muted}>{phoneContacts ? EMPTY_BOOK_BODY_PHONE : EMPTY_BOOK_BODY_WEB}</Text>
          <Button label={phoneContacts ? ADD_FROM_MY_CONTACTS : IMPORT_A_FILE} fullWidth
            disabled={isSaving || plan.state === "locked"}
            onPress={() => (phoneContacts ? setContactsOpen(true) : setImportOpen(true))}
            testID="invite-empty-book-primary" />
          {!phoneContacts ? <Text style={styles.muted}>{PHONE_CONTACTS_IN_APP}</Text> : null}
        </View>
      ) : phoneContacts ? (
        <Pressable accessibilityRole="button" accessibilityLabel={ADD_FROM_MY_CONTACTS} testID="invite-source-contacts"
          disabled={isSaving || plan.state === "locked"} onPress={() => setContactsOpen(true)}
          style={[styles.sourceRow, styles.checkRow]}>
          <View style={styles.flex}><Text style={styles.sourceTitle}>{ADD_FROM_MY_CONTACTS}</Text>
            <Text style={styles.muted}>{PICK_FROM_PHONE}</Text></View>
          <Text style={styles.muted} accessibilityElementsHidden>›</Text>
        </Pressable>
      ) : null}
      <InviteSourcePicker
        bookCount={bookCount}
        groups={model.groups.data ?? []}
        groupsPending={model.groups.isPending}
        groupsError={model.groups.isError}
        onRetryGroups={() => void model.groups.refetch()}
        friendsOfFollowers={friendsOfFollowersRowAvailability({
          pending: model.circle.isPending,
          error: model.circle.isError,
          summary: model.circle.data,
        })}
        selectedCount={isDirty ? visibleIds.length : plan.selectedCount}
        bookSelectedCount={isDirty ? visibleIds.length : plan.bookSelectedCount}
        sources={persistedSources}
        followersDetail={followersRowDetail(
          followerCount.isError ? undefined : followerCount.data,
          followersOutsideBook(model.circle.data),
        )}
        disabled={isSaving || plan.state === "locked" || ambiguous}
        onToggleEveryone={() => toggleSource("everyone", "Unsaved Everyone in Your Book selection")}
        onToggleFollowers={() => toggleSource("followers", "Unsaved Followers selection")}
        onToggleFriendsOfFollowers={() =>
          toggleSource("friendsOfFollowers", "Unsaved Friends of followers selection")}
        onToggleGroup={(groupId, groupName) => void persistSelection(
          wizardInviteSelection(toggleWizardInviteGroup(persistedSources, groupId), channels),
          null,
          `Unsaved ${groupName} group selection`,
          false,
        )}
        onChoosePeople={openPicker}
      />
      <InviteMethodChips channels={channels}
        disabled={isSaving || plan.state === "locked" || ambiguous}
        onToggle={toggleChannel} />
      {hasQueryClient && channels.includes("sms") ? (
        <React.Suspense fallback={null}><InviteTextAllowanceLine brandId={brandId} channels={channels}
          smsReachable={quoteIsCurrent ? quote?.perChannelReachable.sms ?? null : null}
          onSplitNeeded={applyTextLimitSplit} /></React.Suspense>
      ) : null}
      <InviteSelectionSummary
        selectedCount={isDirty ? visibleIds.length : plan.selectedCount}
        accountCount={isDirty ? 0 : plan.accountRecipientCount}
        people={people.filter((person) => visibleSelected.has(person.personId))}
        saving={isSaving}
        dirty={isDirty || dirtyDescription !== null}
        onClear={() => void persistSelection(
          wizardInviteSelection(EMPTY_WIZARD_INVITE_SOURCES, channels),
          [],
          "Unsaved cleared selection",
          false,
        )}
      />
      {dirtyDescription ? <Text accessibilityRole="alert" style={styles.dirty}>{dirtyDescription}</Text> : null}
      <InviteQuoteCard quote={quoteIsCurrent ? quote : null} loading={isChecking} error={model.quote.isError}
        channels={channels} onRetry={() => void model.refreshAuthoritative().catch(() => undefined)} />
      {saveError ? <View style={styles.inlineError}><Text accessibilityRole="alert" style={styles.error}>{saveError}</Text>
        {staleConflict ? <Button label="Review changed selection" size="sm" variant="secondary"
          onPress={() => { setPickerOpen(true); setStaleConflict(false); }} /> : null}</View> : null}
      <PeoplePickerSheet
        visible={pickerOpen}
        onClose={() => { if (!isSaving) setPickerOpen(false); }}
        search={search}
        onSearch={setSearch}
        people={people}
        selected={visibleSelected}
        bookCount={bookCount}
        filteredCount={model.people.data?.pages[0]?.filteredTotal ?? null}
        pending={model.people.isPending}
        error={model.people.isError}
        loadingMore={model.people.isFetchingNextPage}
        hasMore={model.people.hasNextPage}
        disabled={isSaving || plan.state === "locked" || ambiguous}
        onLoadMore={() => void model.people.fetchNextPage()}
        onRetry={() => void model.people.refetch()}
        onToggle={togglePerson}
        onDone={() => void savePicker()}
        selectedCount={visibleIds.length}
        saving={isSaving}
        errorMessage={saveError}
      />
      {phoneContacts && contactsOpen ? (
        <React.Suspense fallback={null}><CreatorContactsFlow visible={contactsOpen} brandId={brandId}
          brandName={brandName} mode="creator"
          event={{ id: eventId, name: offeringName ?? `this ${OFFERING_LABEL[eventType]}`, dateLabel: dateLabel ?? "", isDraft: true }}
          onClose={() => setContactsOpen(false)}
          onAdded={(r) => { setContactsOpen(false); void addPeopleToSelection(r); }}
          // sheet-handoff-ok: the contacts flow unmounts with its Modal (ORCH-0862 proved conditional unmount clears the window); no onDismissed exists on an unmounted surface
          onImportFile={() => { setContactsOpen(false); setImportOpen(true); }} /></React.Suspense>
      ) : null}
      <ContactImportSheet visible={importOpen} brandId={brandId} onClose={() => setImportOpen(false)}
        onDone={(ids) => { void model.people.refetch(); void addPeopleToSelection({ brandPersonIds: ids, withPhone: [] }); }} />
    </View>
  );
}

export function InviteSourcePicker(props: {
  bookCount: number | null;
  groups: ManualGroupSummary[];
  groupsPending?: boolean;
  groupsError?: boolean;
  onRetryGroups?: () => void;
  /** Omitted only by legacy callers; treated as unavailable (never a dead tap). */
  friendsOfFollowers?: CircleRowAvailability;
  selectedCount: number;
  /** Your Book people in the selection (drives the Select all mixed state). */
  bookSelectedCount?: number;
  /** #4273 — which sources are ticked; they combine. */
  sources?: WizardInviteSources;
  followersDetail?: string;
  disabled: boolean;
  onToggleEveryone: () => void;
  onToggleFollowers: () => void;
  onToggleFriendsOfFollowers: () => void;
  onToggleGroup: (groupId: string, groupName: string) => void;
  onChoosePeople: () => void;
}) {
  const sources = props.sources ?? EMPTY_WIZARD_INVITE_SOURCES;
  const bookSelected = props.bookSelectedCount ?? props.selectedCount;
  // Ticked only when Everyone is a source; some Book people chosen another way
  // (or hand-removed from Everyone) reads as partly ticked.
  const everyoneChecked: boolean | "mixed" = sources.includeEveryone
    ? (sources.excludedPersonIds.length > 0 ? "mixed" : true)
    : bookSelected > 0 ? "mixed" : false;
  const friendsRow = props.friendsOfFollowers ??
    { available: false, detail: FRIENDS_OF_FOLLOWERS_UNAVAILABLE };
  return (
    <View style={styles.sourceCard}>
      <SourceCheckRow testID="invite-source-everyone" accessibilityLabel="Select all"
        title="Everyone in Your Book"
        detail={props.bookCount === null ? "Checking count…" : `${props.bookCount} active people`}
        checked={everyoneChecked} disabled={props.disabled} onPress={props.onToggleEveryone} />
      <View style={styles.divider} />
      <SourceCheckRow testID="invite-source-followers" title="Followers"
        detail={props.followersDetail ?? followersRowDetail(null)}
        checked={sources.includeFollowers} disabled={props.disabled}
        onPress={props.onToggleFollowers} />
      <SourceCheckRow testID="invite-source-friends-of-followers" title="Friends of followers"
        detail={friendsRow.detail} checked={sources.includeFriendsOfFollowers}
        // A ticked row stays untickable even after the audience goes away.
        disabled={props.disabled || (!friendsRow.available && !sources.includeFriendsOfFollowers)}
        onPress={props.onToggleFriendsOfFollowers} />
      <View style={styles.divider} />
      <Text style={styles.sourceTitle}>Saved groups</Text>
      {props.groupsPending ? <Text style={styles.muted}>Loading saved groups…</Text> :
        props.groupsError ? <View style={styles.inlineError}><Text style={styles.error}>Saved groups are unavailable.</Text>
          {props.onRetryGroups ? <Button label="Retry saved groups" size="sm" variant="secondary"
            onPress={props.onRetryGroups} /> : null}</View> :
        props.groups.length === 0 ? <Text style={styles.muted}>No saved manual groups yet.</Text> :
        props.groups.map((group) => <SourceCheckRow key={group.groupId}
          testID={`invite-source-group-${group.groupId}`} title={group.name}
          detail={`${group.memberCount} people`}
          checked={sources.manualGroupIds.includes(group.groupId)} disabled={props.disabled}
          onPress={() => props.onToggleGroup(group.groupId, group.name)} />)}
      <View style={styles.divider} />
      <SourceRow title="Choose people" detail={`${props.selectedCount} selected`}
        action={props.selectedCount === 0 ? "Choose people" : "Edit selection"}
        disabled={props.disabled} onPress={props.onChoosePeople} />
    </View>
  );
}

function SourceRow(props: { title: string; detail: string; action: string; disabled: boolean; onPress: () => void }) {
  return <View style={styles.sourceRow}><View style={styles.flex}><Text style={styles.sourceTitle}>{props.title}</Text>
    <Text style={styles.muted}>{props.detail}</Text></View><Button label={props.action} size="sm" variant="secondary"
      disabled={props.disabled} onPress={props.onPress} /></View>;
}

/** #4273 — a whole-row tick box; ticks combine instead of replacing each other. */
function SourceCheckRow(props: {
  title: string;
  detail: string;
  checked: boolean | "mixed";
  disabled: boolean;
  onPress: () => void;
  accessibilityLabel?: string;
  testID?: string;
}) {
  const on = props.checked !== false;
  return <Pressable testID={props.testID} accessibilityRole="checkbox"
    accessibilityLabel={props.accessibilityLabel ?? props.title}
    accessibilityHint={props.accessibilityLabel ? props.title : undefined}
    accessibilityState={{ checked: props.checked, disabled: props.disabled }}
    aria-checked={props.checked} aria-disabled={props.disabled}
    disabled={props.disabled} onPress={props.onPress}
    style={[styles.sourceRow, styles.checkRow, on && styles.checkRowOn, props.disabled && styles.checkRowDisabled]}>
    <View style={[styles.checkBox, on && styles.checkBoxOn]}>
      <Text style={styles.checkMark}>{props.checked === "mixed" ? "–" : props.checked ? "✓" : ""}</Text>
    </View>
    <View style={styles.flex}><Text style={styles.sourceTitle}>{props.title}</Text>
      <Text style={styles.muted}>{props.detail}</Text></View>
  </Pressable>;
}

/** #4273 — "How to reach them". At least one method stays ticked. */
export function InviteMethodChips(props: {
  channels: readonly WizardInviteChannel[];
  disabled: boolean;
  onToggle: (channel: WizardInviteChannel) => void;
}) {
  return <View style={styles.methodBlock}>
    <Text style={styles.methodLabel} accessibilityRole="header">HOW TO REACH THEM</Text>
    <View style={styles.methodRow} accessibilityRole="none">
      {WIZARD_INVITE_CHANNEL_ORDER.map((channel) => {
        const on = props.channels.includes(channel);
        const last = on && props.channels.length === 1;
        const disabled = props.disabled || last;
        return <Pressable key={channel} testID={`invite-method-${channel}`} accessibilityRole="checkbox"
          accessibilityLabel={WIZARD_INVITE_CHANNEL_LABEL[channel]}
          accessibilityHint={last ? "At least one way to reach them stays on." : undefined}
          accessibilityState={{ checked: on, disabled }} aria-checked={on} aria-disabled={disabled}
          disabled={disabled} onPress={() => props.onToggle(channel)}
          style={[styles.methodChip, on && styles.methodChipOn, disabled && styles.checkRowDisabled]}>
          <Text style={[styles.methodChipText, on && styles.methodChipTextOn]}>
            {on ? `✓ ${WIZARD_INVITE_CHANNEL_LABEL[channel]}` : WIZARD_INVITE_CHANNEL_LABEL[channel]}
          </Text>
        </Pressable>;
      })}
    </View>
  </View>;
}

/** #4764 — reused by the guest-list / Blasts "Choose from Your Book". */
export function BookPeoplePickerSheet(props: React.ComponentProps<typeof PeoplePickerSheet>) {
  return <PeoplePickerSheet {...props} />;
}

function PeoplePickerSheet(props: {
  visible: boolean;
  onClose: () => void;
  search: string;
  onSearch: (value: string) => void;
  people: BrandPersonSummary[];
  selected: Set<string>;
  bookCount: number | null;
  filteredCount: number | null;
  pending: boolean;
  error: boolean;
  loadingMore: boolean;
  hasMore: boolean;
  disabled: boolean;
  onLoadMore: () => void;
  onRetry: () => void;
  onToggle: (personId: string) => void;
  onDone: () => void;
  selectedCount: number;
  saving: boolean;
  errorMessage: string | null;
}) {
  const noBook = props.bookCount === 0;
  const noMatch = !noBook && props.search.trim().length > 0 && props.filteredCount === 0;
  return (
    <Sheet visible={props.visible} onClose={props.onClose} snapPoint="full" testID="wizard-invite-people-sheet">
      <View style={styles.sheetRoot}>
        <View style={styles.sheetHeader}>
          <Text style={styles.title}>Choose people</Text>
          <Text style={styles.muted}>Select active people from Your Book.</Text>
          <TextInput
            value={props.search}
            onChangeText={props.onSearch}
            placeholder="Search by name, email, or phone"
            placeholderTextColor={color.text3}
            accessibilityLabel="Search by name, email, or phone"
            style={styles.search}
          />
        </View>
        <ScrollView style={styles.peopleScroll} contentContainerStyle={styles.peopleContent} keyboardShouldPersistTaps="handled">
          {props.pending ? <ActivityIndicator color={color.text1} /> :
            props.error ? <View style={styles.inlineError}><Text style={styles.error}>People are unavailable.</Text>
              <Button label="Retry people" size="sm" variant="secondary" onPress={props.onRetry} /></View> :
              noBook ? <Text style={styles.muted}>Your Book is empty. Add people from your phone or a file first.</Text> :
                noMatch ? <Text style={styles.muted}>No people match this search.</Text> :
                  props.people.map((person) => (
                    <PersonRow key={person.personId} person={person} selected={props.selected.has(person.personId)}
                      disabled={props.disabled} onPress={() => props.onToggle(person.personId)} />
                  ))}
          {props.hasMore ? <Button label={props.loadingMore ? "Loading…" : "Load more"} variant="secondary"
            disabled={props.loadingMore} onPress={props.onLoadMore} /> : null}
        </ScrollView>
        <View style={styles.sheetFooter}>
          {props.errorMessage ? <Text accessibilityRole="alert" style={styles.error}>{props.errorMessage}</Text> : null}
          <Button label={`Done · ${props.selectedCount} selected`} loading={props.saving}
            disabled={props.saving} onPress={props.onDone} />
        </View>
      </View>
    </Sheet>
  );
}

function PersonRow(props: { person: BrandPersonSummary; selected: boolean; disabled: boolean; onPress: () => void }) {
  const contact = props.person.contacts.find((item) => item.isPrimary) ?? props.person.contacts[0];
  return <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: props.selected, disabled: props.disabled }}
    accessibilityLabel={contact?.value ? `${props.person.displayName}, ${contact.value}` : props.person.displayName}
    aria-checked={props.selected}
    disabled={props.disabled} onPress={props.onPress} style={[styles.personRow, props.selected && styles.personSelected]}>
    <View style={[styles.avatar, props.selected && styles.avatarSelected]}><AvatarLetters style={styles.avatarText}>
      {props.person.displayName.trim().slice(0, 1).toUpperCase()}</AvatarLetters></View>
    <View style={styles.flex}><Text style={styles.personName}>{props.person.displayName}</Text>
      <Text numberOfLines={1} style={styles.muted}>{contact?.value ?? "Mingla account"}</Text></View>
    <Text style={[styles.check, props.selected && styles.checkSelected]}>{props.selected ? "✓" : "+"}</Text>
  </Pressable>;
}

export function InviteSelectionSummary(props: {
  selectedCount: number;
  /** Followers outside Your Book, reached through their Mingla account. */
  accountCount?: number;
  people: BrandPersonSummary[];
  saving: boolean;
  dirty: boolean;
  onClear: () => void;
}) {
  return <View style={styles.summaryCard}><View style={styles.flex}><Text style={styles.sectionTitle}>
    {props.selectedCount === 0 ? "No one selected" : `${props.selectedCount} selected`}</Text>
    <View style={styles.avatarStack}>{props.people.slice(0, 5).map((person) => <View key={person.personId} style={styles.smallAvatar}>
      <AvatarLetters style={styles.smallAvatarText}>{person.displayName.slice(0, 1).toUpperCase()}</AvatarLetters></View>)}</View>
    {(props.accountCount ?? 0) > 0 ? <Text style={styles.muted}>
      {`Includes ${props.accountCount} ${props.accountCount === 1 ? "follower" : "followers"} reached through Mingla. Their contact details stay private.`}
    </Text> : null}
    {props.dirty ? <Text style={styles.dirty}>Unsaved</Text> : null}</View>
    {props.selectedCount > 0 ? <Button label={props.saving ? "Saving…" : "Clear all"} size="sm" variant="ghost"
      disabled={props.saving} onPress={props.onClear} /> : null}</View>;
}

export function InviteQuoteCard(props: {
  quote: WizardInviteQuote | null;
  loading: boolean;
  error: boolean;
  /** #4273 — the ticked methods; the line and the text cost follow them. */
  channels?: readonly WizardInviteChannel[] | null;
  /** #4420 — re-reads the estimate; the step still lets the host continue. */
  onRetry?: () => void;
}) {
  if (props.loading) return <View style={styles.quoteCard}><Text style={styles.sectionTitle}>Invite delivery</Text><Text style={styles.muted}>Checking…</Text></View>;
  if (props.error || props.quote === null) return <View style={styles.quoteCard} testID="invite-quote-unavailable"><Text style={styles.sectionTitle}>Invite delivery</Text>
    <Text accessibilityRole="alert" style={styles.error}>Delivery estimate unavailable. You can continue; Publish checks it again.</Text>
    {props.onRetry ? <Button label="Try again" size="sm" variant="secondary" onPress={props.onRetry} /> : null}</View>;
  const q = props.quote;
  const channels = props.channels ?? null;
  const textChosen = channels === null || channels.includes("sms");
  return <View style={styles.quoteCard}><Text style={styles.sectionTitle}>Invite delivery</Text>
    <View style={styles.metricRow}><Metric label="Selected" value={q.selectedCount} /><Metric label="Can receive" value={q.canReceiveCount} />
      <Metric label="Skipped" value={q.skippedCount} /></View>
    {q.selectedCount > 0 && q.canReceiveCount === 0 ? <Text style={styles.zeroReachable}>
      No selected people can receive an invite right now. You can still publish without sending invitations.
    </Text> : null}
    <Text style={styles.channelText}>{wizardInviteChannelLine(q.perChannelReachable, channels)}</Text>
    {/* #4273 — skipped with its own reason, not an unavailable estimate. */}
    {textChosen && (q.unpricedSmsCount ?? 0) > 0 ? <Text style={styles.muted} testID="invite-quote-unpriced">
      {`${q.unpricedSmsCount} ${q.unpricedSmsCount === 1 ? "person" : "people"} can't be texted: Mingla can't text their country yet.`}
    </Text> : null}
    <Text style={styles.cost}>{textChosen && q.estimatedCostMinor > 0 ? `Estimated text cost ${formatWizardInviteMoney(q.estimatedCostMinor, q.currency)}` : "No paid-channel cost"}</Text>
  </View>;
}

function Metric({ label, value }: { label: string; value: number }) {
  return <View style={styles.metric}><Text style={styles.metricValue}>{value}</Text><Text style={styles.muted}>{label}</Text></View>;
}

export function InvitePlanReviewSummary(props: {
  plan: WizardInvitePlan | null;
  quote: WizardInviteQuote | null;
  /** #4420 — people are invited and their delivery estimate failed. */
  estimateFailed?: boolean;
  /** #4420 — the saved invite list failed to load. */
  listFailed?: boolean;
  onRetry?: () => void;
}) {
  if (props.listFailed === true) return <View style={styles.reviewSummary} testID="invite-review-list-failed"><Text style={styles.sectionTitle}>Invites</Text>
    <Text accessibilityRole="alert" style={styles.error}>We couldn't load your invite list. Publish waits for it so no invitation is lost. Try again.</Text>
    {props.onRetry ? <Button label="Try again" size="sm" variant="secondary" onPress={props.onRetry} /> : null}</View>;
  if (!props.plan || props.plan.selectedCount === 0) return <View style={styles.reviewSummary}><Text style={styles.sectionTitle}>Invites</Text><Text style={styles.muted}>No invitations planned.</Text></View>;
  // #4420 — say why Publish waits, and offer the fix, instead of a silently
  // disabled Publish.
  if (props.estimateFailed === true) return <View style={styles.reviewSummary} testID="invite-review-estimate-failed"><Text style={styles.sectionTitle}>Invites</Text>
    <Text accessibilityRole="alert" style={styles.error}>
      {`We couldn't check invite delivery for ${props.plan.selectedCount} ${props.plan.selectedCount === 1 ? "person" : "people"}. Publish waits for it. Try again, or remove the invites to publish without them.`}
    </Text>
    {props.onRetry ? <Button label="Try again" size="sm" variant="secondary" onPress={props.onRetry} /> : null}</View>;
  return <View style={styles.reviewSummary}><Text style={styles.sectionTitle}>Invites</Text>
    <Text style={styles.personName}>{props.quote ? `${props.quote.canReceiveCount} can receive` : "Checking delivery…"}</Text>
    <Text style={styles.muted}>{props.quote ? `${props.quote.skippedCount} skipped · ${props.plan.selectedCount} selected` : "Publish is unavailable until the latest estimate loads."}</Text>
    {props.quote?.canReceiveCount === 0 ? <Text style={styles.zeroReachable}>
      No selected people can receive an invite right now. Publish without invitations if you want the offering to go live.
    </Text> : null}</View>;
}

export function InvitePeoplePublishConfirmation(props: {
  visible: boolean;
  eventType: WizardOfferingType;
  plan: WizardInvitePlan | null;
  quote: WizardInviteQuote | null;
  publishing: boolean;
  errorMessage?: string | null;
  onClose: () => void;
  onConfirm: () => void | Promise<void>;
}) {
  const selected = props.plan?.selectedCount ?? 0;
  const canReceive = props.quote?.canReceiveCount ?? 0;
  const skipped = props.quote?.skippedCount ?? 0;
  const confirmationKey = props.visible && props.plan && props.quote
    ? `${props.plan.selectionRevision}:${props.quote.quoteHash}:${canReceive}:${skipped}` : null;
  const openedKey = useRef<string | null>(null);
  useEffect(() => {
    if (!props.visible) {
      openedKey.current = null;
      return;
    }
    if (confirmationKey === null) return;
    if (openedKey.current === null) openedKey.current = confirmationKey;
    else if (openedKey.current !== confirmationKey) props.onClose();
  }, [confirmationKey, props.onClose, props.visible]);
  const estimate = props.quote && props.quote.estimatedCostMinor > 0
    ? ` Estimated text cost: ${formatWizardInviteMoney(props.quote.estimatedCostMinor, props.quote.currency)}.` : "";
  const zeroReachable = selected > 0 && canReceive === 0;
  const description = zeroReachable
    ? `This ${OFFERING_LABEL[props.eventType]} and its link go live first. No selected people can receive an invite right now, so no invitations will be sent.${estimate}`
    : `This ${OFFERING_LABEL[props.eventType]} and its link go live first. ${canReceive} ${canReceive === 1 ? "invite is" : "invites are"} queued only after publication succeeds; ${skipped} selected ${skipped === 1 ? "person is" : "people are"} skipped.${estimate}`;
  return <ConfirmDialog visible={props.visible} onClose={props.onClose} onConfirm={() => {
    captureWizardInvite("wizard_invite_publish_confirmed", {
      offering_kind: props.eventType,
      selection_revision: props.plan?.selectionRevision,
      selected_count: selected,
      can_receive: canReceive,
      skipped,
      amount_minor: props.quote?.estimatedCostMinor,
    });
    return props.onConfirm();
  }}
    title={`Publish ${OFFERING_LABEL[props.eventType]} and send ${canReceive} ${canReceive === 1 ? "invite" : "invites"}?`}
    description={description}
    confirmLabel={zeroReachable ? "Publish without invites" : `Publish & invite ${canReceive}`}
    cancelLabel="Keep reviewing" confirmLoading={props.publishing}
    confirmDisabled={selected > 0 && props.quote === null} closeDisabled={props.publishing}
    errorMessage={props.errorMessage ?? null} testID={`publish-${props.eventType}-with-invites`} />;
}

function InviteStepState(props: { title: string; description: string; actionLabel?: string; onAction?: () => void }) {
  return <View style={styles.center}><Text style={styles.title}>{props.title}</Text><Text style={styles.muted}>{props.description}</Text>
    {props.actionLabel && props.onAction ? <Button label={props.actionLabel} onPress={props.onAction} variant="secondary" /> : null}</View>;
}

const styles = StyleSheet.create({
  root: { gap: space[4], width: "100%" },
  center: { minHeight: 220, alignItems: "center", justifyContent: "center", gap: space[2] },
  title: { ...type.h1, color: color.text1 },
  subtitle: { ...type.body, color: color.text2 },
  trustBanner: { borderRadius: radius.sm, borderWidth: 1, borderColor: color.line, backgroundColor: color.successTint, padding: space[4] },
  trustTitle: { ...type.body, color: color.success, fontWeight: "700" },
  trustBody: { ...type.small, color: color.text2 },
  sourceCard: { borderRadius: radius.md, borderWidth: 1, borderColor: color.line, backgroundColor: color.fill.inset, padding: space[4], gap: space[2] },
  sourceRow: { flexDirection: "row", alignItems: "center", gap: space[2], minHeight: 64 },
  sourceTitle: { ...type.body, color: color.text1, fontWeight: "600" },
  divider: { height: StyleSheet.hairlineWidth, backgroundColor: color.line },
  checkRow: { borderRadius: radius.sm, paddingHorizontal: space[2] },
  checkRowOn: { backgroundColor: color.fill.tabOn },
  checkRowDisabled: { opacity: 0.5 },
  checkBox: { width: 22, height: 22, borderRadius: 6, borderWidth: 2, borderColor: color.line, alignItems: "center", justifyContent: "center" },
  checkBoxOn: { backgroundColor: color.paper, borderColor: color.paper },
  checkMark: { ...type.caption, color: color.ink, fontWeight: "700" },
  methodBlock: { gap: space[1] },
  methodLabel: { ...type.caption, color: color.text2, fontWeight: "700", letterSpacing: 0.6 },
  methodRow: { flexDirection: "row", flexWrap: "wrap", gap: space[2] },
  methodChip: { minHeight: 44, justifyContent: "center", borderRadius: radius.full, borderWidth: 1, borderColor: color.line, paddingHorizontal: space[4] },
  methodChipOn: { borderColor: color.paper, backgroundColor: color.fill.tabOn },
  methodChipText: { ...type.small, color: color.text2, fontWeight: "600" },
  methodChipTextOn: { color: color.text1 },
  summaryCard: { flexDirection: "row", alignItems: "center", borderRadius: radius.sm, backgroundColor: color.fill.tile, padding: space[4], gap: space[2] },
  avatarStack: { flexDirection: "row", marginTop: space[1] },
  smallAvatar: { width: 24, height: 24, marginRight: -6, borderRadius: 12, backgroundColor: color.paper, alignItems: "center", justifyContent: "center", borderWidth: 2, borderColor: color.line },
  smallAvatarText: { ...type.caption, color: color.ink, fontWeight: "700" },
  sectionTitle: { ...type.h1, color: color.text1 },
  search: { minHeight: 48, borderRadius: radius.sm, borderWidth: 1, borderColor: color.line, color: color.text1, paddingHorizontal: space[4], ...type.body },
  personRow: { minHeight: 64, flexDirection: "row", alignItems: "center", gap: space[2], padding: space[2], borderRadius: radius.sm },
  personSelected: { backgroundColor: color.fill.tabOn },
  avatar: { width: 40, height: 40, borderRadius: 20, backgroundColor: color.fill.tile, alignItems: "center", justifyContent: "center" },
  avatarSelected: { backgroundColor: color.paper },
  avatarText: { ...type.body, color: color.text1, fontWeight: "700" },
  personName: { ...type.body, color: color.text1, fontWeight: "600" },
  check: { ...type.h1, color: color.text3 },
  checkSelected: { color: color.text1 },
  quoteCard: { borderRadius: radius.md, borderWidth: 1, borderColor: color.line, backgroundColor: color.fill.inset, padding: space[4], gap: space[2] },
  metricRow: { flexDirection: "row", gap: space[6] },
  metric: { flex: 1 },
  metricValue: { ...type.h1, color: color.text1 },
  channelText: { ...type.small, color: color.text2 },
  cost: { ...type.small, color: color.text1, fontWeight: "600" },
  reviewSummary: { borderRadius: radius.sm, borderWidth: 1, borderColor: color.line, padding: space[4], gap: space[1] },
  sheetRoot: { flex: 1, minHeight: 0 },
  sheetHeader: { paddingBottom: space[4], gap: space[2] },
  peopleScroll: { flex: 1, minHeight: 0 },
  peopleContent: { paddingBottom: space[6], gap: space[1] },
  sheetFooter: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: color.line, paddingVertical: space[4], gap: space[2] },
  zeroReachable: { ...type.small, color: color.text1 },
  dirty: { ...type.small, color: color.text1, fontWeight: "600" },
  addedBanner: { ...type.small, color: color.text1, fontWeight: "600" },
  emptyBookCard: { gap: space[2], padding: space[4], borderRadius: radius.md, borderWidth: 1, borderColor: color.line },
  muted: { ...type.small, color: color.text2 },
  error: { ...type.small, color: color.errorText },
  inlineError: { gap: space[2], alignItems: "flex-start" },
  flex: { flex: 1 },
});

// ---------------------------------------------------------------------------
// #1780 [bundle budget] — the wizards' window onto the persisted plan.
//
// Every wizard needs the saved selection at RENDER time: to decide whether the
// Invite step is in the stepper at all, to show the Review summary, and to know
// whether Publish may light up. It used to get that by calling
// useOfferingInvitePlanSummary directly, which made all four wizards eager
// importers of the hook and, through it, of offeringInvitePlanService — so
// Metro kept both in `__common`, the payload every business-web visitor
// downloads. A module only leaves `__common` when EVERY eager importer stops
// importing it, so the hook call has to live on this side of the lazy boundary.
//
// This component is that boundary. It calls the same hook, with the same
// inputs, and reports each committed result upward. The wizard keeps the
// snapshot in state and reads it exactly as it read the hook's return value —
// the shape below is deliberately the hook's shape, so no derived expression in
// any wizard had to change.
//
// Behaviour is unchanged: one hook instance per wizard, as before; auth gating
// and the foreground-dedupe owner are the hook's, untouched. Until the chunk
// arrives the wizard holds PENDING_WIZARD_INVITE_SUMMARY, which reads as "still
// loading" — so every gate that depends on it (Publish readiness, the rollback
// step correction) stays CLOSED rather than opening on a value we do not have.
// ---------------------------------------------------------------------------

export interface WizardInvitePlanSummary {
  plan: {
    data: WizardInvitePlan | undefined;
    isPending: boolean;
    isFetching: boolean;
    isError: boolean;
  };
  quote: {
    data: WizardInviteQuote | undefined;
    isPending: boolean;
    isFetching: boolean;
    isError: boolean;
  };
  /**
   * The hook's own authoritative read, handed up with the snapshot so the
   * publish pre-check calls it exactly as it always did — synchronously, with
   * no extra await and no second code path. Reading the truth at the service
   * boundary is the hook's job and stays the hook's job.
   */
  refreshAuthoritative: () => Promise<{
    plan: WizardInvitePlan;
    quote: WizardInviteQuote | null;
  }>;
}

export function InvitePlanSummaryBridge(props: {
  eventId: string | null;
  enabled: boolean;
  quoteWhenEmpty?: boolean;
  onChange: (summary: WizardInvitePlanSummary) => void;
}): null {
  const summary = useOfferingInvitePlanSummary({
    eventId: props.eventId,
    enabled: props.enabled,
    quoteWhenEmpty: props.quoteWhenEmpty,
  });
  const { plan, quote } = summary;
  const { onChange } = props;
  // Report on every committed change of the fields the wizards actually read.
  useEffect(() => {
    onChange({
      plan: {
        data: plan.data,
        isPending: plan.isPending,
        isFetching: plan.isFetching,
        isError: plan.isError,
      },
      quote: {
        data: quote.data,
        isPending: quote.isPending,
        isFetching: quote.isFetching,
        isError: quote.isError,
      },
      refreshAuthoritative: summary.refreshAuthoritative,
    });
  }, [
    onChange, summary.refreshAuthoritative,
    plan.data, plan.isPending, plan.isFetching, plan.isError,
    quote.data, quote.isPending, quote.isFetching, quote.isError,
  ]);
  return null;
}

/*
 * #4764 — this chunk is the one on-intent chunk for invite UI on web, reached
 * only through loadInvitePeopleStep() (#1780). Expo's web build puts any module
 * two lazy chunks share into the eager `__common` chunk, so the guest-list /
 * Blasts invite entry, the text-invites sheet, the send progress card and the
 * guest list's Remove / Text from my phone actions all load from here, and
 * their shared services and copy stay off the boot path (#2099 / #3493).
 */
export { InvitePeopleController } from "./InvitePeopleEntry";
export { TextInvitesConfirmSheet } from "../../features/invites/textEveryone/TextInvitesConfirmSheet";
export { InviteSendProgressCard } from "../../features/invites/textEveryone/InviteSendProgressCard";
export { openTextFromMyPhone } from "../../features/invites/textEveryone/textFromMyPhone";
export { InviteSendError, removeInvite } from "../../services/offeringInviteSendService";
