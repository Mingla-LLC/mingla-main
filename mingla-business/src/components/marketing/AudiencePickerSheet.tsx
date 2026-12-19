/**
 * AudiencePickerSheet — the Blast composer's "Who gets this?" sheet (#4962).
 *
 * Multi-pick (the composer's `multiSelect`): three plain sections, each row a
 * tick, a name, one plain line and a count. "Your audience" (Your Book,
 * Followers, Friends of your followers), "Saved groups", "Past events".
 * Overlaps are handled once ("Nobody gets it twice"): Done shows the server's
 * de-duplicated total, never a sum of rows. Contact details never show: names
 * and totals only.
 *
 * Your Book can be filled from here (#4962 D12–D14): "Add from my contacts"
 * opens the phone-contacts flow on top of this sheet (rendered INSIDE it, the
 * sub-sheet rule); "Import a file" hands off to the composer, which saves the
 * draft and opens the CSV import, then reopens this sheet with `importReturn`.
 * People an import adds are ticked and a toast says so.
 *
 * Single pick (feature off) keeps the legacy list unchanged.
 *
 * MUST be rendered INSIDE the parent composer KAV — never as a Fragment
 * sibling. See `feedback_rn_sub_sheet_must_render_inside_parent.md`.
 */

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AccessibilityInfo,
  ActivityIndicator,
  Animated,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { Check, Plus } from "lucide-react-native";

import { Icon } from "../ui/Icon";
import { Sheet } from "../ui/Sheet";
import { Skeleton } from "../ui/Skeleton";
import { nextToastEntryId, useToastStore } from "../ui/toastStore";
import { useShareNetworkState } from "../ui/useShareNetworkState";
import { LazyPhoneContactsFlow } from "../../features/phone-contacts/LazyPhoneContactsFlow";
import { useCanUsePhoneContacts } from "../../features/phone-contacts/canUsePhoneContacts";
import { supabase } from "../../services/supabase";
import { getOrCreateMarketingBookAudience } from "../../services/marketing/marketingCampaignService";
import { getCombinedAudienceSummary } from "../../services/marketing/marketingCombinedAudienceService";
import { listEventAudiences } from "../../services/marketing/marketingAudienceService";
import { listEventInviteeAudiences } from "../../services/marketing/eventInviteeAudienceService";
import { inviteeAudienceOptions } from "../../features/marketing/inviteesAudience";
import {
  eventAudienceShape,
  eventRowMeta,
  eventRowName,
  pendingReviewNote,
  addingNote,
  type EventAudienceShape,
  pickerDoneLabel,
  sourceKeyForOption,
  type BlastChannel,
  type PickerCountState,
} from "../../features/marketing/blastSendModel";
import { color, radius, space, type } from "../../constants/designSystem";
import { useHostShellTheme, type HostTheme } from "../../hooks/useHostTheme";
import { useReducedMotionNative } from "../../hooks/useReducedMotionNative";
import { useResponsiveLayout } from "../../hooks/useResponsiveLayout";
import type { BrandCircleAvailabilityReason } from "../../types/brandCircleReach";
import { HapticFeedback } from "../../utils/hapticFeedback";
import { describeUserFacingError } from "../../utils/paidPublishGuards";

export type AudienceOptionKind =
  | "brand_buyers"
  | "event_buyers"
  | "event_invitees"
  | "all_brand_people"
  | "manual_group"
  | "brand_followers"
  | "brand_circle_extended";

export interface AudienceOption {
  /** Stable client-side key. NOT the marketing_audiences row id. */
  key: string;
  /** Human label for the row. */
  name: string;
  /** Discriminator + target. The composer ensures a marketing_audiences row exists with this shape. */
  kind: AudienceOptionKind;
  target_id: string;
  /** People in the group (buyers for the legacy buyer rows). */
  buyer_count: number;
  /** If a marketing_audiences row already exists for this kind+target, its id; else null. */
  existing_audience_id: string | null;
  disabled?: boolean;
  status_label?: string;
  /** Legacy single-pick meta line, e.g. "3 buyers · Event buyers". */
  count_label?: string;
  /**
   * #4596 — an event row's server facts. `buyer_count` holds peopleCount (the
   * de-duplicated buyers plus going guests) for event rows.
   */
  event?: {
    eventType: string | null;
    shape: EventAudienceShape;
    buyerCount: number;
    guestCount: number;
    peopleCount: number;
    pendingReviewCount: number;
    /** #4828 — going guests the Book job is still adding. */
    addingCount: number;
  };
}

/** Why a circle group has no fresh count. "request_failed" = the read itself failed. */
export type CircleReasonCode = BrandCircleAvailabilityReason | "request_failed";

export interface CircleAudienceRingState {
  count: number | null;
  state: "loading" | "ready" | "unavailable";
  /** A ticked method can reach this group. */
  enabled: boolean;
  /** Legacy free-text reason (kept for callers that still pass one). */
  reason?: string | null;
  /** #4962 — the server's reason, so the row can say "Counting" or offer Try again. */
  reasonCode?: CircleReasonCode | null;
}

export interface CircleAudiencePickerState {
  followers: CircleAudienceRingState;
  extended: CircleAudienceRingState;
}

export interface AudiencePickerSheetProps {
  visible: boolean;
  brandId: string | null;
  brandName: string | null;
  selectedAudienceId: string | null;
  onClose: () => void;
  onSelect: (option: AudienceOption) => void;
  actorId?: string | null;
  bookBlastEnabled?: boolean;
  manualGroupsEnabled?: boolean;
  circleAudienceEnabled?: boolean;
  circleReach?: CircleAudiencePickerState;
  onRetryCircleReach?: () => void;
  /**
   * #4273 — tick several groups. The sheet stays open and "Done" hands back the
   * ticked rows. Absent keeps the legacy one-tap pick (feature off).
   */
  multiSelect?: {
    selectedKeys: readonly string[];
    onDone: (options: AudienceOption[]) => void;
  };
  /**
   * #4596 fix pass 2 — false hides event rows: the server refuses an event
   * source below event_manager (see canPickEventAudience). Absent = shown.
   */
  eventAudiencesAllowed?: boolean;
  /** #4962 — the ticked "Send by" methods, so a group a method cannot reach says which. */
  sendChannels?: readonly BlastChannel[];
  /** #4962 — this host may add people to Your Book (People's import gate). */
  canImport?: boolean;
  /**
   * #4962 — "Import a file": the composer saves the draft and opens the CSV
   * import. Gets Your Book's count now, so the sheet can tell what was added.
   */
  onImportFile?: (bookCountBefore: number | null) => void;
  /** #4962 — reopened after a file import: Your Book's count before it. */
  importReturn?: { bookBefore: number | null } | null;
  /** #4962 — called once `importReturn` has been read. */
  onImportReturnHandled?: () => void;
  /** #4962 — "Go to People" on the nobody-to-send-to card. */
  onGoToPeople?: () => void;
}

