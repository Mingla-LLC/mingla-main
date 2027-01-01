/**
 * ORCH-1150 — RsvpGuestConsole (A2 + A2-NEW host remove).
 * ORCH-1334 — read-time identity + provenance: avatar, real name, "On Mingla" /
 * "RSVP'd on web" source badge, a PRESS-ISOLATED tappable row body that opens the
 * new guest-detail sheet. The write path is untouched; identity is resolved by
 * host_list_rsvp_guests at read time.
 *
 * A full-screen host console (NOT a sheet) for an RSVP event: pending approvals
 * (Approve / Deny per row + Approve-all), the Going list (each row carries a
 * Remove action → confirm dialog → approved→denied), and a read-only Waitlist.
 *
 * Constitution #1 (no dead taps): Approve / Deny / Remove / Approve-all all fire
 * a real mutation AND stay isolated from the row-body press target (the tappable
 * body is a Pressable SIBLING of the action cluster — tapping an action never
 * opens the sheet, tapping the body never fires an action). Constitution #3 (no
 * silent failures): per-row failures toast. Android glass: rows use the opaque
 * fallback.
 *
 * See SPEC_ORCH-1150 §5.4 + SPEC_ORCH-1334 §4E.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Image,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import { FocusAnchor, FocusRow, useFocusRow } from "../ui/FocusRow";
import { useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import {
  radius as radiusTokens,
  color,
  space,
  type,
  materials,
} from "../../constants/designSystem";
import { Button } from "../ui/Button";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { Icon } from "../ui/Icon";
import { Input } from "../ui/Input";
import { ScreenHeader } from "../ui/ScreenHeader";
import { Toast } from "../ui/Toast";
import { readRpcFailureMessage, rsvpRpcFailureCopy } from "../../services/rsvpRpcFailure";
import {
  useBulkApproveRsvps,
  useCheckInRsvpGuest,
  useRemoveHeldRsvpGuest,
  useRsvpApprovalMode,
  useRsvpGuestList,
  useSetRsvpStatus,
} from "../../hooks/useRsvpApprovals";
import type { RsvpGuest, RsvpSourceValue } from "../../services/rsvpApprovals";
import type { RosterAnswerIndex } from "../../utils/guestRosterAnswers";
import { normalizeFontScale } from "../../constants/dynamicType";
import { deferAfterDismiss } from "../../utils/deferAfterDismiss";
import {
  manualCheckInFailureCopy,
  manualCheckInOutcome,
  markPlusGuestCheckedIn,
  rsvpCheckinLine,
  type RsvpPlusGuest,
} from "../../utils/rsvpGuestDisplay";
import { DoorLoyalty } from "../scanner/loyalty/DoorLoyalty";
import type { DoorLoyaltyGuest } from "../scanner/loyalty/DoorLoyaltySlot";
import type { ListWatch } from "../scanner/loyalty/LoyaltyCardButton";
import { RsvpGuestDetailSheet } from "./RsvpGuestDetailSheet";
import { SourceRefundStatusChip } from "../refunds/SourceRefundStatusChip";
import { useEventRsvpContributionRefunds } from "../../hooks/useRsvpContributionRefunds";
import { requestRsvpContributionRefund } from "../../services/sourceRefundService";
import { AvatarLetters } from "../ui/AvatarLetters";

const GuestAnswersPanel = React.lazy(() =>
  import("../forms/formsOwner").then((module) => ({ default: module.GuestAnswersPanel })),
);
const GuestFormRequestRow = React.lazy(() =>
  import("../forms/formsOwner").then((module) => ({ default: module.GuestFormRequestRow })),
);
// #4931: the roster answers come through the forms owner too, so the forms hooks and service
// never join the eager web `__common` chunk (bundle-baseline-movement).
const RosterAnswersProbe = React.lazy(() =>
  import("../forms/formsOwner").then((module) => ({ default: module.RosterAnswersProbe })),
);

const ROW_BG = Platform.select({
  ios: color.fill.inset,
  android: materials.control.solidFill,
  default: color.fill.inset,
});
const ROW_BG_PRESSED = Platform.select({
  ios: color.fill.tile,
  android: color.card3,
  default: color.fill.tile,
});

// ORCH-1334 — avatar helpers copied inline (byte-for-byte from
// app/event/[id]/guests/index.tsx:88-101 per SPEC §4E-10; NOT refactored into a
// shared util this ORCH).
const getInitials = (name: string): string => {
  const parts = name.trim().split(/\s+/).filter((p) => p.length > 0);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
};

// ORCH-1334 — source-badge palette. Both badge texts are AA-safe LIGHTENED tokens
// on their translucent tinted fills over the dark row (WCAG AA kit I-38/I-39;
// SPEC §4E-4). The "On Mingla" text uses #ffa94d, NOT the brand color.accent
// #eb7825 which measures 3.94:1 (iOS) / 3.38:1 (Android) on the composited
// color.accentLine fill — below AA 4.5:1 for 11px/600 normal text; #ffa94d measures
// 6.00:1 (iOS) / 5.15:1 (Android). The web badge uses #7ab0ff — the token #3b82f6
// measures ~4.28:1 on the info-tint fill, below AA; #7ab0ff measures 6.43:1 (iOS)
// / 5.45:1 (Android).
const APP_BADGE_TEXT = color.accentText;
const WEB_BADGE_TEXT = color.infoText;
const WEB_BADGE_BORDER = color.infoTint;

interface GuestAvatarProps {
  guest: RsvpGuest;
  size: number;
}

/** ORCH-1334 — profile image for app members (with initials fallback on error/
 *  absence), hue-hashed initials tile for web guests. Never fabricates a photo. */
