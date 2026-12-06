/**
 * issue #3281 S3 — the Add-ons card every offering editor shows.
 *
 * Renders nothing while EXPO_PUBLIC_FF_EXTRAS_ENABLED is off (on by default since #3281 switch-on) or
 * before the offering has a saved row, so every editor looks and saves
 * exactly as before. The creator steps load this card lazily, and only while
 * the switch is on; the editor ships in the same chunk and mounts on the
 * first tap, then stays mounted.
 */

import React, { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { color, radius, space, type } from "../../constants/designSystem";
import { isFeatureEnabled } from "../../config/featureFlags";
import { AddOnsEditorSheet } from "./AddOnsEditorSheet";
import type { AddOnOfferingKind } from "./addOnsEditorModel";
import type { DraftEvent, TicketStub } from "../../store/draftEventStore";
import { draftAddOnsFromSave, draftAddOnsPayload } from "./draftAddOnsSource";
import { useOfferingAddOns } from "../../hooks/useOfferingAddOns";

// #4522 boot size (Seth approved) — the editor is imported here, not behind a
// second React.lazy: this card is itself loaded on use by the creator steps,
// and a lazy chunk nested inside it put everything the two share (the add-ons
// read, service and model) into the Host web boot chunk.

const SAVED_OFFERING = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface AddOnsEntryProps {
  /** The saved offering's id; anything else (a local draft id, null) hides the card. */
  eventId: string | null | undefined;
  offering: AddOnOfferingKind;
  currency?: string | null;
  /**
   * issue #3281 S3 (§6.4) — an event draft: the editor reads and writes the
   * add-ons on the draft's tickets (saved with the draft, mapped at publish).
   */
  draft?: {
    event: Pick<DraftEvent, "id" | "tickets" | "currency" | "whenMode" | "multiDates" | "timezone">;
    onChange: (tickets: TicketStub[]) => void;
  };
  /**
   * issue #3281 — a saved offering whose options can change on screen before
   * they are saved (the experience wizard): runs before the editor opens and
   * writes the options on screen, so "Available with these options" lists
   * exactly them. false keeps the editor closed (the owner said why). The
   * editor then reads the offering again.
   */
  beforeOpen?: () => Promise<boolean>;
}

export const AddOnsEntry: React.FC<AddOnsEntryProps> = ({
  eventId,
  offering,
  currency = null,
  draft,
  beforeOpen,
}) => {
  const [open, setOpen] = useState(false);
  const [opened, setOpened] = useState(false);
  const [preparing, setPreparing] = useState(false);
  // A fresh editor (and so a fresh read of the offering) after beforeOpen.
  const [sheetKey, setSheetKey] = useState(0);
  const offeringId =
    draft !== undefined
      ? draft.event.id
      : typeof eventId === "string" && SAVED_OFFERING.test(eventId)
        ? eventId
        : null;
  const extrasOn = isFeatureEnabled("extras");
  // issue #3281 G-9 — on a server with no add-on reader yet (web deploys before
  // its migrations) there are no add-ons to manage: hide the card rather than
  // leave a sheet that can only spin or fail. Same key the card's line and the
  // sheet read, so this is one request. A saved offering only; a draft reads
  // nothing from the server.
  const reader = useOfferingAddOns(
    extrasOn && draft === undefined && offeringId !== null ? offeringId : "",
  );
  if (!extrasOn || offeringId === null) return null;
  if (reader.error?.code === "add_ons_unavailable") return null;
  const openEditor = async (): Promise<void> => {
    if (preparing) return;
    if (beforeOpen !== undefined && draft === undefined) {
      setPreparing(true);
      let ready = false;
      try {
        ready = await beforeOpen();
      } finally {
        setPreparing(false);
      }
      if (!ready) return;
      // The options were just written: read them before the editor opens (the
      // editor shares this read), and open a new editor so nothing it held
      // from the old options carries over.
      if (typeof reader.refetch === "function") await reader.refetch();
      setSheetKey((k) => k + 1);
    }
    setOpened(true);
    setOpen(true);
  };
  return (
    <View style={styles.wrap}>
      <Pressable
        onPress={() => {
          void openEditor();
        }}
        disabled={preparing}
        accessibilityRole="button"
        accessibilityLabel="Manage add-ons"
        accessibilityState={{ busy: preparing, disabled: preparing }}
        style={styles.card}
        testID="add-ons-entry"
      >
        <Text style={styles.title}>Add-ons</Text>
        {draft === undefined ? (
          <SavedAddOnsLine eventId={offeringId} offering={offering} />
        ) : (
          <AddOnNamesLine
            names={draftAddOnsPayload(draft.event).addOns.map((addOn) => addOn.name)}
            offering={offering}
          />
        )}
      </Pressable>
      {opened ? (
        <AddOnsEditorSheet
          key={sheetKey}
          visible={open}
          onClose={() => setOpen(false)}
          eventId={offeringId}
          offering={offering}
          currency={currency}
          draftSource={
            draft !== undefined
              ? {
                  payload: draftAddOnsPayload(draft.event),
                  onSave: (items) => draft.onChange(draftAddOnsFromSave(items, draft.event)),
                }
              : undefined
          }
        />
      ) : null}
    </View>
  );
};

/** The card's line before any add-on exists (and while the list loads). */
const PromoLine: React.FC<{ offering: AddOnOfferingKind }> = ({ offering }) => (
  <Text style={styles.sub}>
    Sell things like dinner, a tote or a transfer with your {offering === "rsvp" ? "RSVP" : offering === "trip" ? "packages" : offering === "experience" ? "options" : "tickets"}.
  </Text>
);

/**
 * issue #3281 S-22 — the collapsed card names the add-ons the offering
 * already has ("Airport transfer · Dinner"), from the same read the editor
 * uses (one key per offering), so the host sees them without opening it.
 */
const SavedAddOnsLine: React.FC<{ eventId: string; offering: AddOnOfferingKind }> = ({ eventId, offering }) => {
  const query = useOfferingAddOns(eventId);
  return (
    <AddOnNamesLine names={(query.data?.addOns ?? []).map((addOn) => addOn.name)} offering={offering} />
  );
};

/** The add-on names ("Coat check · Dinner"), or the promo line when there are none. */
const AddOnNamesLine: React.FC<{ names: readonly string[]; offering: AddOnOfferingKind }> = ({
  names,
  offering,
}) => {
  const shown = names.map((name) => name.trim()).filter((name) => name.length > 0);
  if (shown.length === 0) return <PromoLine offering={offering} />;
  return (
    <Text style={styles.sub} numberOfLines={2} testID="add-ons-entry-list">
      {shown.join(" · ")}
    </Text>
  );
};

export default AddOnsEntry;
// issue #3281 C — one lazy chunk for the add-ons feature: the per-ticket switches load through it.
export { TargetAddOnsSwitches } from "./TargetAddOnsSwitches";

const styles = StyleSheet.create({
  wrap: { marginTop: space[4] },
  card: {
    minHeight: 64,
    padding: space[4],
    gap: space[1],
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.line,
    backgroundColor: color.fill.inset,
  },
  title: { fontSize: type.body.fontSize, fontWeight: "600", color: color.text1 },
  sub: { fontSize: type.caption.fontSize, lineHeight: type.caption.lineHeight, color: color.text3 },
});
