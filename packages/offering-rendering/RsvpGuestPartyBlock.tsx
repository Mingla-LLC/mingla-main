/**
 * RsvpGuestPartyBlock — issue #4508 "Who's coming with you?".
 *
 * Presentational only: the state (party, number draft, live lookup, friends
 * search) is owned by useRsvpOfferingState so the inline box and the floating
 * details modal show one party. Signed out (buyer web) it is the number field
 * and the people added, with no lookup and no friends. Layout (amendments 2-4): the phone number
 * field FIRST with its live preview row, then "Or from your friends" (search
 * box + chips) for a signed-in inviter, then the people added.
 *
 * Package-isolated (I-MOR-0827): ThemePalette only, no app imports.
 */

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AccessibilityInfo,
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
  type LayoutChangeEvent,
  type TextInputProps,
} from "react-native";

import { offeringSurfaceStyles, type ThemePalette } from "./themePalette";
import { themeFontFace } from "./themeAccentStyle";
import {
  RSVP_PARTY_COPY,
  addPartyGuest,
  addableFromPreview,
  friendChips,
  formatPartyPhone,
  friendGuest,
  guestToSettle,
  numberPreview,
  removePartyGuest,
  rsvpFriendLine,
  rsvpNoFriendMatch,
  rsvpNotOnMinglaLine,
  rsvpOnMinglaLine,
  rsvpPartyHelper,
  searchFriends,
  type RsvpFriendOption,
  type NumberPreviewInput,
  type RsvpGuestLookupResult,
  type RsvpNumberPreview,
  type RsvpPartyGuest,
} from "./rsvpGuestPartyModel";
import type { RsvpPhoneFieldRenderer, RsvpPlainFieldProps } from "./rsvpPhoneFieldTypes";

const DANGER = "#e5484d";
/** Narrower than this, a signed-out card puts Add on its own row. */
const STACK_BELOW = 350;

/**
 * issue #4508 R2 — a surface's own text input for the guest section's fields.
 * Explorer passes its bottom-sheet-aware input (the event page is a bottom
 * sheet, and a plain field there sits under the keyboard); Host and buyer web
 * pass nothing and keep react-native's TextInput.
 */
export type RsvpGuestTextInputComponent = React.ComponentType<
  TextInputProps & React.RefAttributes<TextInput>
>;

export interface RsvpGuestPartyBlockProps {
  palette: ThemePalette;
  boldFamily: string;
  max: number;
  party: ReadonlyArray<RsvpPartyGuest>;
  disabled: boolean;
  /** The phone field (injected picker or the plain fallback), built by the hook. */
  numberField: React.ReactNode;
  preview: RsvpNumberPreview;
  canAddNumber: boolean;
  onAddNumber: () => void;
  onRetryLookup: (() => void) | null;
  onRemove: (key: string) => void;
  /** null ⇒ no friends section (signed out, or the surface offers none). */
  friends: {
    query: string;
    onQueryChange: (value: string) => void;
    results: ReadonlyArray<RsvpFriendOption>;
    chips: ReadonlyArray<RsvpFriendOption>;
    loading: boolean;
    error: string | null;
    onRetry: (() => void) | null;
    onPick: (friend: RsvpFriendOption) => void;
    /** R2 — the surface's text input for the search field (default TextInput). */
    inputComponent?: RsvpGuestTextInputComponent;
  } | null;
  signedOut?: boolean;
  /** Going was tapped with a number typed that could not be added. */
  problem?: string | null;
  /** Shares the event itself; absent ⇒ no Share button. */
  onShareEvent?: () => void;
  numberRowRef?: React.Ref<View>;
  testID?: string;
}

