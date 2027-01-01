/**
 * ORCH-1334 — RsvpGuestDetailSheet.
 *
 * Progressive-disclosure detail for a single RSVP guest, opened by tapping a
 * console row. Renders identity (avatar, real name, @username, source badge),
 * where-from (source + RSVP time), status/approval, plus-ones, and a contact
 * block (email always + phone when present for app members; typed contact for
 * web guests) — plus state-gated host actions that mirror the row actions
 * (Pending → Approve/Deny; Going → Remove; Maybe/Waitlist → none).
 *
 * Built on the shared `Sheet` primitive (spring open damping 22 / stiffness 200,
 * 240ms timing close, reduced-motion fallback — inherited, not reinvented). iOS
 * gets the translucent glass panel; Android/web get the opaque fallback the Sheet
 * already provides. Contact rows that are absent are OMITTED entirely — never a
 * fabricated "N/A" (Constitution #9).
 *
 * See SPEC_ORCH-1334 §4E (designer contract).
 */

import React, { useRef } from "react";
import { Image, ScrollView, StyleSheet, Text, View } from "react-native";

import {
  radius as radiusTokens,
  color,
  space,
  type,
} from "../../constants/designSystem";
import { Button } from "../ui/Button";
import { Sheet } from "../ui/Sheet";
// #1376 [rsvp-console-modal-fix] Bug 2 — the sheet's approve/deny error feedback
// Toast is rendered INSIDE this Sheet (nested <Toast> below), never forwarded to
// the console-root sibling Toast (which iOS New-Arch drops as a second modal on
// the screen-root VC while the sheet modal is up). Mirrors #1356 CoverPickerSheet.
import { Toast } from "../ui/Toast";
import {
  canCheckInByHand,
  claimStatusLabel,
  invitedByLine,
  manualCheckInLabel,
  hostPlusGuestLabel,
  PLUS_GUEST_ALREADY_LISTED,
  plusGuestCheckedInLine,
  type RsvpPlusGuest,
} from "../../utils/rsvpGuestDisplay";
import type {
  RsvpApprovalValue,
  RsvpGuest,
  RsvpSourceValue,
  RsvpStatusValue,
} from "../../services/rsvpApprovals";
import type { SourceRefundSummary } from "../../types/venueReservation";
import { SourceRefundStatusChip } from "../refunds/SourceRefundStatusChip";
import { AvatarLetters } from "../ui/AvatarLetters";

// ORCH-1334 — avatar helpers copied inline (byte-for-byte from
// app/event/[id]/guests/index.tsx:88-101 per SPEC §4E-10; NOT refactored into a
// shared util this ORCH — kept local to avoid a console↔sheet circular import).
const getInitials = (name: string): string => {
  const parts = name.trim().split(/\s+/).filter((p) => p.length > 0);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
};

// AA-safe LIGHTENED badge-text tokens (see RsvpGuestConsole for the full contrast
// rationale). "On Mingla" uses #ffa94d, NOT the brand color.accent #eb7825 which
// misses AA 4.5:1 on the composited color.accentLine fill (3.94:1 iOS / 3.38:1 Android);
// #ffa94d measures 6.00:1 iOS / 5.15:1 Android. The web badge uses #7ab0ff since
// the token #3b82f6 misses AA on the info-tint fill.
const APP_BADGE_TEXT = color.accentText;
const WEB_BADGE_TEXT = color.infoText;
const WEB_BADGE_BORDER = color.infoTint;

const STATUS_LABEL: Record<RsvpStatusValue, string> = {
  going: "Going",
  not_going: "Not going",
  waitlisted: "Waitlisted",
  maybe: "Maybe",
};

const APPROVAL_LABEL: Record<RsvpApprovalValue, string> = {
  pending: "Pending approval",
  approved: "Approved",
  denied: "Denied",
};

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** "RSVP'd 2 days ago · Jul 8, 3:14 PM" — relative + absolute, dependency-free. */
const formatRsvpTime = (iso: string): string => {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const delta = Date.now() - t;
  let relative: string;
  if (delta < MINUTE) relative = "just now";
  else if (delta < HOUR) relative = `${Math.floor(delta / MINUTE)}m ago`;
  else if (delta < DAY) relative = `${Math.floor(delta / HOUR)}h ago`;
  else {
    const d = Math.floor(delta / DAY);
    relative = d === 1 ? "1 day ago" : `${d} days ago`;
  }
  const absolute = new Date(t).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
  return `RSVP'd ${relative} · ${absolute}`;
};