export const GuestAvatar: React.FC<GuestAvatarProps> = ({ guest, size }) => {
  const [imgFailed, setImgFailed] = useState<boolean>(false);
  const showImage =
    guest.source === "app" &&
    typeof guest.avatarUrl === "string" &&
    guest.avatarUrl.length > 0 &&
    !imgFailed;

  const dimensionStyle = {
    width: size,
    height: size,
    borderRadius: radiusTokens.full,
  };

  if (showImage) {
    return (
      <Image
        source={{ uri: guest.avatarUrl as string }}
        style={[styles.avatarBase, dimensionStyle]}
        onError={() => setImgFailed(true)}
        accessibilityLabel={`${guest.displayName} avatar`}
      />
    );
  }

  return (
    <View
      style={[
        styles.avatarBase,
        dimensionStyle,
        styles.avatarInitials,
      ]}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <AvatarLetters style={[styles.avatarInitialsText, { fontSize: size * 0.4 }]}>
        {getInitials(guest.displayName)}
      </AvatarLetters>
    </View>
  );
};

interface SourceBadgeProps {
  source: RsvpSourceValue;
}

/** ORCH-1334 — the "where from" answer. The WORD carries the meaning (not
 *  color-only, per §4E-7). */
export const SourceBadge: React.FC<SourceBadgeProps> = ({ source }) => {
  const isApp = source === "app";
  return (
    <View
      style={[
        styles.badge,
        isApp
          ? { backgroundColor: color.accentTint, borderColor: color.accentLine }
          : { backgroundColor: color.infoTint, borderColor: WEB_BADGE_BORDER },
      ]}
    >
      <Text
        style={[styles.badgeText, { color: isApp ? APP_BADGE_TEXT : WEB_BADGE_TEXT }]}
      >
        {isApp ? "On Mingla" : "RSVP'd on web"}
      </Text>
    </View>
  );
};

export interface RsvpGuestConsoleProps {
  /** #4931: the guest a tapped push is about. */
  focusGuestId?: string | null;
  eventId: string;
  eventTitle?: string | null;
}

const isConfirmed = (g: RsvpGuest): boolean =>
  g.rsvpStatus === "going" && g.approvalStatus === "approved";

const checkinLine = (guest: RsvpGuest): string | null => {
  if (!isConfirmed(guest)) return null;
  // #4508 P3: a hand check-in reads "Checked in by hand" (rsvpCheckinLine).
  return rsvpCheckinLine({
    checkedInAt: guest.checkedInAt,
    plusCount: guest.plusCount,
    plusCheckedInCount: guest.plusCheckedInCount,
    plusCheckins: guest.plusCheckins,
    formatTime: (iso: string) => new Date(iso).toLocaleTimeString(undefined, {
      hour: "numeric", minute: "2-digit",
    }),
  });
};

/** #4931: the trailing "c/of" count (people checked in over people coming); `successText` when everyone is in. */
const CheckCountPill: React.FC<{ guest: RsvpGuest }> = ({ guest }) => {
  const of = 1 + guest.plusCount;
  const checked = Math.min(of, (guest.checkedInAt ? 1 : 0) + guest.plusCheckedInCount);
  const done = checked >= of;
  return (
    <View
      style={styles.countPill}
      accessible
      accessibilityLabel={`${checked} of ${of} checked in`}
      testID={`rsvp-check-count-${guest.id}`}
    >
      <Text style={[styles.countPillText, done && styles.countPillTextDone]} numberOfLines={1}>{`${checked}/${of}`}</Text>
    </View>
  );
};