export const RsvpGuestPartyBlock: React.FC<RsvpGuestPartyBlockProps> = ({
  palette,
  boldFamily,
  max,
  party,
  disabled,
  numberField,
  preview,
  canAddNumber,
  onAddNumber,
  onRetryLookup,
  onRemove,
  friends,
  signedOut = false,
  problem = null,
  onShareEvent,
  numberRowRef,
  testID = "issue-4508-rsvp-party",
}) => {
  // The page's side padding is 16 each side until the card has measured itself.
  const windowWidth = useWindowDimensions().width;
  const [cardWidth, setCardWidth] = useState<number | null>(null);
  const stacked = signedOut && (cardWidth ?? windowWidth - 32) < STACK_BELOW;
  const SearchInput = friends?.inputComponent ?? TextInput;
  const surface = offeringSurfaceStyles(palette);
  const boldFace = themeFontFace(boldFamily);
  const atLimit = party.length >= max;
  const query = friends?.query.trim() ?? "";

  const addButton = (
    label: string,
    onPress: () => void,
    enabled: boolean,
    a11y: string,
    id: string,
  ): React.ReactNode => (
    <Pressable
      onPress={enabled && !disabled ? onPress : undefined}
      disabled={!enabled || disabled}
      accessibilityRole="button"
      accessibilityLabel={a11y}
      accessibilityState={{ disabled: !enabled || disabled }}
      hitSlop={6}
      style={[
        styles.addBtn,
        {
          backgroundColor: palette.primaryText,
          opacity: enabled && !disabled ? 1 : 0.35,
        },
      ]}
      testID={id}
    >
      <Text style={[styles.addBtnText, { color: palette.page }, boldFace]}>
        {label}
      </Text>
    </Pressable>
  );

  return (
    <View
      style={[styles.block, surface.card]}
      onLayout={(e: LayoutChangeEvent) => setCardWidth(e.nativeEvent.layout.width)}
      testID={testID}
    >
      <Text style={[styles.title, surface.primaryText, boldFace]}>
        {RSVP_PARTY_COPY.title}
      </Text>
      <Text style={[styles.helper, surface.secondaryText]}>
        {rsvpPartyHelper(max)}
      </Text>

      {atLimit ? (
        <Text
          style={[styles.limit, surface.secondaryText]}
          accessibilityLiveRegion="polite"
          testID="issue-4508-rsvp-party-limit"
        >
          {RSVP_PARTY_COPY.limitReached}
        </Text>
      ) : (
        <>
          {/* By phone number (first: adding a new person is fastest). */}
          <View
            ref={numberRowRef}
            collapsable={false}
            style={[styles.numberRow, stacked && styles.numberRowStacked]}
            testID="issue-4508-rsvp-party-number"
          >
            <View style={stacked ? undefined : styles.numberField}>{numberField}</View>
            <View style={styles.numberAdd}>
              {addButton(
                RSVP_PARTY_COPY.add,
                onAddNumber,
                canAddNumber,
                "Add this number",
                "issue-4508-rsvp-party-number-add",
              )}
            </View>
          </View>

          {preview.kind === "checking" ? (
            <View style={styles.previewRow} testID="issue-4508-rsvp-party-preview-checking">
              <ActivityIndicator size="small" color={palette.secondaryText} />
              <Text style={[styles.previewLine, surface.secondaryText]}>
                {RSVP_PARTY_COPY.checking}
              </Text>
            </View>
          ) : preview.kind === "refused" ? (
            <>
              <Text
                style={styles.refused}
                accessibilityLiveRegion="polite"
                testID="issue-4508-rsvp-party-preview-refused"
              >
                {preview.message}
              </Text>
              {preview.share === true && onShareEvent !== undefined ? (
                <Pressable
                  onPress={onShareEvent}
                  accessibilityRole="button"
                  accessibilityLabel="Share the event"
                  style={[styles.shareBtn, { borderColor: palette.panelBorder }]}
                  testID="issue-4508-rsvp-party-share-event"
                >
                  <Text style={[styles.addBtnText, surface.primaryText, boldFace]}>
                    Share the event
                  </Text>
                </Pressable>
              ) : null}
            </>
          ) : problem !== null ? (
            <Text
              style={styles.refused}
              accessibilityLiveRegion="assertive"
              testID="issue-4508-rsvp-party-problem"
            >
              {problem}
            </Text>
          ) : signedOut ? null : preview.kind === "ready" || preview.kind === "unchecked" ? (
            <View
              style={[styles.personRow, { borderColor: palette.panelBorder }]}
              testID="issue-4508-rsvp-party-preview"
            >
              <View style={styles.personText}>
                <Text style={[styles.personName, surface.primaryText, boldFace]} numberOfLines={1}>
                  {preview.title}
                </Text>
                <Text style={[styles.personLine, surface.secondaryText]} numberOfLines={2}>
                  {preview.line}
                </Text>
                {preview.kind === "unchecked" ? (
                  <Text style={[styles.personLine, surface.tertiaryText]}>
                    {preview.message}
                  </Text>
                ) : null}
              </View>
              {preview.kind === "unchecked" && onRetryLookup !== null ? (
                <Pressable
                  onPress={disabled ? undefined : onRetryLookup}
                  disabled={disabled}
                  accessibilityRole="button"
                  accessibilityLabel="Check this number again"
                  hitSlop={6}
                  style={styles.linkBtn}
                  testID="issue-4508-rsvp-party-preview-retry"
                >
                  <Text style={[styles.linkText, { color: palette.accent }]}>Check again</Text>
                </Pressable>
              ) : null}
              {addButton(
                RSVP_PARTY_COPY.add,
                onAddNumber,
                canAddNumber,
                `Add ${preview.title}`,
                "issue-4508-rsvp-party-preview-add",
              )}
            </View>
          ) : null}

          {/* Or from your friends (signed-in only). */}
          {friends !== null ? (
            <View style={styles.friends} testID="issue-4508-rsvp-party-friends">
              <Text style={[styles.sectionLabel, surface.tertiaryText]}>
                {RSVP_PARTY_COPY.friendsLabel}
              </Text>
              <SearchInput
                value={friends.query}
                onChangeText={friends.onQueryChange}
                placeholder={RSVP_PARTY_COPY.friendsPlaceholder}
                placeholderTextColor={palette.tertiaryText}
                autoCapitalize="none"
                autoCorrect={false}
                // Never the device's own contact card in a friend search.
                textContentType="none"
                autoComplete="off"
                importantForAutofill="no"
                returnKeyType="search"
                editable={!disabled}
                accessibilityLabel="Search friends"
                style={[
                  styles.searchInput,
                  {
                    color: palette.primaryText,
                    backgroundColor: palette.page,
                    borderColor: palette.panelBorder,
                  },
                ]}
                testID="issue-4508-rsvp-party-friend-search"
              />
              {friends.loading ? (
                <View style={styles.previewRow}>
                  <ActivityIndicator size="small" color={palette.secondaryText} />
                  <Text style={[styles.previewLine, surface.secondaryText]}>
                    Loading your friends…
                  </Text>
                </View>
              ) : friends.error !== null ? (
                <View style={styles.previewRow} testID="issue-4508-rsvp-party-friends-error">
                  <Text style={[styles.previewLine, surface.secondaryText]}>{friends.error}</Text>
                  {friends.onRetry !== null ? (
                    <Pressable
                      onPress={friends.onRetry}
                      accessibilityRole="button"
                      accessibilityLabel="Try loading your friends again"
                      hitSlop={6}
                      style={styles.linkBtn}
                    >
                      <Text style={[styles.linkText, { color: palette.accent }]}>Try again</Text>
                    </Pressable>
                  ) : null}
                </View>
              ) : query.length > 0 ? (
                friends.results.length === 0 ? (
                  <Text
                    style={[styles.previewLine, surface.secondaryText]}
                    testID="issue-4508-rsvp-party-friend-empty"
                  >
                    {rsvpNoFriendMatch(query)}
                  </Text>
                ) : (
                  friends.results.map((friend) => (
                    <View
                      key={friend.userId}
                      style={[styles.personRow, { borderColor: palette.panelBorder }]}
                      testID={`issue-4508-rsvp-party-friend-${friend.userId}`}
                    >
                      <View style={styles.personText}>
                        <Text style={[styles.personName, surface.primaryText, boldFace]} numberOfLines={1}>
                          {friend.displayName}
                        </Text>
                        <Text style={[styles.personLine, surface.secondaryText]} numberOfLines={1}>
                          {rsvpFriendLine(friend.username)}
                        </Text>
                      </View>
                      {addButton(
                        RSVP_PARTY_COPY.add,
                        () => friends.onPick(friend),
                        true,
                        `Add ${friend.displayName}`,
                        `issue-4508-rsvp-party-friend-add-${friend.userId}`,
                      )}
                    </View>
                  ))
                )
              ) : friends.chips.length > 0 ? (
                <View testID="issue-4508-rsvp-party-chips">
                  <Text style={[styles.chipsLabel, surface.tertiaryText]}>
                    {RSVP_PARTY_COPY.chipsLabel}
                  </Text>
                  <View style={styles.chipsRow}>
                    {friends.chips.map((friend) => (
                      <Pressable
                        key={friend.userId}
                        onPress={disabled ? undefined : () => friends.onPick(friend)}
                        disabled={disabled}
                        accessibilityRole="button"
                        accessibilityLabel={`Add ${friend.displayName}`}
                        style={[
                          styles.chip,
                          { borderColor: palette.panelBorder, backgroundColor: palette.accentWash },
                        ]}
                        testID={`issue-4508-rsvp-party-chip-${friend.userId}`}
                      >
                        <Text style={[styles.chipText, surface.primaryText]} numberOfLines={1}>
                          {`+ ${friend.displayName}`}
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                </View>
              ) : null}
            </View>
          ) : null}
        </>
      )}

      {/* The people added. */}
      {party.map((guest) => {
        const title = guest.label;
        const line = signedOut
          ? RSVP_PARTY_COPY.webGuestLine
          : guest.onMingla
          ? guest.source === "friend"
            ? rsvpFriendLine(guest.username)
            : rsvpOnMinglaLine(guest.username)
          : rsvpNotOnMinglaLine(guest.phone);
        return (
          <View
            key={guest.key}
            style={[styles.personRow, { borderColor: palette.panelBorder }]}
            testID={`issue-4508-rsvp-party-guest-${guest.key}`}
          >
            <View style={styles.personText}>
              <Text style={[styles.personName, surface.primaryText, boldFace]} numberOfLines={1}>
                {title}
              </Text>
              <Text style={[styles.personLine, surface.secondaryText]} numberOfLines={2}>
                {guest.displayName !== null && guest.phone !== null && guest.source === "number"
                  ? `${formatPartyPhone(guest.phone)} · ${line}`
                  : line}
              </Text>
            </View>
            <Pressable
              onPress={disabled ? undefined : () => onRemove(guest.key)}
              disabled={disabled}
              accessibilityRole="button"
              accessibilityLabel={`Remove ${title}`}
              hitSlop={8}
              style={styles.removeBtn}
              testID={`issue-4508-rsvp-party-remove-${guest.key}`}
            >
              <Text style={[styles.removeText, surface.secondaryText]}>Remove</Text>
            </Pressable>
          </View>
        );
      })}
    </View>
  );
};

const styles = StyleSheet.create({
  block: { borderRadius: 18, padding: 18, marginBottom: 14, overflow: "hidden" },
  title: { fontSize: 16, fontWeight: "700" },
  helper: { fontSize: 13, fontWeight: "500", marginTop: 3, marginBottom: 10 },
  limit: { fontSize: 13, fontWeight: "600", marginBottom: 6 },
  numberRow: { flexDirection: "row", alignItems: "flex-end", gap: 8 },
  numberRowStacked: { flexDirection: "column", alignItems: "stretch", gap: 0 },
  numberField: { flex: 1, minWidth: 0 },
  // Lines the Add button up with the field, above the field's error slot.
  numberAdd: { paddingBottom: 14 },
  sectionLabel: { fontSize: 12, fontWeight: "700", marginBottom: 5 },
  previewRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 44,
    flexWrap: "wrap",
  },
  previewLine: { fontSize: 13, lineHeight: 18, flexShrink: 1 },
  refused: { color: DANGER, fontSize: 13, lineHeight: 18, marginBottom: 6 },
  personRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: 56,
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingVertical: 8,
  },
  personText: { flex: 1, minWidth: 0 },
  personName: { fontSize: 15, fontWeight: "700" },
  personLine: { fontSize: 12.5, lineHeight: 17, marginTop: 2 },
  addBtn: {
    minHeight: 44,
    minWidth: 64,
    borderRadius: 22,
    paddingHorizontal: 16,
    alignItems: "center",
    justifyContent: "center",
  },
  addBtnText: { fontSize: 14, fontWeight: "800" },
  shareBtn: {
    minHeight: 44,
    borderWidth: 1,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 12,
  },
  linkBtn: { minHeight: 44, justifyContent: "center", paddingHorizontal: 4 },
  linkText: { fontSize: 13, fontWeight: "700" },
  removeBtn: { minHeight: 44, minWidth: 44, justifyContent: "center", alignItems: "flex-end" },
  removeText: { fontSize: 13, fontWeight: "700" },
  friends: { marginTop: 14 },
  searchInput: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: Platform.OS === "ios" ? 13 : 10,
    fontSize: 15,
    marginBottom: 6,
  },
  chipsLabel: { fontSize: 12, fontWeight: "600", marginTop: 6, marginBottom: 6 },
  chipsRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  chip: {
    minHeight: 44,
    borderRadius: 22,
    borderWidth: 1,
    paddingHorizontal: 14,
    justifyContent: "center",
    maxWidth: 200,
  },
  chipText: { fontSize: 14, fontWeight: "600" },
});