const AvatarLarge: React.FC<{ guest: RsvpGuest }> = ({ guest }) => {
  const [imgFailed, setImgFailed] = React.useState<boolean>(false);
  const showImage =
    guest.source === "app" &&
    typeof guest.avatarUrl === "string" &&
    guest.avatarUrl.length > 0 &&
    !imgFailed;

  if (showImage) {
    return (
      <Image
        source={{ uri: guest.avatarUrl as string }}
        style={styles.avatar}
        onError={() => setImgFailed(true)}
        accessibilityLabel={`${guest.displayName} avatar`}
      />
    );
  }
  return (
    <View
      style={[
        styles.avatar,
        styles.avatarInitials,
      ]}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <AvatarLetters style={styles.avatarInitialsText}>{getInitials(guest.displayName)}</AvatarLetters>
    </View>
  );
};

const SourceBadge: React.FC<{ source: RsvpSourceValue }> = ({ source }) => {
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
      <Text style={[styles.badgeText, { color: isApp ? APP_BADGE_TEXT : WEB_BADGE_TEXT }]}>
        {isApp ? "On Mingla" : "RSVP'd on web"}
      </Text>
    </View>
  );
};

const SectionLabel: React.FC<{ children: string }> = ({ children }) => (
  <Text style={styles.sectionLabel}>{children}</Text>
);

export interface RsvpGuestDetailSheetProps {
  visible: boolean;
  guest: RsvpGuest | null;
  onClose: () => void;
  onApprove: (g: RsvpGuest) => void;
  onDeny: (g: RsvpGuest) => void;
  onRemove: (g: RsvpGuest) => void;
  isActionPending: boolean;
  // #1376 Bug 2 — in-sheet error notice. null = hidden. The parent routes
  // approve/deny failures here so the error renders from the nested <Toast>
  // below (this Sheet's own modal VC), which iOS stacks, instead of the
  // console-root sibling Toast, which iOS drops while the sheet modal is up.
  notice: string | null;
  /** #4508 - "error" (default) or "success" for the in-sheet notice. */
  noticeKind?: "error" | "success";
  onNoticeDismiss: () => void;
  /** #4508 - admit an unclaimed plus-one by hand. */
  onCheckInGuest?: (guest: RsvpPlusGuest) => void;
  /** #4508 - the plus-one whose check-in call is in flight, if any. */
  checkingInGuestId?: string | null;
  /** #4508 - free the extra seat of a plus-one already on the list. */
  onRemoveHeldGuest?: (guest: RsvpPlusGuest) => void;
  removingHeldGuestId?: string | null;
  contributionId?: string | null;
  refund?: SourceRefundSummary | null;
  onRefundContribution?: (contributionId: string) => void;
  isRefundPending?: boolean;
  /** #4541 — lazy form answer panels owned by the console/forms chunk. */
  answersPanel?: React.ReactNode;
  renderPlusAnswers?: (guest: RsvpPlusGuest) => React.ReactNode;
  /** #5022 — the loyalty card of someone this guest brought, once they're in. */
  renderPlusLoyalty?: (guest: RsvpPlusGuest, scroller: React.RefObject<ScrollView | null>) => React.ReactNode;
}