interface OrderJoinRow {
  event_id: string;
  events: { id: string; title: string | null; brand_id: string } | null;
}

interface ExistingAudienceRow {
  id: string;
  query_definition: {
    kind?: string;
    brand_id?: string;
    event_id?: string;
  };
}

/** #4962 — the sheet's words (copy deck on the design page). */
/**
 * #4962 — the empty-Book tile's words (EmptyBookContactsTile) and the invite
 * step's "added and selected" line (inviteSelectionModel), kept here rather
 * than imported: a module the composer shares with People or the invite step
 * lands in the eager web chunk. issue_4962_who_gets_this pins them equal.
 */
export const PICKER_IMPORT_COPY = {
  phoneTitle: "Bring in your phone contacts",
  phoneBody: "Invite people you already know to your events.",
  phoneAction: "Add from my contacts",
  fileTitle: "Bring in your contacts",
  fileBody: "Upload a CSV of people you know.",
  fileAction: "Import a file",
} as const;
export const pickerAddedBanner = (n: number): string =>
  `${n} ${n === 1 ? "person" : "people"} added to Your Book and selected.`;

/**
 * #4962 — the row line under an event's name. Here, not in eventAudienceCopy
 * (which the eager web chunk carries), because only this sheet says it.
 */
const EVENT_PICKER_LINE: Record<EventAudienceShape, string> = {
  guests: "Event guests",
  buyers: "Bought tickets",
  people: "Bought or RSVP\u2019d",
};
export const eventPickerLine = (shape: EventAudienceShape): string => EVENT_PICKER_LINE[shape];

export const PICKER_TITLE = "Who gets this?";
export const PICKER_SUBTITLE = "Tick as many as you like. Nobody gets it twice.";
export const PICKER_PRIVACY = "You see names and totals. Contact details stay private.";
export const PICKER_LOAD_ERROR = "Couldn’t load your groups. Check your connection and try again.";
export const PICKER_OFFLINE = "You’re offline. Connect to load your groups.";
export const PICKER_EMPTY_TITLE = "No one to send to yet";
export const PICKER_EMPTY_BODY = "Add people to Your Book, or share your brand page so people can follow you.";
export const ROW_COUNT_FAILED = "Couldn’t count right now";
export const ROW_COUNTING = "Counting. Ready in a few minutes.";
/** #4962 — while the Followers count is still being made: ask again every 5 s, at most 12 times (1 minute). */
export const FOLLOWERS_COUNT_RETRY_MS = 5_000;
export const FOLLOWERS_COUNT_MAX_ATTEMPTS = 12;
const SECTION_TITLE = { audience: "Your audience", groups: "Saved groups", events: "Past events" } as const;

type SectionId = keyof typeof SECTION_TITLE;

/** How a row's count slot reads. */
type CountSlot =
  | { kind: "count"; people: number }
  | { kind: "spinner" }
  | { kind: "retry"; onRetry: () => void }
  | { kind: "none" };

/** One row of the multi-pick sheet: what it says and whether it can be ticked. */
export interface PickerRow {
  key: string;
  section: SectionId;
  name: string;
  line: string;
  slot: CountSlot;
  /** The option handed back on Done; null for a row that cannot be picked at all. */
  option: AudienceOption | null;
  pickable: boolean;
}

const peopleText = (n: number): string => (n === 1 ? "1 person" : `${n.toLocaleString("en-GB")} people`);

const METHOD_NOUN: Record<BlastChannel, string> = { email: "emails", sms: "texts", push: "app messages" };
const METHOD_PICK: Record<BlastChannel, string> = { email: "Email", sms: "Text", push: "Push" };

/** "Can't get texts yet. Pick Email or Push." for a group a ticked method cannot reach. */
export function methodBlockedLine(channels: readonly BlastChannel[]): string {
  if (channels.length !== 1) return "Can’t get these methods yet.";
  const [only] = channels;
  const others = (["email", "sms", "push"] as const).filter((c) => c !== only).map((c) => METHOD_PICK[c]);
  return `Can’t get ${METHOD_NOUN[only]} yet. Pick ${others.join(" or ")}.`;
}

/**
 * #4962 — the circle rows' state, pure. Followers count is the people a Blast
 * to Followers reaches: the server's followersTotal, one owner with the send
 * (private.issue_4962_followers_reach), Book followers included. Friends of
 * your followers is the extended circle, which is on by default now.
 */
export function circleRow(input: {
  ring: "followers" | "extended";
  state: CircleAudienceRingState | undefined;
  followersTotal: number | null;
  /** The followers count could not be read; the row offers a retry. */
  followersFailed?: boolean;
  onRetryCount?: () => void;
  followersZero: boolean;
  brandName: string | null;
  channels: readonly BlastChannel[];
  onRetry?: () => void;
}): Omit<PickerRow, "key" | "section" | "option"> {
  const name = input.ring === "followers" ? "Followers" : "Friends of your followers";
  const normalLine = input.ring === "followers"
    ? `Follow ${input.brandName ?? "your brand"} on Mingla`
    : "Their friends, and people who came to your events";
  const s = input.state;
  const reason = s?.reasonCode ?? null;
  if (s === undefined || s.state === "loading") {
    return { name, line: normalLine, slot: { kind: "spinner" }, pickable: false };
  }
  if (s.state === "unavailable") {
    if (reason === "refresh_pending" || reason === "freshness_expired") {
      return { name, line: ROW_COUNTING, slot: { kind: "spinner" }, pickable: false };
    }
    if (reason === "rollout_disabled" || reason === "controls_not_live") {
      return { name, line: "Not available yet", slot: { kind: "none" }, pickable: false };
    }
    return {
      name,
      line: ROW_COUNT_FAILED,
      slot: input.onRetry ? { kind: "retry", onRetry: input.onRetry } : { kind: "none" },
      pickable: false,
    };
  }
  if (input.ring === "followers" && input.followersTotal === null) {
    // The one count is still loading or could not be read: never show a
    // number the send would not match.
    if (input.followersFailed === true) {
      return {
        name,
        line: ROW_COUNT_FAILED,
        slot: input.onRetryCount ? { kind: "retry", onRetry: input.onRetryCount } : { kind: "none" },
        pickable: false,
      };
    }
    return { name, line: ROW_COUNTING, slot: { kind: "spinner" }, pickable: false };
  }
  const count = input.ring === "followers" ? (input.followersTotal ?? 0) : (s.count ?? 0);
  if (count === 0) {
    const line = input.ring === "followers"
      ? "No followers yet"
      : input.followersZero ? "Starts when people follow you" : "This grows as more people follow you";
    return { name, line, slot: { kind: "count", people: 0 }, pickable: false };
  }
  if (!s.enabled) {
    return { name, line: methodBlockedLine(input.channels), slot: { kind: "count", people: count }, pickable: false };
  }
  return { name, line: normalLine, slot: { kind: "count", people: count }, pickable: true };
}

