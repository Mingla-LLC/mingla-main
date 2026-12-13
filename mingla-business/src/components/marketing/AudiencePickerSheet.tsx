/**
 * AudiencePickerSheet — sub-sheet that lists pickable audiences and reports
 * the operator's choice back via onSelect.
 *
 * Phase B sources audiences from REAL buyer data (not from
 * `marketing_audiences`, which is initially empty for any brand and only
 * fills lazily when the operator navigates via Brand/Event Blasts CTAs).
 *
 * What the picker shows:
 *   - "All buyers of {brand}" — always shown when the brand has ≥1 paid order
 *   - one row per event with a paid buyer or a going RSVP guest (#4596):
 *     "Guests of {event}", "Buyers of {event}" or "People at {event}", with the
 *     server's de-duplicated count (biz_marketing_event_audiences_v1)
 *
 * On select:
 *   - If a `marketing_audiences` row already exists for the chosen kind +
 *     target_id, return its id directly.
 *   - Otherwise return existing_audience_id=null and let the parent
 *     (`compose.tsx`) lazy-seed via ensureBrandBuyersAudience /
 *     ensureEventBuyersAudience.
 *
 * MUST be rendered INSIDE the parent composer KAV — never as a Fragment
 * sibling. The composer route does this. See
 * `feedback_rn_sub_sheet_must_render_inside_parent.md`.
 */

import React, { useEffect, useState } from "react";
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import {
  BookOpen,
  Check,
  Network,
  Radio,
  ShoppingBag,
  UsersRound,
} from "lucide-react-native";

import { Sheet } from "../ui/Sheet";
import { Skeleton } from "../ui/Skeleton";
import { supabase } from "../../services/supabase";
import { getOrCreateMarketingBookAudience } from "../../services/marketing/marketingCampaignService";
import { getCombinedAudienceSummary } from "../../services/marketing/marketingCombinedAudienceService";
import { listEventAudiences } from "../../services/marketing/marketingAudienceService";
import { listEventInviteeAudiences } from "../../services/marketing/eventInviteeAudienceService";
import { inviteeAudienceOptions } from "../../features/marketing/inviteesAudience";
import {
  eventAudienceShape,
  eventRowMeaning,
  eventRowMeta,
  eventRowName,
  pendingReviewNote,
  addingNote,
  type EventAudienceShape,
  followerRowStatus,
  pickerDoneLabel,
  sourceKeyForOption,
  type PickerCountState,
} from "../../features/marketing/blastSendModel";
import { color, radius, space, type } from "../../constants/designSystem";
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
  /** Buyer count (paid + partial_refund) — surfaces honesty to the operator. */
  buyer_count: number;
  /** If a marketing_audiences row already exists for this kind+target, its id; else null. */
  existing_audience_id: string | null;
  disabled?: boolean;
  status_label?: string;
  privacy_label?: string;
  show_count?: boolean;
  /** #4273 — replaces the count line, e.g. "1 follower · also in Your Book". */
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