type RsvpGuestLookupState =
  | { phone: string; state: "checking" }
  | { phone: string; state: "done"; result: RsvpGuestLookupResult }
  | { phone: string; state: "failed"; code?: string }
  | null;

export interface RsvpGuestPartyPanelProps {
  palette: ThemePalette;
  boldFamily: string;
  max: number;
  party: RsvpPartyGuest[];
  setParty: (update: (current: RsvpPartyGuest[]) => RsvpPartyGuest[]) => void;
  disabled: boolean;
  numberCountry: string | null;
  setNumberCountry: (iso: string | null) => void;
  numberRaw: string;
  setNumberRaw: (raw: string) => void;
  numberE164: string;
  setNumberE164: (e164: string) => void;
  lookupState: RsvpGuestLookupState;
  setLookupState: (state: RsvpGuestLookupState) => void;
  /** false ⇒ this surface has no lookup: a valid number is simply invited. */
  lookupEnabled: boolean;
  onRetryLookup: () => void;
  ownPhones: ReadonlyArray<string>;
  friendQuery: string;
  setFriendQuery: (value: string) => void;
  /** undefined ⇒ no friends section (signed out, or the surface offers none). */
  friendList: ReadonlyArray<RsvpFriendOption> | undefined;
  friendsLoading: boolean;
  friendsError: string | null;
  onRetryFriends: (() => void) | null;
  renderPhoneField?: RsvpPhoneFieldRenderer;
  /** The body's plain text field, used when the surface injects no phone picker. */
  PlainField: React.ComponentType<RsvpPlainFieldProps>;
  /** R2 — the surface's text input for the search field (see the block). */
  inputComponent?: RsvpGuestTextInputComponent;
  /** No account: no lookup, no friends, the same words for every number. */
  signedOut?: boolean;
  onShareEvent?: () => void;
  /**
   * Filled while the number field is on screen: the body calls it when Going
   * or Maybe is tapped. It returns the guest a typed number stands for, null
   * when nothing is typed, and false when the number needs the guest first
   * (the field is brought on screen and says why).
   */
  settleRef?: React.MutableRefObject<RsvpSettleTypedGuest | null>;
  onRevealNumber?: (target: View) => void;
  testID?: string;
}