/** Sheet colours for the Host theme (#4962 handoff §4): dark is today's app, light is paperUi. */
function sheetPalette(theme: HostTheme) {
  const android = Platform.OS === "android";
  if (theme.scheme === "light") {
    return {
      panel: color.paperUi.canvas as string | undefined,
      row: color.paperUi.card,
      rowLine: color.paperUi.line,
      rowOn: color.paperUi.card,
      rowOnLine: color.paperUi.text1,
      text1: color.paperUi.text1,
      text2: color.paperUi.text2,
      text3: color.paperUi.text3,
      outline: color.paperUi.text3,
      tickOn: color.paperUi.text1,
      tickMark: color.paperUi.card,
      primary: color.paperUi.text1,
      onPrimary: color.paperUi.card,
      quiet: color.paperUi.card,
      hairline: color.paperUi.line,
      errorFill: color.paperUi.dangerFill,
    };
  }
  return {
    panel: undefined as string | undefined,
    row: android ? color.card : color.fill.inset,
    rowLine: android ? color.lineStrong : color.line,
    rowOn: android ? color.card : color.fill.tabOn,
    rowOnLine: color.paper,
    text1: color.text1,
    text2: color.text2,
    text3: color.text3,
    outline: color.controlOutline,
    tickOn: color.paper,
    tickMark: color.textOnSelected,
    primary: color.paper,
    onPrimary: color.ink,
    quiet: android ? color.card : color.fill.inset,
    hairline: color.line,
    errorFill: color.errorTint,
  };
}
type SheetPalette = ReturnType<typeof sheetPalette>;