export const RsvpGuestDetailSheet: React.FC<RsvpGuestDetailSheetProps> = ({
  visible,
  guest,
  onClose,
  onApprove,
  onDeny,
  onRemove,
  isActionPending,
  notice,
  noticeKind = "error",
  onNoticeDismiss,
  onCheckInGuest,
  checkingInGuestId = null,
  onRemoveHeldGuest,
  removingHeldGuestId = null,
  contributionId = null,
  refund = null,
  onRefundContribution,
  isRefundPending = false,
  answersPanel = null,
  renderPlusAnswers,
  renderPlusLoyalty,
}) => {
  const scroller = useRef<ScrollView>(null);
  // The Sheet stays mounted through its close animation, during which `guest`
  // may already be null — render an empty body then (the Sheet animates out).
  const hasContact = guest !== null && (guest.email !== null || guest.phone !== null);

  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      snapPoint={0.62}
      testID="rsvp-guest-detail-sheet"
    >
      {guest === null ? (
        <View />
      ) : (
        <ScrollView
          ref={scroller}
          style={styles.scroll}
          contentContainerStyle={styles.content}
          showsVerticalScrollIndicator={false}
          accessibilityViewIsModal
        >
          {/* WHO — identity */}
          <View style={styles.identityBlock}>
            <AvatarLarge guest={guest} />
            <Text style={styles.name}>
              {guest.displayName}
            </Text>
            {guest.username !== null && guest.username.length > 0 ? (
              <Text style={styles.username} numberOfLines={1}>
                @{guest.username}
              </Text>
            ) : null}
            <View style={styles.identityBadge}>
              <SourceBadge source={guest.source} />
            </View>
          </View>

          {/* WHERE FROM */}
          <View style={styles.block}>
            <SectionLabel>WHERE FROM</SectionLabel>
            <Text style={styles.value}>
              {guest.source === "app" ? "RSVP'd inside the Mingla app" : "RSVP'd from the public web link"}
            </Text>
            <Text style={styles.meta}>{formatRsvpTime(guest.createdAt)}</Text>
          </View>

          {answersPanel}

          {/* STATUS */}
          <View style={styles.block}>
            <SectionLabel>STATUS</SectionLabel>
            <Text style={styles.value}>
              {STATUS_LABEL[guest.rsvpStatus]} · {APPROVAL_LABEL[guest.approvalStatus]}
            </Text>
          </View>

          {/* PLUS-ONES — only when the guest is bringing extras */}
          {guest.plusCount > 0 ? (
            <View style={styles.block}>
              <SectionLabel>PLUS-ONES</SectionLabel>
              <Text style={styles.value}>
                Bringing {guest.plusCount} {guest.plusCount === 1 ? "guest" : "guests"}
              </Text>
            </View>
          ) : null}

          {/* #4508 1.25 — the people this guest brought: display name, who
              invited them, and whether they claimed their pass. */}
          {guest.plusCheckins.length > 0 ? (
            <View style={styles.block}>
              <SectionLabel>GUESTS</SectionLabel>
              {guest.plusCheckins.map((pg) => {
                const invited = pg.alreadyListed
                  ? PLUS_GUEST_ALREADY_LISTED
                  : invitedByLine(pg.invitedByName);
                // #4508 - only an unclaimed plus-one who is not in yet can be
                // admitted by hand; a claimed guest scans their own pass.
                const byHand =
                  onCheckInGuest !== undefined && canCheckInByHand(pg);
                // #4508 N-5: "Ada's guest · 0199" until the guest claims.
                const label = hostPlusGuestLabel(pg, pg.invitedByName);
                const checkingIn = checkingInGuestId === pg.id;
                // #4508 T4: the row itself says so once the guest is in.
                const checkedInLine = plusGuestCheckedInLine(pg);
                return (
                  <View key={pg.id} style={styles.plusGroup}>
                  <View
                    style={styles.plusRow}
                    // The row reads as one line, except when it holds a button.
                    accessible={!pg.alreadyListed}
                    accessibilityLabel={`${label}, ${claimStatusLabel(pg.claimed).toLowerCase()}${
                      invited !== null ? `. ${invited}` : ""
                    }${checkedInLine !== null ? `. ${checkedInLine}` : ""}`}
                    testID={`rsvp-plus-guest-${pg.id}`}
                  >
                    <View style={styles.plusRowText}>
                      <Text style={styles.value} numberOfLines={1}>
                        {label}
                      </Text>
                      {invited !== null ? (
                        <Text style={styles.meta} numberOfLines={1}>
                          {invited}
                        </Text>
                      ) : null}
                      {checkedInLine !== null ? (
                        <Text
                          style={[styles.meta, { color: color.success }]}
                          numberOfLines={1}
                          testID={`rsvp-plus-checked-in-${pg.id}`}
                        >
                          {checkedInLine}
                        </Text>
                      ) : null}
                    </View>
                    {pg.alreadyListed ? (
                      onRemoveHeldGuest !== undefined ? (
                        <Button
                          label="Remove"
                          variant="secondary"
                          size="md"
                          loading={removingHeldGuestId === pg.id}
                          disabled={removingHeldGuestId !== null}
                          onPress={() => onRemoveHeldGuest(pg)}
                          accessibilityLabel={`Remove the extra spot for ${label}`}
                          testID={`rsvp-plus-remove-held-${pg.id}`}
                        />
                      ) : null
                    ) : (
                    <View
                      style={[
                        styles.badge,
                        pg.claimed
                          ? { backgroundColor: color.accentTint, borderColor: color.accentLine }
                          : { backgroundColor: color.infoTint, borderColor: WEB_BADGE_BORDER },
                      ]}
                    >
                      <Text
                        style={[
                          styles.badgeText,
                          { color: pg.claimed ? APP_BADGE_TEXT : WEB_BADGE_TEXT },
                        ]}
                      >
                        {claimStatusLabel(pg.claimed)}
                      </Text>
                    </View>
                    )}
                  </View>
                  {pg.claimed ? renderPlusAnswers?.(pg) : null}
                  {byHand ? (
                    <Button
                      label={manualCheckInLabel(pg.invitedByName)}
                      variant="secondary"
                      size="md"
                      fullWidth
                      loading={checkingIn}
                      disabled={checkingInGuestId !== null}
                      onPress={() => onCheckInGuest?.(pg)}
                      accessibilityLabel={`${manualCheckInLabel(pg.invitedByName)} to check in ${label}`}
                      testID={`rsvp-plus-checkin-${pg.id}`}
                    />
                  ) : null}
                  {renderPlusLoyalty?.(pg, scroller)}
                  </View>
                );
              })}
            </View>
          ) : null}

          {/* CONTACT — email always for app; phone when present; omit missing rows */}
          <View style={styles.block}>
            <SectionLabel>CONTACT</SectionLabel>
            {hasContact ? (
              <>
                {guest.email !== null ? (
                  <View style={styles.contactRow}>
                    <Text style={styles.contactLabel}>Email</Text>
                    <Text style={styles.contactValue} selectable>
                      {guest.email}
                    </Text>
                  </View>
                ) : null}
                {guest.phone !== null ? (
                  <View style={styles.contactRow}>
                    <Text style={styles.contactLabel}>Phone</Text>
                    <Text style={styles.contactValue} selectable>
                      {guest.phone}
                    </Text>
                  </View>
                ) : null}
              </>
            ) : (
              <Text style={styles.meta}>No contact on file.</Text>
            )}
          </View>

          {refund ? (
            <View style={styles.block}>
              <SectionLabel>CONTRIBUTION REFUND</SectionLabel>
              <SourceRefundStatusChip refund={refund} />
              <Text style={styles.meta}>
                Provider acceptance and Mingla&apos;s fee reversal are tracked
                separately until both are reconciled.
              </Text>
            </View>
          ) : contributionId && onRefundContribution ? (
            <View style={styles.block}>
              <SectionLabel>CONTRIBUTION</SectionLabel>
              <Button
                label="Refund contribution"
                variant="secondary"
                size="md"
                loading={isRefundPending}
                disabled={isRefundPending}
                onPress={() => onRefundContribution(contributionId)}
                accessibilityLabel={`Refund ${guest.displayName}'s contribution`}
                testID="rsvp-sheet-refund-contribution"
              />
            </View>
          ) : null}

          {/* Host actions — state-gated (mirror the row actions) */}
          {guest.approvalStatus === "pending" ? (
            <View style={styles.actionBar}>
              <Button
                label="Approve"
                variant="primary"
                size="md"
                fullWidth
                loading={isActionPending}
                disabled={isActionPending}
                onPress={() => onApprove(guest)}
                accessibilityLabel={`Approve ${guest.displayName}`}
                testID="rsvp-sheet-approve"
              />
              <Button
                label="Deny"
                variant="ghost"
                size="md"
                fullWidth
                disabled={isActionPending}
                onPress={() => onDeny(guest)}
                accessibilityLabel={`Deny ${guest.displayName}`}
                testID="rsvp-sheet-deny"
              />
            </View>
          ) : guest.rsvpStatus === "going" && guest.approvalStatus === "approved" ? (
            <View style={styles.actionBar}>
              <Button
                label="Remove"
                variant="destructive"
                size="md"
                fullWidth
                disabled={isActionPending}
                onPress={() => onRemove(guest)}
                accessibilityLabel={`Remove ${guest.displayName}`}
                testID="rsvp-sheet-remove"
              />
            </View>
          ) : null}
        </ScrollView>
      )}

      {/* #1376 [rsvp-console-modal-fix] Bug 2 — approve/deny error feedback
          renders from THIS Toast, a JSX descendant of the <Sheet>, so it
          presents from the sheet's own modal VC (which iOS New-Arch stacks)
          rather than the screen-root VC the sheet already holds. The old wiring
          routed the error to the console-root sibling <Toast> — a SECOND modal
          on the same VC — so iOS refused it ("already presenting …") and the
          error was silently dropped while the sheet stayed open. The sheet stays
          open on error by design (retry in-context), so this is nested, NOT
          deferred. I-SUB-SHEET-INSIDE-PARENT. */}
      <Toast
        visible={notice !== null}
        kind={noticeKind}
        message={notice ?? ""}
        onDismiss={onNoticeDismiss}
        testID="rsvp-guest-detail-notice"
      />
    </Sheet>
  );
};

