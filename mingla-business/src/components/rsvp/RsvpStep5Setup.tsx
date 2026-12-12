/**
 * ORCH-1150 — RSVP-setup step (replaces the Tickets step for RSVP events).
 *
 * Full host control (SPEC §4.4): capacity cap, plus-ones, waitlist, approval
 * mode, guest-list privacy, going-count visibility, and the "who can find this"
 * section (visibility pills + the discovery toggle, co-located — SPEC §4.3).
 *
 * NO ticket tiers, NO price, NO Stripe (RSVP is moneyless — Constitution #10).
 * validateRsvpStep(4) returns [] — no required fields; the only cross-field
 * rules (waitlist-needs-capacity, plus-max≥1) are UI-enforced via disabled
 * states, not a publish blocker.
 *
 * Android glass: cards/rows use the opaque fallback (ANDROID_GLASS_USES_OPAQUE_FALLBACK).
 */

import React, { useCallback } from "react";
import {
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";

import {
  radius as radiusTokens,
  color,
  space,
  type,
  materials,
} from "../../constants/designSystem";
import type { DraftEventVisibility } from "../../store/draftEventStore";
import { type StepBodyProps } from "../event/types";
import { Icon } from "../ui/Icon";
import { NumberStepper } from "../ui/NumberStepper";
import { ExtraGuestsField } from "../ui/ExtraGuestsField";
import { HIDE_REMAINING_LOCKED_SUB } from "../../constants/guestListPrivacy";
import { TurnoutForecastCard } from "../intel/TurnoutForecastCard";
import { useTurnoutFocusTarget } from "../intel/useTurnoutFocusTarget";
// #3372 — the chip-in money prefix reads "₦", not "NGN" (#3341 rule).
import { withCurrencyGlyph } from "@mingla/offering-rendering/currencyGlyph";
import { PayoutCountryInlinePrompt } from "../brand/PayoutCountryInlinePrompt";

import { isFeatureEnabled } from "../../config/featureFlags";

// issue #3281 S3 — the Add-ons card loads only when EXPO_PUBLIC_FF_EXTRAS_ENABLED
// is on, so flag-off editors and the Host web boot carry none of it.
const LazyAddOnsEntry = React.lazy(() => import("../addOns/AddOnsEntry"));

/** A server-backed draft id is a UUID; a local draft id is `d_…`. */
const SERVER_EVENT_ID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const GuestQuestionsRow = React.lazy(() =>
  import("../forms/formsOwner").then((module) => ({
    default: module.GuestQuestionsRow,
  })),
);

const ROW_BG = Platform.select({
  ios: color.fill.inset,
  android: materials.control.solidFill,
  default: color.fill.inset,
});

/**
 * The guest limit a host starts from when they switch "Limit the guest list"
 * on. It used to be 1, which turned the stepper into a tap-79-times chore for
 * an 80-person party. 50 is a typical small-event size and one edit away from
 * most real numbers; the count is typeable, so it is only a starting point.
 */
export const RSVP_DEFAULT_GUEST_LIMIT = 50;

/**
 * Upper bounds for the typed counts. They are not product policy — the columns
 * are Postgres integers with no cap — only a guard against a fat-fingered
 * "99999999999" failing the integer cast at publish. Both are far past any
 * real RSVP.
 */
export const RSVP_GUEST_LIMIT_MAX = 100_000;
export const RSVP_PLUS_ONES_MAX = 99;

const VISIBILITY_OPTIONS: readonly {
  id: DraftEventVisibility;
  label: string;
}[] = [
  { id: "public", label: "Public" },
  { id: "unlisted", label: "Unlisted" },
  { id: "private", label: "Private" },
];

interface ToggleRowProps {
  label: string;
  sub: string;
  on: boolean;
  onToggle: () => void;
  disabled?: boolean;
  testID?: string;
}

const ToggleRow: React.FC<ToggleRowProps> = ({
  label,
  sub,
  on,
  onToggle,
  disabled = false,
  testID,
}) => (
  <Pressable
    onPress={disabled ? undefined : onToggle}
    accessibilityRole="switch"
    accessibilityState={{ checked: on, disabled }}
    accessibilityLabel={label}
    disabled={disabled}
    style={[styles.toggleRow, disabled && styles.rowDisabled]}
    testID={testID}
  >
    <View style={styles.toggleLabelCol}>
      <Text style={styles.toggleLabel}>{label}</Text>
      <Text style={styles.toggleSub}>{sub}</Text>
    </View>
    <View style={[styles.toggleTrack, on && styles.toggleTrackOn]}>
      <View
        style={[
          styles.toggleThumb,
          on ? styles.toggleThumbOn : styles.toggleThumbOff,
        ]}
      />
    </View>
  </Pressable>
);

// ORCH-1291 [rsvp-chip-in] — currency symbol for the money-field prefix.
const currencySymbol = (currency: string): string => {
  try {
    return (
      withCurrencyGlyph(
        new Intl.NumberFormat(undefined, {
          style: "currency",
          currency: currency || "USD",
        }).format(0),
        currency,
      ).replace(/[\d.,\s]/g, "") || "$"
    );
  } catch {
    return "$";
  }
};

interface MoneyFieldProps {
  label: string;
  helper?: string;
  currency: string;
  cents: number | null;
  onChange: (cents: number | null) => void;
  testID?: string;
}

// ORCH-1291 — currency-prefixed money field (major units in, cents out).
const MoneyField: React.FC<MoneyFieldProps> = ({
  label,
  helper,
  currency,
  cents,
  onChange,
  testID,
}) => (
  <View style={styles.field}>
    <Text style={styles.fieldLabel}>{label}</Text>
    <View style={styles.moneyRow}>
      <Text style={styles.moneyPrefix}>{currencySymbol(currency)}</Text>
      <TextInput
        value={
          cents !== null && cents > 0 ? String(Math.round(cents / 100)) : ""
        }
        onChangeText={(raw) => {
          const digits = raw.replace(/[^\d]/g, "");
          onChange(digits.length > 0 ? parseInt(digits, 10) * 100 : null);
        }}
        keyboardType={Platform.OS === "ios" ? "decimal-pad" : "numeric"}
        placeholder="0"
        placeholderTextColor={color.text3}
        accessibilityLabel={label}
        style={styles.moneyInput}
        testID={testID}
      />
    </View>
    {helper !== undefined ? <Text style={styles.helper}>{helper}</Text> : null}
  </View>
);

// "Who can find this" — what each choice does on the server, so each pairing
// has exactly one meaning on screen:
//   Public   → listed on the brand page (business_public_events_view admits only
//              visibility='public') and open to anyone with the link. The feed
//              switch adds the Explorer discovery feed on top
//              (pg_discover_business_events needs visibility='public' AND
//              rsvp_discoverable). Public + feed OFF is NOT Unlisted: it is
//              still on the brand page.
//   Unlisted → stored 'hidden': link only. Never on the brand page or the feed,
//              whatever rsvp_discoverable says.
//   Private  → never on the brand page or the feed; the publish RPC also forces
//              rsvp_discoverable off.
// The feed switch therefore only means something under Public, so it is shown
// only there, and picking Unlisted or Private saves it OFF.
export const rsvpDiscoverySub = (discoverable: boolean): string =>
  discoverable
    ? "On: people nearby can also find it in the Mingla app and RSVP."
    : "Off: people find it on your brand page or with your link.";

export const RSVP_DISCOVERY_UNAVAILABLE: Readonly<
  Record<Exclude<DraftEventVisibility, "public">, string>
> = {
  unlisted:
    "Unlisted RSVPs are link-only, so they stay off your brand page and Mingla's discovery feed.",
  private:
    "Private RSVPs stay off your brand page and Mingla's discovery feed.",
};

/** #4764 C3 — `[TRANSITIONAL] Seth approves the words`. */
export const RSVP_PRIVATE_INVITE_HELPER = "Only guests you invite can open it.";

// The spots-left sub-copy must not promise "guests see who's going" when the
// host has made the guest list private.
// (#4764 C3: RSVP_PRIVATE_INVITE_HELPER above equals privateEventAccessService's
// RSVP_PRIVATE_HELPER; kept local so this on-demand chunk shares no module.)
export const rsvpHideCountSub = (privateGuestList: boolean): string =>
  privateGuestList
    ? "Guests won't see how many spots remain."
    : "Guests see who's going — not how many spots remain.";

/** #4508 - copy for the "plus-ones can add their own guests" switch. */
export const RSVP_GUESTS_CAN_BRING_LABEL = "Guests can bring guests";
export const RSVP_GUESTS_CAN_BRING_SUB =
  "Let a plus-one add their own guests once they claim their pass.";

/** #3645 — locked body for the draft wizard's chip-in bank callout. */
export const RSVP_CHIP_IN_DRAFT_CALLOUT_BODY =
  "Your draft saves either way. Connect now, or choose when you publish.";

export const RsvpStep5Setup: React.FC<StepBodyProps> = ({
  draft,
  updateDraft,
  brandDefaultCurrency,
  chipInPayoutReady,
  payoutCountryBrand,
  onConnectChipInBank,
  coverMediaEventId,
}) => {
  const intelCapacityHighlight = useTurnoutFocusTarget("capacity");
  const capacityOn = draft.rsvpCapacity !== null;
  const chipCurrency = brandDefaultCurrency ?? draft.currency ?? "USD";
  const contributionOn = draft.rsvpContributionEnabled;
  // Q1 (#3827) — the spots-left switch is locked on while the list is private.
  // An older private event saved before this rule keeps an unlocked switch
  // showing its real state; turning it on then locks it.
  const hideRemainingLocked = draft.privateGuestList && draft.hideRemainingCount;
  const minGtSuggested =
    draft.rsvpContributionMinCents !== null &&
    draft.rsvpContributionSuggestedCents !== null &&
    draft.rsvpContributionMinCents > draft.rsvpContributionSuggestedCents;

  // ORCH-1355 C-2 — ONE combined patch. Turning capacity OFF also clears the
  // waitlist (no "full" → no waitlist) in the SAME write. A prior two-write
  // version dropped the second field from the autosave payload via the wizard's
  // stale closure (see RsvpCreatorWizard handleUpdate). One patch per user
  // action — see I-PROPOSED-1355-TOGGLE-SINGLE-PATCH.
  const toggleCapacity = useCallback(() => {
    updateDraft(
      capacityOn
        ? { rsvpCapacity: null, rsvpWaitlistEnabled: false }
        : { rsvpCapacity: RSVP_DEFAULT_GUEST_LIMIT },
    );
  }, [capacityOn, updateDraft]);

  const togglePlusOnes = useCallback(() => {
    const next = !draft.rsvpAllowPlusOnes;
    // #4508 - "guests can bring guests" only means something while extras are
    // allowed, so switching extras off clears it in the SAME patch.
    updateDraft({
      rsvpAllowPlusOnes: next,
      rsvpPlusOnesMax: next ? Math.max(draft.rsvpPlusOnesMax, 1) : 0,
      ...(next ? {} : { rsvpGuestsCanBring: false }),
    });
  }, [draft.rsvpAllowPlusOnes, draft.rsvpPlusOnesMax, updateDraft]);

  const selectApprovalMode = useCallback(
    (mode: "auto" | "manual") => updateDraft({ rsvpApprovalMode: mode }),
    [updateDraft],
  );

  return (
    <View
      style={
        intelCapacityHighlight
          ? {
              borderColor: color.accent,
              borderWidth: 2,
              borderRadius: radiusTokens.md,
              padding: space[1],
            }
          : undefined
      }
    >
      {/* #4541 — the draft RSVP owns the same attachment row as published RSVP
          edit. The attachment RPC saves independently from the draft graph. */}
      {SERVER_EVENT_ID_RE.test(draft.id) ? (
        <React.Suspense fallback={null}>
          <GuestQuestionsRow
            eventId={draft.id}
            brandId={draft.brandId}
            kind="rsvp"
            testID="rsvp-guest-questions-row"
          />
        </React.Suspense>
      ) : (
        <Text
          style={{ ...type.body, color: color.text2, marginBottom: space[3] }}
          testID="rsvp-guest-questions-unsaved"
        >
          Save your RSVP page to add guest questions.
        </Text>
      )}

      {/* 1. Capacity */}
      <ToggleRow
        label="Limit the guest list"
        sub={
          capacityOn
            ? "Set a maximum number of guests."
            : "No limit — anyone with the link can RSVP."
        }
        on={capacityOn}
        onToggle={toggleCapacity}
        testID="rsvp-capacity-toggle"
      />
      {capacityOn ? (
        <NumberStepper
          label="Max guests"
          value={draft.rsvpCapacity ?? RSVP_DEFAULT_GUEST_LIMIT}
          min={1}
          max={RSVP_GUEST_LIMIT_MAX}
          onChange={(n) => updateDraft({ rsvpCapacity: Math.max(1, n) })}
          testID="rsvp-capacity"
        />
      ) : null}

      {/* 2. Plus-ones */}
      <ToggleRow
        label="Allow guests to bring extras"
        sub="Each guest's extras count toward your limit."
        on={draft.rsvpAllowPlusOnes}
        onToggle={togglePlusOnes}
        testID="rsvp-plusones-toggle"
      />
      {draft.rsvpAllowPlusOnes ? (
        <NumberStepper
          label="Max extra guests per person"
          value={Math.max(draft.rsvpPlusOnesMax, 1)}
          min={1}
          max={RSVP_PLUS_ONES_MAX}
          onChange={(n) => updateDraft({ rsvpPlusOnesMax: Math.max(1, n) })}
          testID="rsvp-plusones-max"
        />
      ) : null}
      {draft.rsvpAllowPlusOnes ? (
        <ToggleRow
          label={RSVP_GUESTS_CAN_BRING_LABEL}
          sub={RSVP_GUESTS_CAN_BRING_SUB}
          on={draft.rsvpGuestsCanBring === true}
          onToggle={() =>
            updateDraft({ rsvpGuestsCanBring: draft.rsvpGuestsCanBring !== true })
          }
          testID="rsvp-guests-can-bring-toggle"
        />
      ) : null}

      {/* 3. Waitlist (disabled until capacity is on) */}
      <ToggleRow
        label="Start a waitlist when full"
        sub={
          !capacityOn
            ? "Add a guest limit first."
            : "When a spot opens, the next person on the waitlist is automatically moved in and notified."
        }
        on={draft.rsvpWaitlistEnabled}
        onToggle={() =>
          updateDraft({ rsvpWaitlistEnabled: !draft.rsvpWaitlistEnabled })
        }
        disabled={!capacityOn}
        testID="rsvp-waitlist-toggle"
      />

      {/* 4. Approvals */}
      <View style={styles.field}>
        <Text style={styles.fieldLabel}>Approvals</Text>
        <View style={styles.segmentWrap}>
          {(["auto", "manual"] as const).map((mode) => {
            const active = draft.rsvpApprovalMode === mode;
            return (
              <Pressable
                key={mode}
                onPress={() => selectApprovalMode(mode)}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                accessibilityLabel={
                  mode === "auto" ? "Auto-approve" : "Approve each RSVP"
                }
                style={[styles.segment, active && styles.segmentActive]}
                testID={`rsvp-approval-${mode}`}
              >
                <Text
                  style={[
                    styles.segmentLabel,
                    active && styles.segmentLabelActive,
                  ]}
                >
                  {mode === "auto" ? "Auto-approve" : "Approve each RSVP"}
                </Text>
              </Pressable>
            );
          })}
        </View>
        <Text style={styles.helper}>
          {draft.rsvpApprovalMode === "auto"
            ? "Guests are in the moment they tap Going."
            : "You approve each guest from your Guests list. They'll see “Awaiting host approval” until you do."}
        </Text>
      </View>

      {/* 4.5 ORCH-1291 [rsvp-chip-in] — Contributions (money settings cluster). */}
      <View style={styles.field}>
        <Text style={styles.fieldLabel}>Contributions</Text>
        <ToggleRow
          label="Let guests chip in"
          sub="Guests can add a voluntary gift after they RSVP. Their RSVP stays free."
          on={contributionOn}
          onToggle={() =>
            updateDraft({ rsvpContributionEnabled: !contributionOn })
          }
          testID="rsvp-contribution-toggle"
        />
        {contributionOn ? (
          <>
            <MoneyField
              label="Suggested amount (optional)"
              currency={chipCurrency}
              cents={draft.rsvpContributionSuggestedCents}
              onChange={(c) =>
                updateDraft({ rsvpContributionSuggestedCents: c })
              }
              testID="rsvp-contribution-suggested"
            />
            <MoneyField
              label="Minimum contribution (optional)"
              helper={
                minGtSuggested
                  ? "Minimum can't be more than the suggested amount."
                  : "Guests can't chip in less than this."
              }
              currency={chipCurrency}
              cents={draft.rsvpContributionMinCents}
              onChange={(c) => updateDraft({ rsvpContributionMinCents: c })}
              testID="rsvp-contribution-min"
            />
            {/* #3645 — chip-ins on a brand with no currency ask for the payout
                country here, in place. */}
            <PayoutCountryInlinePrompt
              brand={payoutCountryBrand}
              priced
              testID="rsvp-contribution-payout-country-prompt"
            />
            {/* ORCH-1335 / #3645 — callout mirrors charge readiness
                (`isChipInPayoutReady` → pg_brand_can_collect). READY copy must
                not claim payouts are active: money may still wait for a bank.
                The HARD publish gate remains pg_brand_can_collect. */}
            {chipInPayoutReady ? (
              /* READY — charge-ready confirmation (ORCH-1335 / #3645). */
              <View
                style={styles.readyCallout}
                testID="rsvp-contribution-ready-callout"
              >
                <View style={styles.readyHeadingRow}>
                  <Icon name="check" size={16} color={color.success} />
                  <Text style={styles.readyHeading}>Ready to collect</Text>
                </View>
                <Text style={styles.readySub}>
                  Guests can chip in the moment you publish — no extra setup needed.
                </Text>
              </View>
            ) : (
              /* NOT READY / UNKNOWN — today's neutral nudge, copy UNCHANGED. */
              <View
                style={styles.connectCallout}
                testID="rsvp-contribution-connect-callout"
              >
                <Text style={styles.connectHeading}>
                  Connect your bank to collect contributions
                </Text>
                {onConnectChipInBank !== undefined ? (
                  /* #3645 — draft wizard: the save is never refused, and the
                     host can connect now or decide at Publish. */
                  <>
                    <Text style={styles.connectSub}>
                      {RSVP_CHIP_IN_DRAFT_CALLOUT_BODY}
                    </Text>
                    <Pressable
                      onPress={onConnectChipInBank}
                      accessibilityRole="button"
                      accessibilityLabel="Connect bank"
                      style={styles.connectBankBtn}
                      testID="rsvp-contribution-connect-bank"
                    >
                      <Text style={styles.connectBankLabel}>Connect bank</Text>
                      <Icon name="chevR" size={14} color={color.accent} />
                    </Pressable>
                  </>
                ) : (
                  <Text style={styles.connectSub}>
                    Guests can chip in once your payouts are set up. If your bank
                    isn't connected yet, you'll be prompted to finish setup when
                    you publish.
                  </Text>
                )}
              </View>
            )}
          </>
        ) : null}
      </View>

      {/* 5. Guest-list privacy */}
      <ToggleRow
        label="Keep the guest list private"
        // issue #3827 going-box — private now hides the whole going box
        // (count included), so the copy says so.
        sub="Hide who's going and how many. Only you see the list."
        on={draft.privateGuestList}
        onToggle={() =>
          // Q1 (#3827): turning private ON also switches the spots-left count
          // off for guests, and locks it while the list stays private.
          updateDraft(
            draft.privateGuestList
              ? { privateGuestList: false }
              : { privateGuestList: true, hideRemainingCount: true },
          )
        }
        testID="rsvp-private-guestlist"
      />

      {/* issue #3827 going-box — guests on the host's own list. */}
      <ExtraGuestsField
        value={draft.extraGuestCount ?? 0}
        privateGuestList={draft.privateGuestList}
        onChange={(n) => updateDraft({ extraGuestCount: n })}
        testID="rsvp-extra-guests"
      />

      {/* 6. Spots-left visibility. ORCH-1339 — label + sub corrected (SPEC
          §4.8, byte-exact): the old label promised hiding the headcount —
          D2 keeps the going count visible and hides only the spots-left/fill
          scarcity, so the copy now says exactly that. */}
      <ToggleRow
        label="Hide the spots-left count"
        sub={
          hideRemainingLocked
            ? `${rsvpHideCountSub(true)} ${HIDE_REMAINING_LOCKED_SUB}`
            : rsvpHideCountSub(draft.privateGuestList)
        }
        on={draft.hideRemainingCount}
        onToggle={() =>
          updateDraft({ hideRemainingCount: !draft.hideRemainingCount })
        }
        // Q1 (#3827) — locked ON while the guest list is private.
        disabled={hideRemainingLocked}
        testID="rsvp-hide-count"
      />

      {/* 7. Who can find this — visibility + discovery, co-located */}
      <View style={styles.field}>
        <Text style={styles.fieldLabel}>Who can find this</Text>
        <View style={styles.visibilityWrap}>
          {VISIBILITY_OPTIONS.map((opt) => {
            const active = draft.visibility === opt.id;
            return (
              <Pressable
                key={opt.id}
                onPress={() =>
                  // ORCH-1355 C-3 — ONE combined patch. Only a Public RSVP can
                  // be on the discovery feed, so Unlisted and Private force
                  // rsvpDiscoverable OFF in the SAME write (a prior two-write
                  // version dropped the forced discover-OFF from autosave via
                  // the wizard's stale closure). The server forces it off only
                  // for Private, so Unlisted must be forced here.
                  // One patch per user action — see I-PROPOSED-1355-TOGGLE-SINGLE-PATCH.
                  updateDraft(
                    opt.id === "public"
                      ? { visibility: opt.id }
                      : { visibility: opt.id, rsvpDiscoverable: false },
                  )
                }
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                accessibilityLabel={opt.label}
                style={[
                  styles.visibilityPill,
                  active && styles.visibilityPillActive,
                ]}
                testID={`rsvp-visibility-${opt.id}`}
              >
                <Text
                  style={[
                    styles.visibilityPillLabel,
                    active && styles.visibilityPillLabelActive,
                  ]}
                >
                  {opt.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
        {draft.visibility === "public" ? (
          <ToggleRow
            label="Also show this on Mingla's discovery feed"
            sub={rsvpDiscoverySub(draft.rsvpDiscoverable)}
            on={draft.rsvpDiscoverable}
            onToggle={() =>
              updateDraft({ rsvpDiscoverable: !draft.rsvpDiscoverable })
            }
            testID="rsvp-discoverable-toggle"
          />
        ) : (
          <Text style={styles.helper} testID="rsvp-discoverable-unavailable">
            {RSVP_DISCOVERY_UNAVAILABLE[draft.visibility]}
          </Text>
        )}
        {draft.visibility === "private" ? (
          // #4764 C3 — Guest list only RSVPs open only from a guest's own invite.
          <Text style={styles.helper} testID="rsvp-visibility-private-helper">
            {RSVP_PRIVATE_INVITE_HELPER}
          </Text>
        ) : null}
      </View>
      {/* issue #3281 S3 — the new Add-ons card; dark unless
          EXPO_PUBLIC_FF_EXTRAS_ENABLED is on and the RSVP is saved. */}
      {isFeatureEnabled("extras") ? (
        <React.Suspense fallback={null}>
          <LazyAddOnsEntry eventId={coverMediaEventId} offering="rsvp" currency={chipCurrency} />
        </React.Suspense>
      ) : null}
      <TurnoutForecastCard surface="rsvp_setup" />
    </View>
  );
};

const styles = StyleSheet.create({
  field: { marginBottom: space[4], marginTop: space[2] },
  fieldLabel: {
    fontSize: type.caption.fontSize,
    lineHeight: type.caption.lineHeight,
    fontWeight: "500",
    color: color.text2,
    marginBottom: space[1],
  },
  helper: {
    fontSize: type.caption.fontSize,
    lineHeight: type.caption.lineHeight * 1.4,
    color: color.text3,
    marginTop: space[2],
    paddingHorizontal: space[1],
  },
  rowDisabled: { opacity: 0.55 },

  // ORCH-1291 [rsvp-chip-in] — money field + connect callout.
  moneyRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: space[2],
    paddingHorizontal: space[4],
    borderRadius: radiusTokens.md,
    overflow: "hidden",
    backgroundColor: ROW_BG,
    borderWidth: 1,
    borderColor: color.line,
    marginBottom: space[2],
    gap: 6,
  },
  moneyPrefix: {
    fontSize: type.row.fontSize,
    fontWeight: "700",
    color: color.text1,
    fontVariant: ["tabular-nums"],
  },
  moneyInput: {
    flex: 1,
    fontSize: type.row.fontSize,
    fontWeight: "700",
    color: color.text1,
    fontVariant: ["tabular-nums"],
    paddingVertical: space[2],
  },
  connectCallout: {
    padding: space[4],
    borderRadius: radiusTokens.lg,
    overflow: "hidden",
    marginTop: space[2],
    backgroundColor: color.accentText,
    borderWidth: 1,
    borderColor: color.accentText,
  },
  connectHeading: {
    fontSize: type.small.fontSize,
    fontWeight: "600",
    color: color.text1,
  },
  connectSub: {
    fontSize: type.caption.fontSize,
    lineHeight: type.caption.lineHeight * 1.35,
    color: color.text2,
    marginTop: 2,
  },
  // #3645 — secondary "Connect bank" action inside the callout.
  connectBankBtn: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: 2,
    marginTop: space[2],
    minHeight: 44,
  },
  connectBankLabel: {
    fontSize: type.small.fontSize,
    fontWeight: "600",
    color: color.accent,
  },

  // ORCH-1335 — payout-ready positive callout (mirrors connectCallout with the
  // kit's green success tokens).
  readyCallout: {
    padding: space[4],
    borderRadius: radiusTokens.lg,
    overflow: "hidden",
    marginTop: space[2],
    backgroundColor: color.successTint, // rgba(34, 197, 94, 0.18) — designSystem token
    borderWidth: 1,
    borderColor: color.successTint, // mirrors connectCallout's amber 0.45 border-alpha convention
  },
  readyHeadingRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  readyHeading: {
    fontSize: type.small.fontSize,
    fontWeight: "600",
    color: color.text1,
  },
  readySub: {
    fontSize: type.caption.fontSize,
    lineHeight: type.caption.lineHeight * 1.35,
    color: color.text2,
    marginTop: 2,
  },

  // Segmented control
  segmentWrap: {
    flexDirection: "row",
    padding: 4,
    backgroundColor: ROW_BG,
    borderRadius: radiusTokens.md,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: color.line,
    gap: 4,
  },
  segment: {
    flex: 1,
    paddingVertical: space[2],
    alignItems: "center",
    borderRadius: radiusTokens.md - 2,
  },
  segmentActive: { backgroundColor: color.accentLine },
  segmentLabel: {
    fontSize: type.small.fontSize,
    fontWeight: "600",
    color: color.text2,
  },
  segmentLabelActive: { color: color.text1 },

  // Visibility pills
  visibilityWrap: {
    flexDirection: "row",
    padding: 4,
    backgroundColor: ROW_BG,
    borderRadius: radiusTokens.md,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: color.line,
    gap: 4,
    marginBottom: space[2],
  },
  visibilityPill: {
    flex: 1,
    paddingVertical: space[2],
    alignItems: "center",
    borderRadius: radiusTokens.md - 2,
  },
  visibilityPillActive: { backgroundColor: color.accentLine },
  visibilityPillLabel: {
    fontSize: type.small.fontSize,
    fontWeight: "600",
    color: color.text2,
  },
  visibilityPillLabelActive: { color: color.text1 },

  // Toggle row (Android opaque fallback via ROW_BG)
  toggleRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: space[4],
    paddingHorizontal: space[4],
    borderRadius: radiusTokens.md,
    overflow: "hidden",
    backgroundColor: ROW_BG,
    borderWidth: 1,
    borderColor: color.line,
    marginBottom: space[2],
  },
  toggleLabelCol: { flex: 1, marginRight: space[2] },
  toggleLabel: {
    fontSize: type.small.fontSize,
    fontWeight: "500",
    color: color.text1,
  },
  toggleSub: {
    fontSize: type.caption.fontSize,
    color: color.text3,
    marginTop: 2,
  },
  toggleTrack: {
    width: 44,
    height: 26,
    borderRadius: 999,
    backgroundColor: color.fill.step,
    padding: 3,
  },
  toggleTrackOn: { backgroundColor: color.accent },
  toggleThumb: {
    width: 20,
    height: 20,
    borderRadius: 999,
    backgroundColor: color.paper,
  },
  toggleThumbOff: { transform: [{ translateX: 0 }] },
  toggleThumbOn: { transform: [{ translateX: 18 }] },
});