export const AudiencePickerSheet: React.FC<AudiencePickerSheetProps> = ({
  visible,
  brandId,
  brandName,
  selectedAudienceId,
  onClose,
  onSelect,
  actorId,
  bookBlastEnabled,
  manualGroupsEnabled,
  circleAudienceEnabled,
  circleReach,
  onRetryCircleReach,
  multiSelect,
  eventAudiencesAllowed,
  sendChannels,
  canImport,
  onImportFile,
  importReturn,
  onImportReturnHandled,
  onGoToPeople,
}) => {
  const isMulti = multiSelect !== undefined;
  // #4962 — the composer behind this sheet has not had its light/dark phase, so it
  // paints dark on every platform; the sheet matches it (useHostShellTheme) rather
  // than turning paper-white over a dark page. Swap to the device-following hook when the
  // composer gets its phase: the light palette below is ready.
  const theme = useHostShellTheme();
  const pal = useMemo(() => sheetPalette(theme), [theme]);
  const online = useShareNetworkState();
  const phoneContacts = useCanUsePhoneContacts();
  const reduceMotion = useReducedMotionNative();
  const { isWideDesktop } = useResponsiveLayout();
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set());
  const [peopleCount, setPeopleCount] = useState<PickerCountState>({ state: "none" });
  const lastCount = useRef<number | null>(null);
  const [followersTotal, setFollowersTotal] = useState<number | null>(null);
  const [followersFailed, setFollowersFailed] = useState(false);
  const multiKeys = multiSelect?.selectedKeys;
  const [reloadKey, setReloadKey] = useState(0);
  const softReload = useRef(false);
  const [contactsOpen, setContactsOpen] = useState(false);
  const [bookTotal, setBookTotal] = useState<number | null>(null);

  // A fresh pick each time the sheet opens, from what the composer holds.
  useEffect(() => {
    if (visible && multiKeys !== undefined) {
      setPicked(new Set(multiKeys));
      lastCount.current = null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only on open
  }, [visible]);

  // Everyone who follows the brand (the Followers row's count), Book people included.
  // #4962: while the server is still counting (followersTotal null: the follower
  // snapshot is refreshing) the sheet asks again every few seconds, a bounded
  // number of times; then the row says it couldn't count and offers a retry.
  useEffect(() => {
    if (!visible || !isMulti || brandId === null || actorId == null) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const read = (attempt: number): void => {
      void getCombinedAudienceSummary({ actor_id: actorId, brand_id: brandId, sources: [] })
        .then((summary) => {
          if (cancelled) return;
          setFollowersTotal(summary.followersTotal);
          if (summary.followersTotal !== null) {
            setFollowersFailed(false);
          } else if (attempt < FOLLOWERS_COUNT_MAX_ATTEMPTS) {
            timer = setTimeout(() => read(attempt + 1), FOLLOWERS_COUNT_RETRY_MS);
          } else {
            setFollowersFailed(true);
          }
        })
        .catch(() => {
          // The row says it couldn't count and offers a retry.
          if (cancelled) return;
          setFollowersTotal(null);
          setFollowersFailed(true);
        });
    };
    setFollowersFailed(false);
    read(1);
    return () => {
      cancelled = true;
      if (timer !== null) clearTimeout(timer);
    };
  }, [visible, isMulti, brandId, actorId, reloadKey]);

  const [options, setOptions] = useState<AudienceOption[] | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [bookError, setBookError] = useState<string | null>(null);

  useEffect(() => {
    if (!visible || brandId === null) return;
    let cancelled = false;
    const soft = softReload.current;
    softReload.current = false;
    if (!soft) setIsLoading(true);
    setErrorMessage(null);
    (async () => {
      try {
        let book: null | { audienceId: string; activeBookTotal: number } = null;
        const manualGroups = manualGroupsEnabled === true
          ? await import("../../services/marketing/manualGroupService").then((service) => service.listManualGroups(brandId))
          : [];
        if (bookBlastEnabled === true && actorId != null) {
          try {
            book = await getOrCreateMarketingBookAudience({
              actor_id: actorId,
              brand_id: brandId,
            });
            setBookError(null);
          } catch {
            setBookError(ROW_COUNT_FAILED);
          }
        }
        // #4596 — every event's audience comes from the server's one owner:
        // paid buyers plus going RSVP guests, de-duplicated.
        const eventAudiences = actorId == null || eventAudiencesAllowed === false
          ? []
          : await listEventAudiences({ actor_id: actorId, brand_id: brandId });
        // Paid orders for this brand (the brand rollup row only). RLS-gated.
        const { data: orderData, error: orderErr } = await supabase
          .from("orders")
          .select("event_id, events!inner ( id, title, brand_id )")
          .in("payment_status", ["paid", "partial_refund"])
          .eq("events.brand_id", brandId);
        if (orderErr) throw orderErr;

        // Pre-existing marketing_audiences rows, to reuse their ids.
        const { data: existingAudiences, error: audErr } = await supabase
          .from("marketing_audiences")
          .select("id, query_definition")
          .eq("brand_id", brandId);
        if (audErr) throw audErr;

        if (cancelled) return;

        const orders = (orderData ?? []) as unknown as OrderJoinRow[];
        const audiences = (existingAudiences ??
          []) as unknown as ExistingAudienceRow[];
        const brandBuyerCount = orders.length;

        let existingBrandAudienceId: string | null = null;
        const existingEventAudienceIds = new Map<string, string>();
        const existingCircleAudienceIds = new Map<string, string>();
        for (const a of audiences) {
          const kind = a.query_definition.kind;
          if (kind === "brand_buyers" && a.query_definition.brand_id === brandId) {
            existingBrandAudienceId = a.id;
          } else if (kind === "event_buyers" && typeof a.query_definition.event_id === "string") {
            existingEventAudienceIds.set(a.query_definition.event_id, a.id);
          } else if (
            (kind === "brand_followers" || kind === "brand_circle_extended") &&
            a.query_definition.brand_id === brandId
          ) {
            existingCircleAudienceIds.set(kind, a.id);
          }
        }

        const built: AudienceOption[] =
          book === null
            ? []
            : [
                {
                  key: `book:${brandId}`,
                  name: "Your Book",
                  kind: "all_brand_people",
                  target_id: brandId,
                  buyer_count: book.activeBookTotal,
                  existing_audience_id: book.audienceId,
                },
              ];
        setBookTotal(book?.activeBookTotal ?? null);
        if (circleAudienceEnabled === true) {
          built.push(
            {
              key: `followers:${brandId}`,
              name: "Followers",
              kind: "brand_followers",
              target_id: brandId,
              buyer_count: 0,
              existing_audience_id: existingCircleAudienceIds.get("brand_followers") ?? null,
            },
            {
              key: `extended:${brandId}`,
              name: "Friends of your followers",
              kind: "brand_circle_extended",
              target_id: brandId,
              buyer_count: 0,
              existing_audience_id: existingCircleAudienceIds.get("brand_circle_extended") ?? null,
            },
          );
        }
        built.push(...manualGroups.map((group) => ({
          key: `manual:${group.groupId}`,
          name: group.name,
          kind: "manual_group" as const,
          target_id: group.groupId,
          buyer_count: group.memberCount,
          existing_audience_id: group.groupId,
        })));

        if (brandBuyerCount > 0) {
          built.push({
            key: `brand:${brandId}`,
            name:
              brandName !== null
                ? `All buyers of ${brandName}`
                : "All brand buyers",
            kind: "brand_buyers",
            target_id: brandId,
            buyer_count: brandBuyerCount,
            existing_audience_id: existingBrandAudienceId,
          });
        }

        // Per-event options (#4596), sorted by people count desc then title.
        const eventOptions: AudienceOption[] = [];
        for (const event of eventAudiences) {
          const shape = eventAudienceShape(event);
          eventOptions.push({
            key: `event:${event.eventId}`,
            name: eventRowName(shape, event.title),
            kind: "event_buyers",
            target_id: event.eventId,
            buyer_count: event.peopleCount,
            count_label: eventRowMeta(shape, event.peopleCount),
            // #4828: "N new guests are still being added." for guests the Book
            // job is adding; the duplicate-check note only for a real review.
            status_label:
              [addingNote(event.addingCount), pendingReviewNote(event.pendingReviewCount)]
                .filter((note): note is string => note !== null)
                .join(" ") || undefined,
            existing_audience_id: existingEventAudienceIds.get(event.eventId) ?? null,
            event: {
              eventType: event.eventType,
              shape,
              buyerCount: event.buyerCount,
              guestCount: event.guestCount,
              peopleCount: event.peopleCount,
              pendingReviewCount: event.pendingReviewCount,
              addingCount: event.addingCount,
            },
          });
        }
        eventOptions.sort((a, b) => {
          if (b.buyer_count !== a.buyer_count)
            return b.buyer_count - a.buyer_count;
          return a.name.localeCompare(b.name);
        });

        // #4764 C6 — "Invited to {event}" rows (combined lane only). They are
        // extra rows, never the picker itself: a refusal or a throw leaves
        // them out and the rest of the picker still shows. Logged, not hidden.
        let inviteeOptions: AudienceOption[] = [];
        if (actorId != null && eventAudiencesAllowed !== false && bookBlastEnabled === true) {
          try {
            inviteeOptions = inviteeAudienceOptions(
              await listEventInviteeAudiences({ actor_id: actorId, brand_id: brandId }),
            );
          } catch (inviteeErr) {
            console.warn("[#4764] invitee audiences unavailable; picker shows without them", inviteeErr);
            inviteeOptions = [];
          }
        }
        if (cancelled) return;

        setOptions([...built, ...eventOptions, ...inviteeOptions]);
      } catch (err) {
        if (cancelled) return;
        setErrorMessage(
          describeUserFacingError(err, { screen: "audience_picker_sheet", fallback: "Couldn't load audiences" }),
        );
        setOptions([]);
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    visible,
    brandId,
    brandName,
    actorId,
    bookBlastEnabled,
    manualGroupsEnabled,
    circleAudienceEnabled,
    eventAudiencesAllowed,
    reloadKey,
  ]);

  const retryAll = (): void => {
    onRetryCircleReach?.();
    setReloadKey((key) => key + 1);
  };

  // ── Multi-pick rows ────────────────────────────────────────────────────────
  const channels = sendChannels ?? ["email"];
  const followersZero = circleReach?.followers.state === "ready" && followersTotal === 0;
  const rows: PickerRow[] = useMemo(() => {
    if (!isMulti) return [];
    const list = options ?? [];
    const out: PickerRow[] = [];
    const bookOption = list.find((o) => o.kind === "all_brand_people");
    if (bookBlastEnabled === true && (bookOption !== undefined || bookError !== null)) {
      if (bookOption === undefined) {
        out.push({
          key: "book",
          section: "audience",
          name: "Your Book",
          line: ROW_COUNT_FAILED,
          slot: { kind: "retry", onRetry: () => { softReload.current = true; setReloadKey((k) => k + 1); } },
          option: null,
          pickable: false,
        });
      } else {
        const n = bookOption.buyer_count;
        out.push({
          key: "book",
          section: "audience",
          name: "Your Book",
          line: n === 0 ? "No one yet. Add people on the People tab." : "Bought, RSVP’d or added by you",
          slot: { kind: "count", people: n },
          option: bookOption,
          pickable: n > 0,
        });
      }
    }
    for (const ring of ["followers", "extended"] as const) {
      const option = list.find((o) => o.kind === (ring === "followers" ? "brand_followers" : "brand_circle_extended"));
      if (option === undefined) continue;
      const shaped = circleRow({
        ring,
        state: circleReach?.[ring],
        followersTotal,
        followersFailed,
        onRetryCount: () => { softReload.current = true; setReloadKey((k) => k + 1); },
        followersZero,
        brandName,
        channels,
        onRetry: onRetryCircleReach,
      });
      const count = shaped.slot.kind === "count" ? shaped.slot.people : 0;
      out.push({
        key: ring,
        section: "audience",
        ...shaped,
        option: { ...option, buyer_count: count },
      });
    }
    const groups = list.filter((o) => o.kind === "manual_group").sort((a, b) => a.name.localeCompare(b.name));
    for (const option of groups) {
      out.push({
        key: sourceKeyForOption(option),
        section: "groups",
        name: option.name,
        line: option.buyer_count === 0 ? "No one in this group yet" : "Saved group",
        slot: { kind: "count", people: option.buyer_count },
        option,
        pickable: option.buyer_count > 0,
      });
    }
    const pastEvents = [
      ...list.filter((o) => o.kind === "event_buyers"),
      ...list.filter((o) => o.kind === "event_invitees"),
      ...list.filter((o) => o.kind === "brand_buyers"),
    ];
    for (const option of pastEvents) {
      const base = option.kind === "brand_buyers"
        ? "Everyone who has bought"
        : option.kind === "event_invitees"
          ? "Invited by you · This event only"
          : option.event !== undefined ? eventPickerLine(option.event.shape) : "Bought tickets";
      // #4828 — "{n} new guests are still being added." stays on the row.
      const line = option.status_label ? `${base}. ${option.status_label}` : base;
      out.push({
        key: sourceKeyForOption(option),
        section: "events",
        name: option.name,
        line,
        slot: { kind: "count", people: option.buyer_count },
        option,
        pickable: option.buyer_count > 0,
      });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- channels stands for sendChannels
  }, [isMulti, options, bookBlastEnabled, bookError, circleReach, followersTotal, followersFailed, followersZero, brandName, (sendChannels ?? []).join("|"), onRetryCircleReach]);

  // #4273 — a tick on a row that has since gone unavailable is not picked: it adds
  // no one to the count and is not handed back. It stays in `picked`, so the row
  // is ticked again if it comes back.
  const liveRows = rows.filter((row) => row.pickable && row.option !== null);
  const liveKeys = new Set(liveRows.map((row) => row.key));
  const livePicked = [...picked].filter((key) => liveKeys.has(key));
  // A picked row still counting may yet come back: the count waits for it.
  const pickedRowLoading = rows.some((row) => picked.has(row.key) && row.slot.kind === "spinner");
  const countWaiting = options === null || isLoading || pickedRowLoading;

  // "Done · {n} people" is the server's de-duplicated total, never a sum of rows.
  const pickedKey = [...livePicked].sort().join("|");
  useEffect(() => {
    if (!visible || !isMulti) return;
    if (countWaiting) {
      setPeopleCount(picked.size === 0 ? { state: "none" } : { state: "counting", last: lastCount.current });
      return;
    }
    if (livePicked.length === 0) {
      setPeopleCount({ state: "none" });
      return;
    }
    if (brandId === null || actorId == null) {
      setPeopleCount({ state: "unavailable" });
      return;
    }
    let cancelled = false;
    setPeopleCount({ state: "counting", last: lastCount.current });
    const timer = setTimeout(() => {
      void getCombinedAudienceSummary({ actor_id: actorId, brand_id: brandId, sources: livePicked })
        .then((summary) => {
          if (cancelled) return;
          lastCount.current = summary.peopleCount;
          setPeopleCount({ state: "ready", people: summary.peopleCount });
        })
        .catch(() => {
          if (!cancelled) setPeopleCount({ state: "unavailable" });
        });
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- pickedKey stands for livePicked
  }, [visible, isMulti, pickedKey, brandId, actorId, countWaiting]);

  // The settled total is announced once it lands (Android reads the live region).
  const announced = useRef(0);
  useEffect(() => {
    if (!visible || peopleCount.state !== "ready" || Platform.OS !== "ios") return;
    const now = Date.now();
    if (now - announced.current < 1000) return;
    announced.current = now;
    AccessibilityInfo.announceForAccessibility(pickerDoneLabel(peopleCount));
  }, [visible, peopleCount]);

  // #4962 — back from a file import: tick Your Book for the people it added.
  const importHandled = useRef(false);
  useEffect(() => {
    if (!visible || importReturn == null) {
      importHandled.current = false;
      return;
    }
    if (importHandled.current || isLoading || options === null || bookTotal === null) return;
    importHandled.current = true;
    const added = importReturn.bookBefore === null ? 0 : bookTotal - importReturn.bookBefore;
    if (added > 0) {
      setPicked((current) => new Set([...current, "book"]));
      showAddedToast(added);
    }
    onImportReturnHandled?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs when the reload settles
  }, [visible, importReturn, isLoading, options, bookTotal]);

  const togglePicked = (key: string): void => {
    if (Platform.OS !== "web") HapticFeedback.buttonPress();
    setPicked((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const allPicked = liveRows.length > 0 && liveRows.every((row) => picked.has(row.key));
  const toggleAll = (): void => {
    if (Platform.OS !== "web") HapticFeedback.buttonPress();
    setPicked(allPicked ? new Set() : new Set(liveRows.map((row) => row.key)));
  };
  const handleDone = (): void => {
    if (multiSelect === undefined) return;
    multiSelect.onDone(
      liveRows.filter((row) => picked.has(row.key)).map((row) => row.option as AudienceOption),
    );
    onClose();
  };

  // ── Import into Your Book ─────────────────────────────────────────────────
  const fileImport = onImportFile !== undefined;
  const importVia: "phone" | "file" | null = canImport !== true
    ? null
    : phoneContacts ? "phone" : fileImport ? "file" : null;
  const startImport = (): void => {
    if (importVia === "phone") setContactsOpen(true);
    else if (importVia === "file") onImportFile?.(bookTotal);
  };
  function showAddedToast(n: number): void {
    const id = nextToastEntryId();
    useToastStore.getState().upsert({
      id,
      kind: "success",
      message: pickerAddedBanner(n),
      onDismiss: () => useToastStore.getState().remove(id),
    });
  }
  const onContactsAdded = (result: { brandPersonIds: string[] }): void => {
    setContactsOpen(false);
    const n = result.brandPersonIds.length;
    if (n === 0) return;
    setPicked((current) => new Set([...current, "book"]));
    softReload.current = true;
    setReloadKey((key) => key + 1);
    showAddedToast(n);
  };

  // ── Render ─────────────────────────────────────────────────────────────────
  // SC-13 deliberately does not render the intermediate rework copy
  // "Choose Your Book or an Automatic buyer group." while the feature is OFF;
  // OFF preserves the exact origin/main copy and row semantics below.
  if (!isMulti) {
    return (
      <Sheet visible={visible} onClose={onClose} snapPoint="half">
        <View style={styles.host}>
          <Text style={styles.title}>Pick an audience</Text>
          <Text style={styles.subtitle}>
            {manualGroupsEnabled === true
              ? "Choose Your Book, a Manual group, or an Automatic buyer group."
              : "Your Book shows active saved people; buyer lists come from paid orders."}
          </Text>
          {isLoading ? (
            <View accessibilityLabel="Loading audiences" style={styles.skeletonList}>
              {[0, 1, 2, 3].map((key) => (
                <Skeleton key={key} width="100%" height={64} radius="lg" />
              ))}
            </View>
          ) : errorMessage !== null ? (
            <Text style={styles.errorText}>{errorMessage}</Text>
          ) : options === null || options.length === 0 ? (
            <View style={styles.emptyHost}>
              <Text style={styles.emptyText}>
                No audiences yet. Add people to Your Book or receive a paid order.
              </Text>
            </View>
          ) : (
            <ScrollView style={[styles.list, styles.legacyList]} contentContainerStyle={styles.listContent} keyboardShouldPersistTaps="handled">
              {manualGroupsEnabled === true ? [
                { title: "Your Book", data: options.filter((option) => option.kind === "all_brand_people") },
                { title: "Manual groups", data: options.filter((option) => option.kind === "manual_group") },
                { title: "Automatic groups", data: options.filter((option) => option.kind === "brand_buyers" || option.kind === "event_buyers" || option.kind === "event_invitees") },
              ].map((section) => (
                <View key={section.title} style={styles.section}>
                  <Text accessibilityRole="header" style={styles.sectionTitle}>{section.title}</Text>
                  {section.data.length === 0 ? <Text style={styles.sectionEmpty}>None yet</Text> : section.data.map(renderLegacyOption)}
                </View>
              )) : options.map(renderLegacyOption)}
            </ScrollView>
          )}
        </View>
      </Sheet>
    );
  }

  function renderLegacyOption(option: AudienceOption): React.ReactElement {
    const isSelected =
      option.existing_audience_id !== null &&
      option.existing_audience_id === selectedAudienceId;
    return (
      <Pressable
        key={option.key}
        onPress={() => {
          onSelect(option);
          onClose();
        }}
        accessibilityRole="button"
        accessibilityLabel={option.event !== undefined
          ? `Pick audience ${option.name}. ${option.count_label ?? ""}.${option.status_label ? ` ${option.status_label}` : ""}`
          : `Pick audience ${option.name} with ${option.buyer_count} buyers`}
        accessibilityState={{ selected: isSelected }}
        style={({ pressed }) => [
          styles.row,
          isSelected ? styles.rowSelected : null,
          pressed ? styles.rowPressed : null,
        ]}
      >
        <Text style={styles.rowName} numberOfLines={1}>
          {option.name}
        </Text>
        <Text style={styles.rowMeta}>
          {option.event !== undefined && option.count_label !== undefined
            ? option.count_label
            : `${option.buyer_count} ${option.buyer_count === 1 ? "buyer" : "buyers"} · ${
                option.kind === "brand_buyers" ? "Brand rollup" : "Event buyers"
              }`}
        </Text>
        {option.event !== undefined && option.status_label ? (
          <Text style={styles.rowStatus}>{option.status_label}</Text>
        ) : null}
      </Pressable>
    );
  }

  // A soft reload (after an import) keeps the rows on screen; only a full load shows skeletons.
  const loadingAll = isLoading;
  const wholeError = !isLoading && errorMessage !== null;
  const nobody = !isLoading && !wholeError && options !== null &&
    rows.every((row) => row.slot.kind === "count" && row.slot.people === 0);
  const blocked = loadingAll || wholeError || nobody;
  const doneDisabled = blocked || peopleCount.state === "none" || peopleCount.state === "counting";
  const recounting = peopleCount.state === "counting" && typeof peopleCount.last === "number";
  const doneText = blocked ? "Pick at least one group" : pickerDoneLabel(peopleCount);
  const importLabel = importVia === "phone" ? PICKER_IMPORT_COPY.phoneAction : PICKER_IMPORT_COPY.fileAction;

  const renderRow = (row: PickerRow): React.ReactElement => {
    const on = row.pickable && picked.has(row.key);
    const countText = row.slot.kind === "count" ? peopleText(row.slot.people) : row.slot.kind === "spinner" ? "counting" : "";
    const label = `${row.name}${countText ? `, ${countText}` : ""}. ${row.line}.`;
    return (
      <Pressable
        key={row.key}
        disabled={!row.pickable}
        onPress={() => togglePicked(row.key)}
        accessibilityRole="checkbox"
        accessibilityLabel={label}
        accessibilityState={{ checked: on, disabled: !row.pickable }}
        testID={`audience-row-${row.key}`}
        style={({ pressed }) => [
          styles.row,
          { backgroundColor: on ? pal.rowOn : pal.row, borderColor: on ? pal.rowOnLine : pal.rowLine },
          on ? styles.rowOn : null,
          pressed && row.pickable ? styles.rowPressed : null,
        ]}
      >
        <TickBox on={on} disabled={!row.pickable} pal={pal} reduceMotion={reduceMotion} />
        <View style={[styles.rowCopy, !row.pickable ? styles.dim : null]}>
          <Text style={[styles.rowName, { color: pal.text1 }]} numberOfLines={2}>{row.name}</Text>
          <Text style={[styles.rowLine, { color: pal.text2 }]} numberOfLines={2}>{row.line}</Text>
        </View>
        <View style={styles.countSlot}>
          {row.slot.kind === "count" ? (
            <Text style={[styles.count, { color: row.pickable ? pal.text1 : pal.text2 }]}>{peopleText(row.slot.people)}</Text>
          ) : row.slot.kind === "spinner" ? (
            <ActivityIndicator size="small" color={pal.text2} accessibilityLabel={`Counting ${row.name}`} />
          ) : row.slot.kind === "retry" ? (
            <SmallButton label="Try again" pal={pal} onPress={row.slot.onRetry} accessibilityLabel={`Try again for ${row.name}`} />
          ) : null}
        </View>
      </Pressable>
    );
  };

  const renderBookEmptyCard = (): React.ReactElement => (
    <View key="book-empty" testID="audience-book-empty" style={[styles.emptyCard, { backgroundColor: pal.row, borderColor: pal.rowLine }]}>
      <Text style={[styles.rowName, { color: pal.text1 }]}>{importVia === "phone" ? PICKER_IMPORT_COPY.phoneTitle : PICKER_IMPORT_COPY.fileTitle}</Text>
      <Text style={[styles.rowLine, { color: pal.text2 }]}>
        {importVia === "phone" ? PICKER_IMPORT_COPY.phoneBody : importVia === "file" ? PICKER_IMPORT_COPY.fileBody : "No one yet. Add people on the People tab."}
      </Text>
      {importVia !== null ? (
        <BigButton
          label={importLabel}
          pal={pal}
          primary={importVia === "phone"}
          onPress={startImport}
          accessibilityLabel={`${importLabel} to Your Book`}
          testID="audience-import-entry"
        />
      ) : null}
    </View>
  );

  const sections = (Object.keys(SECTION_TITLE) as SectionId[]).map((section) => {
    const data = rows.filter((row) => row.section === section);
    if (data.length === 0) return null;
    return (
      <View key={section} style={styles.section}>
        <Text accessibilityRole="header" style={[styles.sectionTitle, { color: pal.text2 }]}>{SECTION_TITLE[section]}</Text>
        <View style={styles.rows}>
          {data.map((row) => {
            if (row.key !== "book") return renderRow(row);
            const empty = row.slot.kind === "count" && row.slot.people === 0;
            if (empty && importVia !== null) return renderBookEmptyCard();
            return (
              <React.Fragment key="book">
                {renderRow(row)}
                {!empty && importVia !== null ? (
                  <SmallButton
                    label={importLabel}
                    pal={pal}
                    icon
                    onPress={startImport}
                    accessibilityLabel={`${importLabel} to Your Book`}
                    testID="audience-import-entry"
                    style={styles.importUnder}
                  />
                ) : null}
              </React.Fragment>
            );
          })}
        </View>
      </View>
    );
  });

  return (
    // #4273 — tick boxes need room: the full snap.
    <Sheet visible={visible} onClose={onClose} snapPoint="full" panelBackground={pal.panel}>
      <View style={styles.multiHost}>
        <View style={styles.header}>
          <View style={styles.headerCopy}>
            <Text accessibilityRole="header" style={[styles.title, { color: pal.text1 }]}>{PICKER_TITLE}</Text>
            {wholeError || nobody ? null : (
              <Text style={[styles.subtitle, { color: pal.text2 }]} numberOfLines={2}>{PICKER_SUBTITLE}</Text>
            )}
          </View>
          <SmallButton
            label={allPicked ? "Clear all" : "Select all"}
            pal={pal}
            disabled={blocked || liveRows.length === 0}
            onPress={toggleAll}
            accessibilityLabel={allPicked ? "Clear all groups" : "Select all groups"}
            testID="audience-picker-select-all"
          />
          {Platform.OS === "web" && isWideDesktop ? (
            <Pressable
              onPress={onClose}
              accessibilityRole="button"
              accessibilityLabel="Close"
              style={({ pressed }) => [styles.closeButton, { borderColor: pal.rowLine }, pressed ? styles.rowPressed : null]}
            >
              <Text style={[styles.closeGlyph, { color: pal.text1 }]}>×</Text>
            </Pressable>
          ) : null}
        </View>
        {loadingAll ? (
          <View accessibilityLabel="Loading groups" style={styles.listPad}>
            {[0, 1].map((block) => (
              <View key={block} style={styles.section}>
                <Skeleton width="40%" height={16} radius="sm" />
                <View style={styles.rows}>
                  {[0, 1, 2].map((key) => <Skeleton key={key} width="100%" height={64} radius="lg" />)}
                </View>
              </View>
            ))}
          </View>
        ) : wholeError ? (
          <View style={styles.listPad}>
            <View accessibilityRole="alert" style={[styles.errorBand, { backgroundColor: pal.errorFill }]}>
              <Text style={[styles.errorBandText, { color: pal.text1 }]}>{online ? PICKER_LOAD_ERROR : PICKER_OFFLINE}</Text>
              <SmallButton label="Try again" pal={pal} onPress={retryAll} />
            </View>
          </View>
        ) : nobody ? (
          <View style={styles.listPad}>
            <View testID="audience-picker-nobody" style={[styles.emptyCard, styles.nobodyCard, { backgroundColor: pal.row, borderColor: pal.rowLine }]}>
              <Text style={[styles.emptyTitle, { color: pal.text1 }]}>{PICKER_EMPTY_TITLE}</Text>
              <Text style={[styles.rowLine, styles.centerText, { color: pal.text2 }]}>{PICKER_EMPTY_BODY}</Text>
              {importVia !== null ? (
                <BigButton label={importLabel} pal={pal} primary onPress={startImport} accessibilityLabel={`${importLabel} to Your Book`} testID="audience-import-entry" />
              ) : null}
              {onGoToPeople !== undefined ? (
                <BigButton label="Go to People" pal={pal} ghost onPress={() => { onClose(); onGoToPeople(); }} />
              ) : null}
            </View>
          </View>
        ) : (
          <ScrollView
            style={styles.list}
            contentContainerStyle={styles.listPad}
            keyboardShouldPersistTaps="handled"
          >
            {sections}
          </ScrollView>
        )}
        <View style={[styles.footer, { borderTopColor: pal.hairline }, isWideDesktop && Platform.OS === "web" ? styles.footerWide : null]}>
          <View style={styles.privacy}>
            {/* #4962 — the app icon set (already in the web boot chunk), not a new lucide glyph (#1501 I-4). */}
            <Icon name="shield" size={14} color={pal.text2} strokeWidth={2} />
            <Text style={[styles.privacyText, { color: pal.text2 }]}>{PICKER_PRIVACY}</Text>
          </View>
          <Pressable
            onPress={handleDone}
            disabled={doneDisabled}
            accessibilityRole="button"
            accessibilityLabel={doneText}
            accessibilityState={{ disabled: doneDisabled }}
            accessibilityLiveRegion="polite"
            testID="audience-picker-done"
            style={({ pressed }) => [
              styles.doneButton,
              isWideDesktop && Platform.OS === "web" ? styles.doneWide : null,
              doneDisabled && !recounting
                ? { backgroundColor: pal.quiet, borderWidth: StyleSheet.hairlineWidth, borderColor: pal.hairline }
                : { backgroundColor: pal.primary },
              recounting ? styles.doneWaiting : null,
              pressed && !doneDisabled ? styles.rowPressed : null,
            ]}
          >
            <Text numberOfLines={1} style={[styles.doneLabel, { color: doneDisabled && !recounting ? pal.text3 : pal.onPrimary }]}>
              {doneText}
            </Text>
          </Pressable>
        </View>
        {brandId !== null && brandName !== null && importVia === "phone" ? (
          <LazyPhoneContactsFlow
            visible={contactsOpen}
            brandId={brandId}
            brandName={brandName}
            mode="book"
            event={null}
            onClose={() => setContactsOpen(false)}
            onAdded={onContactsAdded}
            onImportFile={fileImport ? () => { setContactsOpen(false); onImportFile?.(bookTotal); } : undefined}
          />
        ) : null}
      </View>
    </Sheet>
  );
};

/** The tick: 22pt box; on = filled with a check. Scales in on tap (reduced motion: instant). */
const TickBox: React.FC<{ on: boolean; disabled: boolean; pal: SheetPalette; reduceMotion: boolean }> = ({ on, disabled, pal, reduceMotion }) => {
  const scale = useRef(new Animated.Value(1)).current;
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    if (reduceMotion) return;
    scale.setValue(0.9);
    Animated.spring(scale, { toValue: 1, useNativeDriver: Platform.OS !== "web", speed: 30, bounciness: 8 }).start();
  }, [on, reduceMotion, scale]);
  return (
    <Animated.View
      style={[
        styles.tickBox,
        { borderColor: on ? pal.tickOn : pal.outline, backgroundColor: on ? pal.tickOn : "transparent", transform: [{ scale }] },
        disabled ? styles.tickDisabled : null,
      ]}
    >
      {on ? <Check size={14} color={pal.tickMark} strokeWidth={3} /> : null}
    </Animated.View>
  );
};

/** A one-line pill: Select all, Try again, the import entry. 36 tall, 44 target. */
const SmallButton: React.FC<{
  label: string;
  pal: SheetPalette;
  onPress: () => void;
  disabled?: boolean;
  icon?: boolean;
  accessibilityLabel?: string;
  testID?: string;
  style?: object;
}> = ({ label, pal, onPress, disabled, icon, accessibilityLabel, testID, style }) => (
  <Pressable
    onPress={onPress}
    disabled={disabled === true}
    hitSlop={4}
    accessibilityRole="button"
    accessibilityLabel={accessibilityLabel ?? label}
    accessibilityState={{ disabled: disabled === true }}
    testID={testID}
    style={({ pressed }) => [
      styles.smallButton,
      { borderColor: pal.outline },
      disabled === true ? styles.dim : null,
      pressed && disabled !== true ? styles.rowPressed : null,
      style,
    ]}
  >
    {icon ? <Plus size={16} color={pal.text1} strokeWidth={2} /> : null}
    <Text numberOfLines={1} style={[styles.smallLabel, { color: pal.text1 }]}>{label}</Text>
  </Pressable>
);

/** A full-width 48pt button: primary fill, outlined, or ghost. */
const BigButton: React.FC<{
  label: string;
  pal: SheetPalette;
  onPress: () => void;
  primary?: boolean;
  ghost?: boolean;
  accessibilityLabel?: string;
  testID?: string;
}> = ({ label, pal, onPress, primary, ghost, accessibilityLabel, testID }) => (
  <Pressable
    onPress={onPress}
    accessibilityRole="button"
    accessibilityLabel={accessibilityLabel ?? label}
    testID={testID}
    style={({ pressed }) => [
      styles.bigButton,
      primary
        ? { backgroundColor: pal.primary }
        : ghost
          ? null
          : { borderWidth: 1, borderColor: pal.outline },
      pressed ? styles.rowPressed : null,
    ]}
  >
    <Text numberOfLines={1} style={[styles.bigLabel, { color: primary ? pal.onPrimary : pal.text1 }]}>{label}</Text>
  </Pressable>
);

const styles = StyleSheet.create({
  // ── multi-pick (#4962) ──
  multiHost: {
    flex: 1,
    width: "100%",
    // Foldables open / tablets: the content column caps at 560 and centres.
    maxWidth: Platform.OS === "web" ? undefined : 560,
    alignSelf: "center",
  },
  header: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: space[3],
    paddingTop: space[3],
    paddingHorizontal: space[4],
  },
  headerCopy: { flex: 1, gap: space[1] },
  listPad: { paddingTop: space[4], paddingHorizontal: space[4], paddingBottom: space[2] },
  rows: { gap: space[2] },
  rowOn: { borderWidth: 1 },
  dim: { opacity: 0.55 },
  rowLine: { ...type.small },
  countSlot: { flexShrink: 0, alignItems: "flex-end", justifyContent: "center", minWidth: 24 },
  count: { ...type.row, fontVariant: ["tabular-nums"], textAlign: "right" },
  tickBox: {
    width: 22,
    height: 22,
    borderRadius: 6,
    borderWidth: 1.5,
    alignItems: "center",
    justifyContent: "center",
  },
  tickDisabled: { borderStyle: "dashed", opacity: 0.5 },
  smallButton: {
    minHeight: 36,
    paddingHorizontal: 14,
    borderRadius: radius.full,
    borderWidth: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    flexShrink: 0,
  },
  smallLabel: { ...type.btnSm },
  importUnder: { alignSelf: "flex-start", marginTop: -2, marginBottom: space[1] },
  bigButton: {
    minHeight: 48,
    alignSelf: "stretch",
    borderRadius: radius.full,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: space[4],
  },
  bigLabel: { ...type.btn },
  emptyCard: {
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    padding: space[4],
    gap: 6,
  },
  nobodyCard: { alignItems: "center", gap: space[2] },
  emptyTitle: { ...type.row },
  centerText: { textAlign: "center" },
  errorBand: {
    borderRadius: radius.md,
    paddingVertical: space[3],
    paddingHorizontal: 14,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  errorBandText: { ...type.small, flex: 1 },
  closeButton: {
    width: 36,
    height: 36,
    borderRadius: radius.full,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  closeGlyph: { ...type.row },
  footer: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: space[3],
    paddingHorizontal: space[4],
    paddingBottom: space[3],
    gap: 10,
  },
  footerWide: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  privacy: { flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1 },
  privacyText: { ...type.caption, flexShrink: 1 },
  doneButton: {
    minHeight: 52,
    borderRadius: radius.full,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: space[4],
  },
  doneWide: { minHeight: 44, minWidth: 220 },
  doneWaiting: { opacity: 0.6 },
  doneLabel: { ...type.btn },
  // ── shared / legacy single pick ──
  host: {
    flex: 1,
    padding: space[4],
    gap: space[2],
  },
  title: {
    ...type.h1,
    color: color.text1,
  },
  subtitle: {
    ...type.small,
    color: color.text2,
  },
  skeletonList: { flex: 1, gap: space[2], paddingTop: space[4] },
  emptyHost: {
    paddingVertical: space[6],
    paddingHorizontal: space[4],
    borderRadius: radius.lg,
    overflow: "hidden",
    backgroundColor: color.fill.inset,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
  },
  emptyText: {
    ...type.body,
    color: color.text2,
    textAlign: "center",
  },
  errorText: {
    ...type.small,
    color: color.text2,
    paddingVertical: space[4],
  },
  list: {
    flex: 1,
  },
  legacyList: { marginTop: space[2] },
  listContent: {
    gap: space[1],
    paddingBottom: space[6],
  },
  section: { gap: space[2], marginBottom: space[6] },
  sectionTitle: { ...type.label, color: color.text2 },
  sectionEmpty: { ...type.small, color: color.text3, paddingVertical: space[1] },
  row: {
    minHeight: 64,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: space[4],
    paddingVertical: space[3],
    borderRadius: radius.lg,
    overflow: "hidden",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: Platform.OS === "android" ? color.lineStrong : color.line,
    backgroundColor: Platform.OS === "android" ? color.card : color.fill.inset,
    gap: space[3],
  },
  rowSelected: {
    borderColor: color.paper,
    backgroundColor: Platform.OS === "android" ? color.card : color.fill.tabOn,
  },
  rowPressed: {
    opacity: 0.85,
  },
  rowCopy: { flex: 1, gap: 2 },
  rowName: {
    ...type.row,
    color: color.text1,
  },
  rowMeta: {
    ...type.small,
    color: color.text2,
  },
  rowStatus: {
    ...type.small,
    color: color.text3,
  },
});