const styles = StyleSheet.create({
  scroll: { flex: 1 },
  // The Sheet body already pads space[4] horizontal; add space[2] to reach
  // the §4E-2 space[6] (24) inner padding. Vertical block gaps = space[6].
  content: {
    paddingHorizontal: space[2],
    paddingTop: space[2],
    gap: space[6],
  },
  identityBlock: { alignItems: "center", gap: space[2] },
  avatar: {
    width: 64,
    height: 64,
    borderRadius: radiusTokens.full,
    backgroundColor: color.fill.inset,
  },
  // #4420 — one neutral avatar fill (as the event guest list), not a hue per guest.
  avatarInitials: { alignItems: "center", justifyContent: "center", backgroundColor: color.card3 },
  avatarInitialsText: { color: color.text1, fontWeight: "700", fontSize: 24 },
  name: {
    fontSize: type.h1.fontSize,
    lineHeight: type.h1.lineHeight,
    fontWeight: "600",
    color: color.text1,
    textAlign: "center",
  },
  username: {
    fontSize: type.small.fontSize,
    color: color.text2,
  },
  identityBadge: { marginTop: 2 },
  block: { gap: space[2] },
  sectionLabel: {
    fontSize: type.label.fontSize,
    lineHeight: type.label.lineHeight,
    fontWeight: "600",
    letterSpacing: type.label.letterSpacing,
    color: color.text3,
  },
  value: {
    fontSize: type.body.fontSize,
    lineHeight: type.body.lineHeight,
    color: color.text1,
  },
  meta: {
    fontSize: type.small.fontSize,
    lineHeight: type.small.lineHeight,
    color: color.text2,
  },
  plusGroup: { gap: space[2] },
  plusRow: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space[2],
  },
  plusRowText: { flex: 1, gap: 2 },
  contactRow: {
    minHeight: 44,
    justifyContent: "center",
    gap: 2,
  },
  contactLabel: {
    fontSize: type.label.fontSize,
    letterSpacing: type.label.letterSpacing,
    fontWeight: "600",
    color: color.text3,
  },
  contactValue: {
    fontSize: type.body.fontSize,
    lineHeight: type.body.lineHeight,
    color: color.text1,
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
  actionBar: {
    gap: space[2],
    marginTop: space[2],
  },
});

export default RsvpGuestDetailSheet;