export interface CircleAudiencePickerState {
  followers: {
    count: number | null;
    state: "loading" | "ready" | "unavailable";
    enabled: boolean;
    reason?: string | null;
  };
  extended: {
    count: number | null;
    state: "loading" | "ready" | "unavailable";
    enabled: boolean;
    reason?: string | null;
  };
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
}) => {
  const isMulti = multiSelect !== undefined;
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set());
  const [peopleCount, setPeopleCount] = useState<PickerCountState>({ state: "none" });
  const [followerTruth, setFollowerTruth] = useState<{
    total: number | null;
    alsoInBook: number | null;
  }>({ total: null, alsoInBook: null });
  const multiKeys = multiSelect?.selectedKeys;

  // A fresh pick each time the sheet opens, from what the composer holds.
  useEffect(() => {
    if (visible && multiKeys !== undefined) setPicked(new Set(multiKeys));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only on open
  }, [visible]);

  // The follower truth behind "{n} followers · also in Your Book".
  useEffect(() => {
    if (!visible || !isMulti || brandId === null || actorId == null) return;
    let cancelled = false;
    void getCombinedAudienceSummary({ actor_id: actorId, brand_id: brandId, sources: [] })
      .then((summary) => {
        if (!cancelled) {
          setFollowerTruth({ total: summary.followersTotal, alsoInBook: summary.followersAlsoInBook });
        }
      })
      .catch(() => {
        // The row keeps today's reach line; the review still shows server totals.
        if (!cancelled) setFollowerTruth({ total: null, alsoInBook: null });
      });
    return () => {
      cancelled = true;
    };
  }, [visible, isMulti, brandId, actorId]);

  const [options, setOptions] = useState<AudienceOption[] | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [bookError, setBookError] = useState<string | null>(null);

  useEffect(() => {
    if (!visible || brandId === null) return;
    let cancelled = false;
    setIsLoading(true);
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
            setBookError(
              "Your Book is unavailable. Retry to load its people count.",
            );
          }
        }
        // #4596 — every event's audience comes from the server's one owner:
        // paid buyers plus going RSVP guests, de-duplicated.
        // Signed out (no actor) there is no host to ask for; the composer
        // always passes one.
        const eventAudiences = actorId == null || eventAudiencesAllowed === false
          ? []
          : await listEventAudiences({ actor_id: actorId, brand_id: brandId });
        // 1) Pull paid orders for this brand (the brand rollup row only).
        //    Same join shape as the audience service uses — RLS-gated.
        const { data: orderData, error: orderErr } = await supabase
          .from("orders")
          .select("event_id, events!inner ( id, title, brand_id )")
          .in("payment_status", ["paid", "partial_refund"])
          .eq("events.brand_id", brandId);
        if (orderErr) throw orderErr;

        // 2) Pull any pre-existing marketing_audiences rows for this brand
        //    so we can attach existing_audience_id to options the operator
        //    has used before.
        const { data: existingAudiences, error: audErr } = await supabase
          .from("marketing_audiences")
          .select("id, query_definition")
          .eq("brand_id", brandId);
        if (audErr) throw audErr;

        if (cancelled) return;

        const orders = (orderData ?? []) as unknown as OrderJoinRow[];
        const audiences = (existingAudiences ??
          []) as unknown as ExistingAudienceRow[];

        // Aggregate: total brand buyers (the rollup row's count).
        const brandBuyerCount = orders.length;

        // Look up existing audience ids by kind+target.
        let existingBrandAudienceId: string | null = null;
        const existingEventAudienceIds = new Map<string, string>();
        for (const a of audiences) {
          if (
            a.query_definition.kind === "brand_buyers" &&
            a.query_definition.brand_id === brandId
          ) {
            existingBrandAudienceId = a.id;
          } else if (
            a.query_definition.kind === "event_buyers" &&
            typeof a.query_definition.event_id === "string"
          ) {
            existingEventAudienceIds.set(a.query_definition.event_id, a.id);
          }
        }

        const existingCircleAudienceIds = new Map<string, string>();
        for (const a of audiences) {
          if (
            (a.query_definition.kind === "brand_followers" ||
              a.query_definition.kind === "brand_circle_extended") &&
            a.query_definition.brand_id === brandId
          ) {
            existingCircleAudienceIds.set(a.query_definition.kind, a.id);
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
        if (circleAudienceEnabled === true) {
          const followerReady = circleReach?.followers.state === "ready";
          const extendedReady = circleReach?.extended.state === "ready";
          built.push(
            {
              key: `followers:${brandId}`,
              name: "Followers",
              kind: "brand_followers",
              target_id: brandId,
              buyer_count: circleReach?.followers.count ?? 0,
              existing_audience_id:
                existingCircleAudienceIds.get("brand_followers") ?? null,
              disabled:
                !followerReady || circleReach?.followers.enabled !== true ||
                (circleReach?.followers.count ?? 0) === 0,
              // Set from the follower truth when the row renders (#4273).
              status_label: followerReady
                ? (circleReach?.followers.count ?? 0) === 0
                  ? "No followers yet"
                  : circleReach?.followers.enabled === true
                    ? undefined
                  : "Messaging is not available for this channel yet."
                : circleReach?.followers.reason ?? "Checking current reach…",
              privacy_label: "Names only",
              show_count: followerReady,
            },
            {
              key: `extended:${brandId}`,
              name: "Friends of followers",
              kind: "brand_circle_extended",
              target_id: brandId,
              buyer_count: circleReach?.extended.count ?? 0,
              existing_audience_id:
                existingCircleAudienceIds.get("brand_circle_extended") ?? null,
              disabled: !extendedReady || circleReach?.extended.enabled !== true,
              status_label: extendedReady
                ? circleReach?.extended.enabled === true
                  ? undefined
                  : "Messaging is not available for this channel yet."
                : circleReach?.extended.reason ??
                  "Not available until people can control extended brand reach in Mingla.",
              privacy_label: "Consent controlled",
              show_count: extendedReady,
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

        // Brand-buyers option (only when the brand has ≥1 paid order).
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
        // extra rows, never the picker itself: a server without the reader
        // yet, a refusal, or a throw before the call even starts leaves them
        // out and the rest of the picker still shows. Logged, not hidden.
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
    circleReach,
    eventAudiencesAllowed,
  ]);

  /**
   * #4273 — a row's final state in the tick-box sheet. The server's follower
   * truth turns "No followers yet" into "{n} followers · also in Your Book", and
   * an empty group says why it is empty instead of offering a tick that adds no one.
   */
  const withEmptyStates = (option: AudienceOption): AudienceOption => {
    if (!isMulti) return option;
    if (option.kind === "brand_followers") {
      const truth = circleReach?.followers.state === "ready" && circleReach.followers.enabled
        ? followerRowStatus({
            reachCount: option.buyer_count,
            followersTotal: followerTruth.total,
            followersAlsoInBook: followerTruth.alsoInBook,
          })
        : null;
      return truth === null
        ? option
        : { ...option, count_label: truth.countLabel, status_label: undefined, disabled: !truth.pickable };
    }
    if (option.kind === "brand_circle_extended") {
      return circleReach?.extended.state === "ready" && circleReach.extended.enabled && option.buyer_count === 0
        ? { ...option, disabled: true, count_label: "0 so far · grows as guests opt in", status_label: undefined }
        : option;
    }
    if (option.kind === "manual_group" && option.buyer_count === 0) {
      return { ...option, disabled: true, status_label: "No one in this group yet" };
    }
    if (option.kind === "all_brand_people" && option.buyer_count === 0) {
      return { ...option, disabled: true };
    }
    // #4596 — an event whose going guests all wait on a duplicate check adds
    // no one yet; the row says why instead of offering an empty tick.
    if (option.kind === "event_buyers" && option.buyer_count === 0) {
      return { ...option, disabled: true };
    }
    return option;
  };

  // #4273 — a tick on a row that has since gone unavailable (a group emptied, reach
  // went stale) is not picked: it adds no one to the count and is not handed back.
  // It stays in `picked`, so the row is ticked again if it comes back.
  const liveOptions = (options ?? [])
    .map(withEmptyStates)
    .filter((option) => option.disabled !== true);
  const liveKeys = new Set(liveOptions.map(sourceKeyForOption));
  const livePicked = [...picked].filter((key) => liveKeys.has(key));
  // A row still checking its reach may yet come back: the count waits for it.
  const pickedRowLoading = (picked.has("followers") && circleReach?.followers.state === "loading") ||
    (picked.has("extended") && circleReach?.extended.state === "loading");
  const countWaiting = options === null || isLoading || pickedRowLoading;

  // "Done · {n} people" is the server's de-duplicated total, never a sum of rows.
  const pickedKey = [...livePicked].sort().join("|");
  useEffect(() => {
    if (!visible || !isMulti) return;
    if (countWaiting) {
      setPeopleCount({ state: picked.size === 0 ? "none" : "counting" });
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
    setPeopleCount({ state: "counting" });
    const timer = setTimeout(() => {
      void getCombinedAudienceSummary({ actor_id: actorId, brand_id: brandId, sources: livePicked })
        .then((summary) => {
          if (!cancelled) setPeopleCount({ state: "ready", people: summary.peopleCount });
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

  const togglePicked = (key: string): void => {
    setPicked((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const renderOption = (rawOption: AudienceOption): React.ReactElement => {
    const option = withEmptyStates(rawOption);
    const optionKey = sourceKeyForOption(option);
    const isSelected = isMulti
      ? picked.has(optionKey) && option.disabled !== true
      : option.existing_audience_id !== null && option.existing_audience_id === selectedAudienceId;
    const peopleAudience = option.kind === "manual_group" || option.kind === "all_brand_people" || option.kind === "brand_followers" || option.kind === "brand_circle_extended";
    const Icon = option.kind === "all_brand_people"
      ? BookOpen
      : option.kind === "brand_followers"
        ? Radio
        : option.kind === "brand_circle_extended"
          ? Network
          : option.kind === "manual_group"
            ? UsersRound
            : ShoppingBag;
    const audienceMeaning = option.kind === "all_brand_people"
      ? "Owned by your brand"
      : option.kind === "brand_followers" || option.kind === "brand_circle_extended"
        ? "Mingla reach"
        : option.kind === "manual_group"
          ? "Saved group"
          : option.event !== undefined
            ? eventRowMeaning(option.event.shape)
            : "Automatic buyer group";
    const countLabel = option.count_label ?? `${option.buyer_count} ${peopleAudience ? (option.buyer_count === 1 ? "person" : "people") : (option.buyer_count === 1 ? "buyer" : "buyers")}`;
    const showCount = option.show_count !== false;
    const spokenMeta = [showCount || option.count_label !== undefined ? countLabel : null, option.status_label]
      .filter(Boolean)
      .join(". ");
    return <Pressable key={option.key} disabled={option.disabled} onPress={() => {
        if (isMulti) { togglePicked(optionKey); return; }
        onSelect(option); onClose();
      }} accessibilityRole={isMulti ? "checkbox" : "button"}
      accessibilityLabel={`Pick audience ${option.name}. ${spokenMeta}. ${audienceMeaning}.${option.privacy_label ? ` ${option.privacy_label}.` : ""}${option.disabled ? " Unavailable." : ""}`}
      accessibilityState={isMulti
        ? { checked: isSelected, disabled: option.disabled === true }
        : { selected: isSelected, disabled: option.disabled === true }} style={({ pressed }) => [styles.row, isSelected ? styles.rowSelected : null, option.disabled ? styles.rowDisabled : null, pressed ? styles.rowPressed : null]}>
      {isMulti ? <TickBox on={isSelected} /> : null}
      <View style={styles.rowIcon}><Icon size={20} color={color.text1} strokeWidth={2} /></View>
      <View style={styles.rowCopy}>
        <View style={styles.rowTitleLine}>
          <Text style={styles.rowName} numberOfLines={1}>{option.name}</Text>
          {option.privacy_label ? <Text style={styles.privacyPill}>{option.privacy_label}</Text> : null}
        </View>
        {showCount || option.count_label !== undefined ? (
          <Text style={styles.rowMeta}>{option.kind === "all_brand_people" && option.buyer_count === 0 ? "No saved people yet" : countLabel}</Text>
        ) : null}
        {option.status_label ? <Text style={styles.rowStatus}>{option.status_label}</Text> : null}
      </View>
      {isSelected && !isMulti ? <Check size={20} color={color.text1} strokeWidth={2.5} /> : null}
    </Pressable>;
  };

  const renderLegacyOption = (option: AudienceOption): React.ReactElement => {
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
  };

  // #4273 — "Select all" means every group that has people.
  const selectableOptions = liveOptions;
  const allPicked = selectableOptions.length > 0 &&
    selectableOptions.every((option) => picked.has(sourceKeyForOption(option)));
  const toggleAll = (): void => {
    setPicked(allPicked ? new Set() : new Set(selectableOptions.map(sourceKeyForOption)));
  };
  const handleDone = (): void => {
    if (multiSelect === undefined) return;
    multiSelect.onDone(
      liveOptions.filter((option) => picked.has(sourceKeyForOption(option))),
    );
    onClose();
  };
  const doneDisabled = peopleCount.state === "none" || peopleCount.state === "counting";

  // SC-13 deliberately does not render the intermediate rework copy
  // "Choose Your Book or an Automatic buyer group." while the feature is OFF;
  // OFF preserves the exact origin/main copy and row semantics below.

  return (
    // #4273 — tick boxes need room: half a phone left the rows about 110pt.
    <Sheet visible={visible} onClose={onClose} snapPoint={isMulti ? "full" : "half"}>
      <View style={styles.host}>
        <Text style={styles.title}>{circleAudienceEnabled === true ? "Choose who gets this" : "Pick an audience"}</Text>
        <Text style={styles.subtitle}>
          {circleAudienceEnabled === true
            ? "Choose from your brand’s Book, its Mingla reach, or a saved group. Private contact details stay private."
            : manualGroupsEnabled === true
            ? "Choose Your Book, a Manual group, or an Automatic buyer group."
            : "Your Book shows active saved people; buyer lists come from paid orders."}
        </Text>
        {bookError !== null ? (
          <Text accessibilityRole="alert" style={styles.errorText}>
            {bookError}
          </Text>
        ) : null}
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
          <ScrollView
            style={styles.list}
            contentContainerStyle={styles.listContent}
            keyboardShouldPersistTaps="handled"
          >
            {isMulti ? (
              <Pressable
                onPress={toggleAll}
                disabled={selectableOptions.length === 0}
                accessibilityRole="checkbox"
                accessibilityLabel="Select all. Every group that has people."
                accessibilityState={{ checked: allPicked, disabled: selectableOptions.length === 0 }}
                testID="audience-picker-select-all"
                style={({ pressed }) => [styles.row, allPicked ? styles.rowSelected : null, pressed ? styles.rowPressed : null]}
              >
                <TickBox on={allPicked} />
                <View style={styles.rowCopy}>
                  <Text style={styles.rowName}>Select all</Text>
                  <Text style={styles.rowMeta}>Every group that has people</Text>
                </View>
              </Pressable>
            ) : null}
            {circleAudienceEnabled === true ? [
              { title: "Your brand", data: options.filter((option) => option.kind === "all_brand_people") },
              { title: "Mingla reach", data: options.filter((option) => option.kind === "brand_followers" || option.kind === "brand_circle_extended") },
              { title: "Groups", data: options.filter((option) => option.kind === "manual_group") },
              { title: "Automatic", data: options.filter((option) => option.kind === "brand_buyers" || option.kind === "event_buyers" || option.kind === "event_invitees") },
            ].map((section) => (
              <View key={section.title} style={styles.section}>
                <Text accessibilityRole="header" style={styles.sectionTitle}>{section.title}</Text>
                {section.data.length === 0 ? <Text style={styles.sectionEmpty}>None yet</Text> : section.data.map(renderOption)}
                {section.title === "Mingla reach" &&
                    circleReach?.followers.state === "unavailable" &&
                    onRetryCircleReach !== undefined ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Retry follower reach"
                    onPress={onRetryCircleReach}
                    style={({ pressed }) => [styles.retryButton, pressed ? styles.rowPressed : null]}
                  >
                    <Text style={styles.retryLabel}>Retry</Text>
                  </Pressable>
                ) : null}
              </View>
            )) : manualGroupsEnabled === true ? [
              { title: "Your Book", data: options.filter((option) => option.kind === "all_brand_people") },
              { title: "Manual groups", data: options.filter((option) => option.kind === "manual_group") },
              { title: "Automatic groups", data: options.filter((option) => option.kind === "brand_buyers" || option.kind === "event_buyers" || option.kind === "event_invitees") },
            ].map((section) => (
              <View key={section.title} style={styles.section}>
                <Text accessibilityRole="header" style={styles.sectionTitle}>{section.title}</Text>
                {section.data.length === 0 ? <Text style={styles.sectionEmpty}>None yet</Text> : section.data.map(renderOption)}
              </View>
            )) : options.map(renderLegacyOption)}
          </ScrollView>
        )}
        {circleAudienceEnabled === true ? (
          <Text style={styles.privacyNote}>
            Mingla keeps follower contact details hidden. You see names and reach totals only.
          </Text>
        ) : null}
        {isMulti ? (
          <Pressable
            onPress={handleDone}
            disabled={doneDisabled}
            accessibilityRole="button"
            accessibilityLabel={pickerDoneLabel(peopleCount)}
            accessibilityState={{ disabled: doneDisabled }}
            testID="audience-picker-done"
            style={({ pressed }) => [
              styles.doneButton,
              doneDisabled ? styles.doneButtonDisabled : null,
              pressed && !doneDisabled ? styles.rowPressed : null,
            ]}
          >
            <Text style={[styles.doneLabel, doneDisabled ? styles.doneLabelDisabled : null]}>
              {pickerDoneLabel(peopleCount)}
            </Text>
          </Pressable>
        ) : null}
      </View>
    </Sheet>
  );
};

const TickBox: React.FC<{ on: boolean }> = ({ on }) => (
  <View style={[styles.tickBox, on ? styles.tickBoxOn : null]}>
    {on ? <Check size={14} color={color.ink} strokeWidth={3} /> : null}
  </View>
);

const styles = StyleSheet.create({
  tickBox: {
    width: 22,
    height: 22,
    borderRadius: 6,
    borderWidth: 1.5,
    borderColor: color.lineStrong,
    alignItems: "center",
    justifyContent: "center",
  },
  tickBoxOn: { borderColor: color.paper, backgroundColor: color.paper },
  doneButton: {
    minHeight: 52,
    borderRadius: radius.full,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: color.accent,
  },
  doneButtonDisabled: {
    backgroundColor: Platform.OS === "android" ? color.card : color.fill.inset,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
  },
  doneLabel: { ...type.body, color: color.ink, fontWeight: "700" },
  doneLabelDisabled: { color: color.text3 },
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
    marginTop: space[2],
  },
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
    paddingVertical: space[2],
    borderRadius: radius.lg,
    overflow: "hidden",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: Platform.OS === "android" ? color.lineStrong : color.line,
    backgroundColor: Platform.OS === "android" ? color.card : color.fill.inset,
    gap: space[2],
  },
  rowSelected: {
    borderColor: color.paper,
    backgroundColor: Platform.OS === "android" ? color.card : color.fill.tabOn,
  },
  rowPressed: {
    opacity: 0.85,
  },
  rowDisabled: { opacity: 0.52 },
  rowIcon: {
    width: 42,
    height: 42,
    borderRadius: 21,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: Platform.OS === "android" ? color.card : color.fill.tile,
  },
  rowCopy: { flex: 1, gap: 3 },
  rowTitleLine: { flexDirection: "row", alignItems: "center", gap: space[1] },
  rowName: {
    ...type.body,
    color: color.text1,
    fontWeight: "600",
  },
  rowMeta: {
    ...type.small,
    color: color.text2,
  },
  rowStatus: {
    ...type.small,
    color: color.text3,
  },
  privacyPill: {
    ...type.label,
    color: color.text2,
    borderRadius: radius.full,
    paddingHorizontal: space[1],
    paddingVertical: 2,
    overflow: "hidden",
    backgroundColor: color.fill.tile,
  },
  privacyNote: {
    ...type.small,
    color: color.text3,
    paddingHorizontal: space[1],
    paddingBottom: space[2],
  },
  retryButton: {
    minHeight: 44,
    alignSelf: "flex-start",
    justifyContent: "center",
    paddingHorizontal: space[4],
    borderRadius: radius.full,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.lineStrong,
  },
  retryLabel: { ...type.small, color: color.text1, fontWeight: "700" },
});