export const RsvpGuestConsole: React.FC<RsvpGuestConsoleProps> = ({
  eventId,
  eventTitle, focusGuestId = null }) => {
  const insets = useSafeAreaInsets();
  const [watch, setWatch] = useState<ListWatch>({}); // #5022
  const router = useRouter();
  const { data, isLoading, isError, refetch } = useRsvpGuestList(eventId);
  const { data: approvalMode } = useRsvpApprovalMode(eventId);
  const setStatus = useSetRsvpStatus(eventId);
  const bulkApprove = useBulkApproveRsvps(eventId);
  const contributionRefunds = useEventRsvpContributionRefunds(eventId);
  const [refundPendingId, setRefundPendingId] = useState<string | null>(null);
  const [checkinFilter, setCheckinFilter] = useState<"all" | "not_checked_in" | "checked_in">("all");
  // #4931: header search over name, email and phone.
  const [searchOpen, setSearchOpen] = useState(false);
  const [search, setSearch] = useState("");
  // #4931: answered / not answered per guest, from the live form's answers (null: no live form, so no dot).
  const [rosterAnswers, setRosterAnswers] = useState<RosterAnswerIndex | null>(null);

  const [toast, setToast] = useState<{ visible: boolean; message: string }>({
    visible: false,
    message: "",
  });
  const [removeTarget, setRemoveTarget] = useState<RsvpGuest | null>(null);
  // ORCH-1334 — the guest whose detail sheet is open (null = closed).
  const [selectedGuest, setSelectedGuest] = useState<RsvpGuest | null>(null);
  // #1376 [rsvp-console-modal-fix] Bug 2 — the sheet's OWN error notice, driven
  // into a <Toast> nested INSIDE RsvpGuestDetailSheet's <Sheet> (null = hidden).
  // Sheet approve/deny failures route here (not the console-root sibling <Toast>,
  // which iOS New-Arch drops while the sheet modal is up).
  const [sheetNotice, setSheetNotice] = useState<string | null>(null);
  // #4508 - the sheet notice is an error unless a hand check-in just worked.
  const [sheetNoticeKind, setSheetNoticeKind] = useState<"error" | "success">("error");
  const checkInGuest = useCheckInRsvpGuest(eventId);
  const removeHeld = useRemoveHeldRsvpGuest(eventId);
  const [checkingInGuestId, setCheckingInGuestId] = useState<string | null>(null);
  // #4508 - plus-ones admitted by hand this session (id -> time), shown at once
  // while the refreshed guest list is on its way.
  const [handCheckedIn, setHandCheckedIn] = useState<Record<string, string>>({});
  // #5022 — whose loyalty card to show: a guest they brought shows inside the
  // sheet they were checked in from, everyone else under the list.
  const [loyaltyFor, setLoyaltyFor] = useState<DoorLoyaltyGuest | null>(null);
  const loyaltyInSheet = loyaltyFor?.ref.startsWith("guest:") === true;
  // #1376 SC-1b — mirror the latest open-sheet guest so the DEFERRED remove-confirm
  // (handleSheetRemove) can bail if a new sheet re-opened within the ~340ms defer
  // window, never presenting a ConfirmDialog over a freshly re-opened sheet.
  const selectedGuestRef = useRef<RsvpGuest | null>(selectedGuest);
  useEffect(() => {
    selectedGuestRef.current = selectedGuest;
  }, [selectedGuest]);

  const guests = useMemo<RsvpGuest[]>(() => data ?? [], [data]);
  const needle = search.trim().toLowerCase();
  const matchesSearch = useCallback((g: RsvpGuest): boolean =>
    needle.length === 0 ||
    g.displayName.toLowerCase().includes(needle) ||
    (g.email ?? "").toLowerCase().includes(needle) ||
    (g.phone ?? "").toLowerCase().includes(needle), [needle]);
  const pending = useMemo(() => guests.filter((g) => g.approvalStatus === "pending" && matchesSearch(g)), [guests, matchesSearch]);
  const going = useMemo(() => guests.filter((g) => isConfirmed(g) && matchesSearch(g)), [guests, matchesSearch]);
  const goingAll = useMemo(() => guests.filter(isConfirmed), [guests]);
  const checkedInTotal = useMemo(
    () => goingAll.reduce((sum, g) => sum + (g.checkedInAt ? 1 : 0) + g.plusCheckedInCount, 0),
    [goingAll],
  );
  const visibleGoing = useMemo(() => going.filter((guest) => {
    if (checkinFilter === "all") return true;
    const checked = (guest.checkedInAt ? 1 : 0) + guest.plusCheckedInCount;
    return checkinFilter === "checked_in" ? checked > 0 : checked === 0;
  }), [checkinFilter, going]);
  const waitlisted = useMemo(
    () => guests.filter((g) => g.rsvpStatus === "waitlisted" && matchesSearch(g)),
    [guests, matchesSearch],
  );
  // ORCH-1150 R2 D-10: read-only "Maybe" group — non-binding, cap-neutral guests
  // (auto-approved). No approve/deny actions; the host just sees who might come.
  const maybe = useMemo(
    () => guests.filter((g) => g.rsvpStatus === "maybe" && matchesSearch(g)),
    [guests, matchesSearch],
  );
  const contributionByRsvp = useMemo(
    () =>
      new Map(
        (contributionRefunds.data ?? [])
          .filter((item) => item.rsvpId !== null)
          .map((item) => [item.rsvpId as string, item]),
      ),
    [contributionRefunds.data],
  );

  const showToast = useCallback((message: string): void => {
    setToast({ visible: true, message });
  }, []);

  const handleApprove = useCallback(
    (g: RsvpGuest): void => {
      setStatus.mutate(
        { rsvpId: g.id, status: "approved" },
        {
          // issue #3047 — "Try again." was said for EVERY failure, including the
          // terminal 404 business_set_rsvp_guest_status returns in production
          // today, where no number of retries can succeed. rsvpRpcFailureCopy
          // reads the code and tells the truth.
          onError: (error) =>
            showToast(rsvpRpcFailureCopy(error, `approve ${g.displayName}`)),
        },
      );
    },
    [setStatus, showToast],
  );

  const handleDeny = useCallback(
    (g: RsvpGuest): void => {
      setStatus.mutate(
        { rsvpId: g.id, status: "denied" },
        {
          // issue #3047 — terminal-aware, see handleApprove.
          onError: (error) =>
            showToast(rsvpRpcFailureCopy(error, `decline ${g.displayName}`)),
        },
      );
    },
    [setStatus, showToast],
  );

  const handleConfirmRemove = useCallback((): void => {
    const g = removeTarget;
    if (g === null) return;
    setStatus.mutate(
      { rsvpId: g.id, status: "denied" },
      {
        onSuccess: () => setRemoveTarget(null),
        // issue #3047 — terminal-aware, see handleApprove.
        onError: (error) => {
          setRemoveTarget(null);
          showToast(rsvpRpcFailureCopy(error, `remove ${g.displayName}`));
        },
      },
    );
  }, [removeTarget, setStatus, showToast]);

  const handleBulkApprove = useCallback((): void => {
    bulkApprove.mutate(undefined, {
      onSuccess: (res) => {
        if (res.skippedForCapacity > 0) {
          showToast(`Approved ${res.approvedCount}. ${res.skippedForCapacity} didn't fit your limit.`);
        }
      },
      // issue #3047 — terminal-aware, see handleApprove.
      onError: (error) =>
        showToast(rsvpRpcFailureCopy(error, "approve everyone")),
    });
  }, [bulkApprove, showToast]);

  // ORCH-1334 — sheet-scoped host actions. Approve/Deny fire the mutation and
  // close the sheet on success; Remove closes the sheet FIRST, then defers the
  // confirm dialog past the sheet's dismissal (no modal-over-modal).
  //
  // #1376 [rsvp-console-modal-fix] Bug 2 — on FAILURE the sheet stays OPEN by
  // design (the host retries in-context), so the error can't be deferred past a
  // dismissal that never happens; it routes to the sheet's own nested <Toast>
  // via setSheetNotice, NOT the console-root sibling showToast (which iOS drops
  // while the sheet modal is up).
  const handleSheetApprove = useCallback(
    (g: RsvpGuest): void => {
      setStatus.mutate(
        { rsvpId: g.id, status: "approved" },
        {
          onSuccess: () => setSelectedGuest(null),
          // issue #3047 — terminal-aware, see handleApprove. Still routed to the
          // sheet's own nested Toast (#1376), never the console-root sibling.
          onError: (error) =>
            setSheetNotice(rsvpRpcFailureCopy(error, `approve ${g.displayName}`)),
        },
      );
    },
    [setStatus],
  );

  const handleSheetDeny = useCallback(
    (g: RsvpGuest): void => {
      setStatus.mutate(
        { rsvpId: g.id, status: "denied" },
        {
          onSuccess: () => setSelectedGuest(null),
          // issue #3047 — terminal-aware, see handleApprove. Still routed to the
          // sheet's own nested Toast (#1376), never the console-root sibling.
          onError: (error) =>
            setSheetNotice(rsvpRpcFailureCopy(error, `decline ${g.displayName}`)),
        },
      );
    },
    [setStatus],
  );

  // #1376 Bug 1 — close-then-DEFER (NOT nest). Close the detail sheet FIRST, then
  // open the SHARED remove ConfirmDialog only AFTER the sheet's native modal has
  // fully dismissed, via the shipped deferAfterDismiss helper (#1360). Opening the
  // sibling ConfirmDialog in the SAME tick makes its <Modal> contend for the
  // screen-root VC during the sheet's 280ms unmount window and iOS New-Arch drops
  // it — the confirm never appears (device-proven on #1376). We do NOT nest the
  // ConfirmDialog inside the sheet because it is SHARED with the row-level Remove
  // (no sheet open there); only the sheet path's timing is fixed.
  // SC-1b guard: skip the confirm if a new sheet re-opened within the defer window.
  const handleSheetRemove = useCallback((g: RsvpGuest): void => {
    setSelectedGuest(null);
    deferAfterDismiss(() => {
      if (selectedGuestRef.current === null) {
        setRemoveTarget(g);
      }
    });
  }, []);

  // #1376 Bug 2 — open a guest's detail sheet, clearing any stale sheet notice so
  // a prior approve/deny error never re-appears over a freshly opened sheet.
  const handleSelectGuest = useCallback((g: RsvpGuest): void => {
    setSheetNotice(null);
    setSheetNoticeKind("error");
    setLoyaltyFor(null);
    setSelectedGuest(g);
  }, []);

  // #4508 - admit an unclaimed plus-one by hand. Every answer is shown in the
  // sheet's own Toast (I-SUB-SHEET-INSIDE-PARENT), truthfully: a refusal says
  // why and the row stays as it was.
  const handleCheckInGuest = useCallback(
    (pg: RsvpPlusGuest): void => {
      setSheetNotice(null);
      setCheckingInGuestId(pg.id);
      setLoyaltyFor(null); // The last guest's card goes before the next check-in starts.
      checkInGuest.mutate(
        { guestId: pg.id },
        {
          onSuccess: (res) => {
            const outcome = manualCheckInOutcome(res);
            if (outcome.kind === "checked_in") {
              setHandCheckedIn((prev) => ({
                ...prev,
                [pg.id]: outcome.checkedInAt ?? new Date().toISOString(),
              }));
              setSheetNoticeKind("success");
              setLoyaltyFor({ ref: `guest:${pg.id}` });
            } else {
              setSheetNoticeKind("error");
            }
            setSheetNotice(outcome.message);
          },
          onError: (error) => {
            setSheetNoticeKind("error");
            setSheetNotice(
              manualCheckInFailureCopy(readRpcFailureMessage(error)) ??
                rsvpRpcFailureCopy(error, `check in ${pg.name}`),
            );
          },
          onSettled: () => setCheckingInGuestId(null),
        },
      );
    },
    [checkInGuest],
  );

  const handleRemoveHeldGuest = useCallback(
    (pg: RsvpPlusGuest): void => {
      setSheetNotice(null);
      removeHeld.mutate(
        { guestId: pg.id },
        {
          onSuccess: () => {
            setSheetNoticeKind("success");
            setSheetNotice("Extra spot removed.");
          },
          onError: (error) => {
            setSheetNoticeKind("error");
            setSheetNotice(rsvpRpcFailureCopy(error, "remove this extra spot"));
          },
        },
      );
    },
    [removeHeld],
  );

  // The open sheet shows the freshest copy of its guest from the live list,
  // with any hand check-in applied straight away.
  const sheetGuest = useMemo<RsvpGuest | null>(() => {
    if (selectedGuest === null) return null;
    const live = guests.find((g) => g.id === selectedGuest.id) ?? selectedGuest;
    let plusCheckins = live.plusCheckins;
    for (const [id, at] of Object.entries(handCheckedIn)) {
      plusCheckins = markPlusGuestCheckedIn(plusCheckins, id, at);
    }
    return plusCheckins === live.plusCheckins ? live : { ...live, plusCheckins };
  }, [guests, handCheckedIn, selectedGuest]);

  const handleRefundContribution = useCallback(
    (contributionId: string): void => {
      setRefundPendingId(contributionId);
      void requestRsvpContributionRefund({
        eventId,
        contributionId,
        mode: "discretionary",
        reason: "Organizer-approved RSVP contribution refund",
      }).then(async () => {
        await contributionRefunds.refetch();
        showToast("Contribution refund requested.");
      }).catch(() => {
        showToast("Couldn't request this refund. Try again.");
      }).finally(() => setRefundPendingId(null));
    },
    [contributionRefunds, eventId, showToast],
  );

  // ORCH-1334 — one row: a press-isolated tappable body (avatar + name + source
  // badge, opens the sheet) SIBLING to the trailing action/status cluster.
  const focus = useFocusRow(focusGuestId);

  const bodyMin = rowBodyMin(useWindowDimensions().fontScale);
  const renderRow = useCallback(
    (g: RsvpGuest, trailing: React.ReactNode, testID?: string): React.ReactElement => (
      <FocusRow key={g.id} id={g.id} focus={focus}>
      <View key={g.id}>
      <View style={styles.guestRow} testID={testID}>
        <Pressable
          style={({ pressed }) => [
            styles.rowBody,
            { minWidth: bodyMin },
            pressed ? { backgroundColor: ROW_BG_PRESSED, opacity: 0.92 } : null,
          ]}
          onPress={() => handleSelectGuest(g)}
          accessibilityRole="button"
          accessibilityLabel={`${g.displayName}, ${
            g.source === "app" ? "on Mingla" : "RSVP'd on web"
          }. Tap for details.`}
          testID={`rsvp-row-${g.id}`}
        >
          <GuestAvatar guest={g} size={40} />
          <View style={styles.guestInfo}>
            <Text style={styles.guestName}>
              {g.displayName}
              {g.plusCount > 0 ? <Text style={styles.plusChip}>  +{g.plusCount}</Text> : null}
            </Text>
            <View style={styles.metaRow}>
              {rosterAnswers !== null ? (
                <View style={[styles.answerDot, { backgroundColor: rosterAnswers.byRsvp.has(g.id) ? color.success : color.warning }]} testID={`rsvp-answer-dot-${g.id}`} />
              ) : null}
              <Text style={styles.guestContact}>
                {[
                  rosterAnswers !== null ? (rosterAnswers.byRsvp.has(g.id) ? "Answered" : "Not answered") : null,
                  g.source === "app" ? "On Mingla" : "Web RSVP",
                ].filter((part): part is string => part !== null).join(" · ")}
              </Text>
            </View>
          </View>
        </Pressable>
        <View style={styles.refundTrailing}>
          {contributionByRsvp.get(g.id)?.refund ? (
            <SourceRefundStatusChip
              refund={contributionByRsvp.get(g.id)!.refund!}
            />
          ) : null}
          {trailing}
        </View>
      </View>
      <DoorLoyalty part="LoyaltyCardButton"
        eventId={eventId}
        guestName={g.displayName}
        isIn={isConfirmed(g) && Boolean(g.checkedInAt)}
        setWatch={setWatch}
        style={styles.loyaltyOpen}
        onPress={() => setLoyaltyFor({ ref: `rsvp:${g.id}`, opened: true })}
      />
      </View>
      </FocusRow>
    ),
    [focus, bodyMin, contributionByRsvp, eventId, handleSelectGuest, rosterAnswers],
  );

  const renderHeader = (): React.ReactElement => (
    <>
      <ScreenHeader
        testID="rsvp-console-header"
        leading="back"
        onLeadingPress={() => router.back()}
        title="Guests"
        subtitle={isLoading || isError ? undefined : `${goingAll.length} going · ${checkedInTotal} checked in`}
        actions={[{ icon: "search", label: "Search guests", onPress: () => setSearchOpen((v) => !v), testID: "rsvp-console-search" }]}
      />
      {searchOpen ? (
        <View style={styles.searchRow}>
          <View style={styles.searchField}>
            <Input value={search} onChangeText={setSearch} placeholder="Name, email or phone" variant="text" />
          </View>
          <Button variant="ghost" size="sm" label="Cancel" onPress={() => { setSearch(""); setSearchOpen(false); }} testID="rsvp-console-search-cancel" />
        </View>
      ) : null}
    </>
  );

  // ---- States ----
  if (isLoading) {
    return (
      <View style={[styles.host, { paddingTop: insets.top, backgroundColor: color.canvas }]}>
        {renderHeader()}
        <View style={styles.center}>
          <ActivityIndicator size="large" color={color.accent} />
        </View>
      </View>
    );
  }

  if (isError) {
    return (
      <View style={[styles.host, { paddingTop: insets.top, backgroundColor: color.canvas }]}>
        {renderHeader()}
        <View style={styles.center}>
          <Text style={styles.emptyTitle}>Couldn&apos;t load guests.</Text>
          <Button label="Tap to retry" variant="secondary" size="md" onPress={() => void refetch()} />
        </View>
      </View>
    );
  }

  return (
    <View style={[styles.host, { paddingTop: insets.top, backgroundColor: color.canvas }]} {...watch}>
      {renderHeader()}
      <ScrollView
        ref={focus.scrollRef}
        contentContainerStyle={[styles.body, { paddingBottom: insets.bottom + space[7] }]}
        showsVerticalScrollIndicator={false}
      >
        <FocusAnchor focus={focus} />
        <React.Suspense fallback={null}>
          <RosterAnswersProbe eventId={eventId} onAnswers={setRosterAnswers} />
          <GuestFormRequestRow eventId={eventId} eventTitle={eventTitle} />
        </React.Suspense>
        <View style={styles.checkinFilters} accessible accessibilityLabel="Check-in filters">
          {([
            ["all", "All"],
            ["not_checked_in", "Not checked in"],
            ["checked_in", "Checked in"],
          ] as const).map(([value, label]) => (
            <Pressable
              key={value}
              accessibilityRole="tab"
              accessibilityState={{ selected: checkinFilter === value }}
              accessibilityLabel={`${label} guests`}
              onPress={() => setCheckinFilter(value)}
              style={[styles.checkinFilter, checkinFilter === value && styles.checkinFilterActive]}
              testID={`issue-1447-checkin-filter-${value}`}
            >
              <Text style={[
                styles.checkinFilterText,
                checkinFilter === value && styles.checkinFilterTextActive,
              ]}>{label}</Text>
            </Pressable>
          ))}
        </View>

        {/* Pending section */}
        {pending.length > 0 ? (
          <View style={styles.section}>
            <View style={styles.sectionHeaderRow}>
              <Text style={styles.sectionTitle}>Pending ({pending.length})</Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Approve all ${pending.length}`}
                onPress={handleBulkApprove}
                disabled={bulkApprove.isPending}
                style={styles.bulkBtn}
                testID="rsvp-bulk-approve"
              >
                <Text style={styles.bulkBtnText}>Approve all ({pending.length})</Text>
              </Pressable>
            </View>
            {pending.map((g) =>
              renderRow(
                g,
                <View style={styles.actionCol}>
                  <Button
                    label="Approve"
                    variant="primary"
                    size="sm"
                    onPress={() => handleApprove(g)}
                    accessibilityLabel={`Approve ${g.displayName}`}
                    testID={`rsvp-approve-${g.id}`}
                  />
                  <Button
                    label="Deny"
                    variant="ghost"
                    size="sm"
                    onPress={() => handleDeny(g)}
                    accessibilityLabel={`Deny ${g.displayName}`}
                    testID={`rsvp-deny-${g.id}`}
                  />
                </View>,
              ),
            )}
          </View>
        ) : null}

        {/* Going section */}
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Going ({going.length})</Text>
          {visibleGoing.length === 0 ? (
            <Text style={styles.emptySub}>
              {goingAll.length === 0 ? "No one's confirmed yet." : "No guests match this filter."}
            </Text>
          ) : (
            visibleGoing.map((g) =>
              renderRow(
                g,
                <CheckCountPill guest={g} />,
              ),
            )
          )}
        </View>

        {/* Maybe section (read-only) — ORCH-1150 R2 D-10 */}
        {maybe.length > 0 ? (
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>Maybe ({maybe.length})</Text>
            {maybe.map((g) =>
              renderRow(
                g,
                <View style={styles.statusIconWrap}>
                  <Icon name="users" size={18} color={color.text3} />
                </View>,
                `rsvp-maybe-${g.id}`,
              ),
            )}
          </View>
        ) : null}

        {/* Waitlist section (read-only) */}
        {waitlisted.length > 0 ? (
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>Waitlist ({waitlisted.length})</Text>
            {waitlisted.map((g) =>
              renderRow(
                g,
                <View style={styles.statusIconWrap}>
                  <Icon name="clock" size={18} color={color.text3} />
                </View>,
              ),
            )}
          </View>
        ) : null}

        {/* #4931: only on a listing known to let people straight in, and never while someone waits
            (a search that hides them does not count). */}
        {approvalMode === "auto" && going.length > 0 && !guests.some((g) => g.approvalStatus === "pending") ? (
          <Text style={styles.footerHint}>
            Everyone who taps Going is in automatically.
          </Text>
        ) : null}
      </ScrollView>

      <DoorLoyalty part="DoorLoyaltySlot"
        eventId={eventId}
        checkIn={loyaltyInSheet ? null : loyaltyFor}
        onClose={() => setLoyaltyFor(null)}
        bottomInset={insets.bottom}
      />

      <RsvpGuestDetailSheet
        visible={selectedGuest !== null}
        guest={sheetGuest}
        onClose={() => {
          setSelectedGuest(null);
          if (loyaltyInSheet) setLoyaltyFor(null);
        }}
        renderPlusLoyalty={(plusGuest, scroller) => (
          <>
            {plusGuest.checkedInAt !== null && loyaltyFor?.ref !== `guest:${plusGuest.id}` ? (
              <DoorLoyalty part="LoyaltyCardButton"
                eventId={eventId}
                guestName={plusGuest.name}
                isIn
                setWatch={setWatch}
                onPress={() => setLoyaltyFor({ ref: `guest:${plusGuest.id}`, opened: true })}
              />
            ) : null}
            <DoorLoyalty part="DoorLoyaltySlot"
              eventId={eventId}
              checkIn={loyaltyFor?.ref === `guest:${plusGuest.id}` ? loyaltyFor : null}
              onClose={() => setLoyaltyFor(null)}
              inSheet
              scroller={scroller}
            />
          </>
        )}
        onApprove={handleSheetApprove}
        onDeny={handleSheetDeny}
        onRemove={handleSheetRemove}
        isActionPending={setStatus.isPending}
        notice={sheetNotice}
        noticeKind={sheetNoticeKind}
        onCheckInGuest={handleCheckInGuest}
        checkingInGuestId={checkingInGuestId}
        onRemoveHeldGuest={handleRemoveHeldGuest}
        removingHeldGuestId={removeHeld.isPending ? removeHeld.variables.guestId : null}
        onNoticeDismiss={() => setSheetNotice(null)}
        contributionId={selectedGuest
          ? contributionByRsvp.get(selectedGuest.id)?.contributionId ?? null
          : null}
        refund={selectedGuest
          ? contributionByRsvp.get(selectedGuest.id)?.refund ?? null
          : null}
        onRefundContribution={handleRefundContribution}
        isRefundPending={refundPendingId !== null}
        answersPanel={sheetGuest === null ? null : (
          <React.Suspense fallback={null}>
            <GuestAnswersPanel eventId={eventId} rsvpId={sheetGuest.id} orderIds={[]} />
          </React.Suspense>
        )}
        renderPlusAnswers={(plusGuest) => (
          <React.Suspense fallback={null}>
            <GuestAnswersPanel
              eventId={eventId}
              rsvpId={null}
              rsvpGuestId={plusGuest.id}
              orderIds={[]}
            />
          </React.Suspense>
        )}
      />

      <ConfirmDialog
        visible={removeTarget !== null}
        onClose={() => setRemoveTarget(null)}
        onConfirm={handleConfirmRemove}
        title={removeTarget !== null ? `Remove ${removeTarget.displayName.trim().split(/\s+/)[0]}?` : "Remove guest?"}
        description="They lose their spot and get a message saying so. You can add them back later."
        confirmLabel="Remove"
        cancelLabel="Keep"
        confirmLoading={setStatus.isPending}
        confirmDisabled={setStatus.isPending}
        destructive
      />

      <View style={styles.toastWrap} pointerEvents="box-none">
        <Toast
          visible={toast.visible}
          kind="info"
          message={toast.message}
          onDismiss={() => setToast((p) => ({ ...p, visible: false }))}
        />
      </View>
    </View>
  );
};

/** The least room the avatar and the name keep on the actions' line; with less, the actions take the next line. */
const ROW_BODY_MIN = 148;
/** That room at larger text: the avatar side (72) plus enough for a long name's words, up to twice the text size. */
const rowBodyMin = (fontScale: number): number => {
  const scale = normalizeFontScale(fontScale);
  return scale <= 1 ? ROW_BODY_MIN : 72 + 100 * Math.min(scale, 2);
};

const styles = StyleSheet.create({
  host: { flex: 1 },
  chromeRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: space[4],
    paddingTop: space[2],
    gap: space[2],
  },
  chromeTitle: {
    flex: 1,
    fontSize: type.h1.fontSize,
    fontWeight: type.h1.fontWeight,
    color: color.text1,
  },
  searchRow: { flexDirection: "row", alignItems: "center", gap: space[2], paddingHorizontal: space[4], paddingBottom: space[1] },
  searchField: { flex: 1, minWidth: 0 },
  answerDot: { width: 8, height: 8, borderRadius: 4 },
  countPill: { minHeight: 24, minWidth: 40, paddingHorizontal: 10, borderRadius: 12, alignItems: "center", justifyContent: "center", backgroundColor: color.fill.status },
  countPillText: { fontSize: 13, fontWeight: "600", color: color.text2, fontVariant: ["tabular-nums"] },
  countPillTextDone: { color: color.successText },
  center: { flex: 1, alignItems: "center", justifyContent: "center", gap: space[4] },
  body: { paddingHorizontal: space[4], paddingTop: space[4], gap: space[6] },
  checkinFilters: { flexDirection: "row", flexWrap: "wrap", gap: space[1] },
  checkinFilter: {
    minHeight: 44, justifyContent: "center", paddingHorizontal: space[4],
    borderRadius: radiusTokens.full, borderWidth: 1, borderColor: color.line,
    backgroundColor: color.fill.inset,
  },
  checkinFilterActive: { borderColor: color.accent, backgroundColor: color.accentTint },
  checkinFilterText: { color: color.text2, fontSize: type.caption.fontSize, fontWeight: "700" },
  checkinFilterTextActive: { color: color.accent },
  section: { gap: space[2] },
  sectionHeaderRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: space[2],
    alignItems: "center",
    justifyContent: "space-between",
  },
  sectionTitle: {
    fontSize: type.row.fontSize,
    fontWeight: "700",
    color: color.text1,
  },
  bulkBtn: {
    paddingHorizontal: space[2],
    paddingVertical: 6,
    borderRadius: radiusTokens.md,
    backgroundColor: color.accentLine,
    borderWidth: 1,
    borderColor: color.accentLine,
  },
  bulkBtnText: { fontSize: type.small.fontSize, fontWeight: "700", color: color.accent },
  loyaltyOpen: { alignSelf: "flex-start", marginTop: space[2] },
  guestRow: {
    flexDirection: "row",
    // #4931: at large text the actions drop under the name instead of squeezing it to nothing.
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space[2],
    borderRadius: radiusTokens.md,
    overflow: "hidden",
    backgroundColor: ROW_BG,
    borderWidth: 1,
    borderColor: color.line,
  },
  // #4420 journey: the row's actions sat flush against the card's right edge
  // (the card clips with overflow hidden), so "Remove" read as cut off.
  refundTrailing: {
    alignItems: "flex-end",
    gap: space[1],
    marginLeft: "auto",
    maxWidth: "100%",
    paddingLeft: space[1],
    paddingRight: space[3],
    paddingVertical: space[2],
    flexShrink: 0,
  },
  // ORCH-1334 — the tappable body is its OWN press target (Constitution #1: the
  // trailing action cluster is a sibling, never swallowed by the body press).
  rowBody: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: ROW_BODY_MIN,
    flexDirection: "row",
    alignItems: "center",
    // Not flexBasis alone: the native layout engine reads the basis of a row's only flexible
    // child as 0, so nothing ever dropped to the next line. It does honour minWidth.
    minWidth: ROW_BODY_MIN,
    gap: space[2],
    paddingVertical: 10,
    paddingLeft: space[3],
    paddingRight: space[1],
    minHeight: 64,
  },
  avatarBase: {
    marginRight: space[2],
    backgroundColor: color.fill.inset,
  },
  // #4420 — one neutral avatar fill (as the event guest list), not a hue per guest.
  avatarInitials: { alignItems: "center", justifyContent: "center", backgroundColor: color.card3 },
  avatarInitialsText: { color: color.text1, fontWeight: "700" },
  guestInfo: { flex: 1, minWidth: 0 },
  guestName: { fontSize: type.small.fontSize, fontWeight: "600", color: color.text1 },
  plusChip: { fontSize: type.caption.fontSize, fontWeight: "700", color: color.accent },
  metaRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[1],
    marginTop: 2,
  },
  guestContact: {
    flexShrink: 1,
    minWidth: 0,
    fontSize: type.caption.fontSize,
    color: color.text3,
  },
  checkinTruth: {
    marginTop: 3,
    fontSize: type.label.fontSize,
    lineHeight: type.label.lineHeight,
    color: color.success,
    fontWeight: "600",
  },
  badge: {
    paddingHorizontal: space[1] + 2,
    paddingVertical: 2,
    borderRadius: radiusTokens.sm,
    borderWidth: 1,
  },
  badgeText: {
    fontSize: type.label.fontSize,
    lineHeight: type.label.lineHeight,
    fontWeight: "600",
    letterSpacing: type.label.letterSpacing,
  },
  actionCol: { flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", alignItems: "center", gap: space[1], flexShrink: 0, maxWidth: "100%" },
  statusIconWrap: { paddingRight: space[4], paddingLeft: space[1] },
  smallBtn: {
    paddingHorizontal: space[2],
    paddingVertical: 8,
    borderRadius: radiusTokens.md,
    alignItems: "center",
    justifyContent: "center",
    minHeight: 44,
  },
  approveBtn: { backgroundColor: color.accent },
  approveBtnText: { fontSize: type.caption.fontSize, fontWeight: "700", color: color.text1 },
  ghostBtn: { backgroundColor: color.fill.inset, borderWidth: 1, borderColor: color.line },
  ghostBtnText: { fontSize: type.caption.fontSize, fontWeight: "600", color: color.text2 },
  removeBtn: { backgroundColor: color.fill.inset, borderWidth: 1, borderColor: color.danger },
  removeBtnText: { fontSize: type.caption.fontSize, fontWeight: "600", color: color.danger },
  emptyTitle: { fontSize: type.row.fontSize, fontWeight: "600", color: color.text1 },
  emptySub: { fontSize: type.small.fontSize, color: color.text3 },
  footerHint: {
    fontSize: type.caption.fontSize,
    color: color.text3,
    textAlign: "center",
    marginTop: space[2],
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

export default RsvpGuestConsole;