export type RsvpSettleTypedGuest = () => RsvpPartyGuest | null | false;

/**
 * The RSVP body's "Who's coming with you?" logic, kept next to its block so
 * both ride the same on-demand chunk. The body owns the state (so the inline
 * form and the details modal share one party); this derives the live preview,
 * the add / remove handlers, the number field and the friends section.
 */
export const RsvpGuestPartyPanel: React.FC<RsvpGuestPartyPanelProps> = (p) => {
  const { numberE164, numberCountry, lookupState, party, lookupEnabled } = p;
  const signedOut = p.signedOut === true;
  const previewInput = useMemo((): NumberPreviewInput => {
    const phone = numberE164.trim();
    const lookup = !lookupEnabled
      ? {
          // No lookup on this surface: a valid number is simply invited.
          state: "done" as const,
          result: {
            valid: true,
            onMingla: false,
            userId: null,
            displayName: null,
            username: null,
            avatarUrl: null,
            isYou: false,
            alreadyOnList: false,
            released: false,
          },
        }
      : lookupState === null || lookupState.phone !== phone
        ? { state: "none" as const }
        : lookupState.state === "done"
          ? { state: "done" as const, result: lookupState.result }
          : lookupState.state === "failed"
            ? { state: "failed" as const, code: lookupState.code }
            : { state: lookupState.state };
    return {
      phone,
      phoneCountryIso: numberCountry,
      party,
      // The body passes its phone fields as they are; empty ones are not numbers.
      ownPhones: p.ownPhones.filter((own) => own.trim().length > 0),
      lookup,
      signedOut,
    };
  }, [numberE164, numberCountry, lookupEnabled, lookupState, party, p.ownPhones, signedOut]);
  const guestNumberPreview = useMemo(() => numberPreview(previewInput), [previewInput]);
  const addableGuest = addableFromPreview(guestNumberPreview);

  const clearGuestNumber = (): void => {
    p.setNumberRaw("");
    p.setNumberE164("");
    p.setLookupState(null);
  };
  const addGuestFromNumber = (): void => {
    if (p.disabled || addableGuest === null) return;
    p.setParty((current: RsvpPartyGuest[]) => addPartyGuest(current, addableGuest, p.max));
    clearGuestNumber();
    if (Platform.OS !== "web") {
      AccessibilityInfo.announceForAccessibility?.(`${addableGuest.label} added.`);
    }
  };
  // The number a blocked Going tap pointed at; typing again clears the message.
  const [problemRaw, setProblemRaw] = useState<string | null>(null);
  const numberRow = useRef<View | null>(null);
  const settle: RsvpSettleTypedGuest = () => {
    if (p.numberRaw.trim().length === 0) return null;
    const guest = guestToSettle(previewInput);
    if (guest !== null) {
      clearGuestNumber();
      return guest;
    }
    setProblemRaw(p.numberRaw);
    if (numberRow.current !== null) p.onRevealNumber?.(numberRow.current);
    if (Platform.OS !== "web") {
      AccessibilityInfo.announceForAccessibility?.(RSVP_PARTY_COPY.unfinished);
    }
    return false;
  };
  const settleRef = p.settleRef;
  // Registered on every render so it always reads the latest number; the last
  // mounted form (the details modal over the inline box) owns it.
  useEffect(() => {
    if (settleRef === undefined || party.length >= p.max) return undefined;
    settleRef.current = settle;
    return () => {
      if (settleRef.current === settle) settleRef.current = null;
    };
  });
  const addGuestFriend = (friend: RsvpFriendOption): void => {
    if (p.disabled) return;
    p.setParty((current: RsvpPartyGuest[]) => addPartyGuest(current, friendGuest(friend), p.max));
    p.setFriendQuery("");
    if (Platform.OS !== "web") {
      AccessibilityInfo.announceForAccessibility?.(`${friend.displayName} added.`);
    }
  };
  const removeGuest = (key: string): void => {
    if (p.disabled) return;
    p.setParty((current: RsvpPartyGuest[]) => removePartyGuest(current, key));
  };

  const guestNumberInvalid =
    p.numberRaw.trim().length > 0 &&
    p.numberE164.trim().length === 0 &&
    p.numberRaw.replace(/\D/g, "").length >= 7;
  // A Going tap this number stopped says what to do next, in the field's own line.
  const blocked = problemRaw !== null && problemRaw === p.numberRaw;
  // P3: digits with no country (and no "+code") need a country, not a
  // "valid number".
  const guestNumberError = guestNumberInvalid
    ? p.numberCountry === null && !p.numberRaw.trim().startsWith("+")
      ? RSVP_PARTY_COPY.pickCountry
      : blocked
        ? RSVP_PARTY_COPY.unfinished
        : RSVP_PARTY_COPY.invalid
    : null;
  const numberField: React.ReactNode = p.renderPhoneField ? (
    p.renderPhoneField({
      role: "plus_one",
      guestId: null,
      index: null,
      label: RSVP_PARTY_COPY.numberLabel,
      testID: "issue-4508-rsvp-guest-phone",
      countryCode: p.numberCountry,
      rawValue: p.numberRaw,
      onChangeCountry: (isoCode, resolvedE164) => {
        p.setNumberCountry(isoCode);
        p.setNumberE164(resolvedE164 ?? "");
      },
      onChangeRawValue: (raw, resolvedE164) => {
        p.setNumberRaw(raw);
        p.setNumberE164(resolvedE164 ?? "");
      },
      invalid: guestNumberInvalid,
      errorText: guestNumberError,
      palette: p.palette,
      disabled: p.disabled,
      required: false,
      emptyRequired: false,
      onBlur: () => undefined,
      disableAutofill: true,
      onSubmitEditing: addGuestFromNumber,
    })
  ) : (
    <p.PlainField
      label={RSVP_PARTY_COPY.numberLabel}
      value={p.numberRaw}
      onChangeText={(value: string) => {
        // Digits, spaces, +, brackets and dashes only: never letters.
        const cleaned = value.replace(/[^0-9+()\-\s]/g, "");
        p.setNumberRaw(cleaned);
        const compact = cleaned.replace(/[\s()\-]/g, "");
        p.setNumberE164(/^\+[1-9][0-9]{7,14}$/.test(compact) ? compact : "");
      }}
      placeholder="+1 555 123 4567"
      palette={p.palette}
      invalid={
        guestNumberInvalid &&
        (blocked || p.numberRaw.replace(/\D/g, "").length >= 8)
      }
      invalidMsg={blocked ? RSVP_PARTY_COPY.unfinished : RSVP_PARTY_COPY.invalid}
      keyboardType="phone-pad"
      autoCapitalize="none"
      disableAutofill
      onSubmitEditing={addGuestFromNumber}
      testID="issue-4508-rsvp-guest-phone-plain"
      disabled={p.disabled}
    />
  );

  const friendList = p.friendList;
  const friendsSection =
    friendList !== undefined
      ? {
          query: p.friendQuery,
          onQueryChange: p.setFriendQuery,
          results: searchFriends(friendList, p.friendQuery, party),
          chips: friendChips(friendList, party),
          loading: p.friendsLoading,
          error: p.friendsError,
          onRetry: p.onRetryFriends,
          onPick: addGuestFriend,
          inputComponent: p.inputComponent,
        }
      : null;

  return (
    <RsvpGuestPartyBlock
      palette={p.palette}
      boldFamily={p.boldFamily}
      max={p.max}
      party={party}
      disabled={p.disabled}
      numberField={numberField}
      preview={guestNumberPreview}
      signedOut={signedOut}
      problem={
        blocked && guestNumberError === null
          ? RSVP_PARTY_COPY.unfinished
          : null
      }
      onShareEvent={p.onShareEvent}
      numberRowRef={numberRow}
      canAddNumber={addableGuest !== null && !p.disabled}
      onAddNumber={addGuestFromNumber}
      onRetryLookup={lookupEnabled ? p.onRetryLookup : null}
      onRemove={removeGuest}
      friends={friendsSection}
      testID={p.testID}
    />
  );
};

export default RsvpGuestPartyPanel;
