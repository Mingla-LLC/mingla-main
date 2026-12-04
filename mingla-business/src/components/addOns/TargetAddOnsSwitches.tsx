/**
 * issue #3281 C — the offering's add-ons inside one ticket, option or package.
 *
 * Shown in the event ticket sheet, each trip package card and each experience
 * price option. Every add-on of the offering gets a switch meaning "comes with
 * this ticket" (on when linked, or when the add-on is on every ticket). A
 * switch saves the offering's whole list through `biz_offering_add_ons_save`
 * against the revision read, the same write the Add-ons editor makes; there is
 * no other write path. Switching off an "All tickets" add-on turns "all" off
 * and keeps every other ticket. "New add-on for <name>" opens the editor on a
 * new add-on with this ticket preselected.
 *
 * Loaded on use through the `AddOnsEntry` chunk (one lazy owner per feature:
 * a second chunk sharing the editor would hoist it into the boot payload).
 * Not for RSVPs, and only for a saved ticket of a saved offering.
 */

import React, { useCallback, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";

import { color, radius, space, type } from "../../constants/designSystem";
import { isFeatureEnabled } from "../../config/featureFlags";
import { useOfferingAddOns, useSaveOfferingAddOns } from "../../hooks/useOfferingAddOns";
import { useNetInfoSafe } from "../../lib/netinfoSafe";
import { OfferingAddOnsError } from "../../services/offeringAddOnsService";
import { formatCurrency } from "../../utils/currency";
import { Switch } from "../ui/Switch";
import { AddOnsEditorSheet } from "./AddOnsEditorSheet";
import {
  addOnComesWith,
  addOnErrorCopy,
  buildTargetSwitchSaveList,
  targetNoun,
  targetSwitchProblem,
  type AddOnOfferingKind,
  type OfferingAddOn,
} from "./addOnsEditorModel";

const SAVED_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface TargetAddOnsSwitchesProps {
  /** The saved offering (events.id); anything else shows the save hint. */
  eventId: string | null | undefined;
  /** An RSVP renders nothing (it has no tickets to switch). */
  offering: AddOnOfferingKind;
  /** This ticket's, option's or package's ticket_types.id; null until saved. */
  ticketTypeId: string | null | undefined;
  /** Its name as the host typed it ("VIP", "Private room"). */
  targetName: string;
  currency?: string | null;
}

export const TargetAddOnsSwitches: React.FC<TargetAddOnsSwitchesProps> = ({
  eventId,
  offering,
  ticketTypeId,
  targetName,
  currency: fallbackCurrency = null,
}) => {
  const noun = targetNoun(offering);
  const extrasOn = isFeatureEnabled("extras");
  const savedEvent = typeof eventId === "string" && SAVED_ID.test(eventId) ? eventId : null;
  const savedTarget =
    typeof ticketTypeId === "string" && SAVED_ID.test(ticketTypeId) ? ticketTypeId : null;
  const active = extrasOn && offering !== "rsvp" && savedEvent !== null;
  const query = useOfferingAddOns(active ? (savedEvent as string) : "");
  const save = useSaveOfferingAddOns(savedEvent ?? "");
  const network = useNetInfoSafe();
  const offline = network?.isConnected === false;
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editorMounted, setEditorMounted] = useState(false);

  const payload = query.data;
  const key = savedTarget !== null ? `tt:${savedTarget}` : null;
  const known = payload !== undefined && key !== null && payload.targets.some((t) => t.key === key);
  const currency = payload?.currency ?? fallbackCurrency;
  const formatMinor = useCallback(
    (minor: number): string =>
      currency !== null && currency.trim().length > 0
        ? formatCurrency(minor, currency, true)
        : String(minor / 100),
    [currency],
  );

  const flip = async (addOn: OfferingAddOn, on: boolean): Promise<void> => {
    if (payload === undefined || key === null || save.isPending || offline) return;
    setError(null);
    if (on) {
      const problem = targetSwitchProblem(payload, addOn, key, offering);
      if (problem !== null) {
        setError(problem);
        return;
      }
    }
    const addOns = buildTargetSwitchSaveList(payload, addOn.id, key, on);
    if (addOns === null) return;
    setPendingId(addOn.id);
    try {
      await save.mutateAsync({ addOns, expectedRevision: payload.revision });
    } catch (caught) {
      const code = caught instanceof OfferingAddOnsError ? caught.code : null;
      setError(addOnErrorCopy(code));
      if (code === "add_ons_changed_elsewhere") void query.refetch();
    } finally {
      setPendingId(null);
    }
  };

  if (!extrasOn || offering === "rsvp") return null;
  if (query.error?.code === "add_ons_unavailable") return null;

  const header = <Text style={styles.title}>Add-ons</Text>;
  const displayName = targetName.trim().length > 0 ? targetName.trim() : `this ${noun}`;

  if (savedEvent === null || savedTarget === null || (payload !== undefined && !known)) {
    return (
      <View style={styles.wrap} testID="target-add-ons-unsaved">
        {header}
        <Text style={styles.caption}>{`Save this ${noun} to add add-ons.`}</Text>
      </View>
    );
  }

  let body: React.ReactNode;
  if (query.isPending) {
    body = (
      <View style={styles.loading}>
        <ActivityIndicator accessibilityLabel="Loading add-ons" />
      </View>
    );
  } else if (query.isError || payload === undefined) {
    body = (
      <View style={styles.row}>
        <Text style={[styles.caption, styles.rowText]}>
          {query.error?.code === "add_ons_forbidden"
            ? addOnErrorCopy("add_ons_forbidden")
            : "Add-ons didn't load. Saving the rest still works."}
        </Text>
        <Pressable
          onPress={() => void query.refetch()}
          accessibilityRole="button"
          accessibilityLabel="Load the add-ons again"
          style={styles.linkButton}
        >
          <Text style={styles.link}>Retry</Text>
        </Pressable>
      </View>
    );
  } else {
    body = (
      <>
        {payload.addOns.length === 0 ? (
          <Text style={styles.caption}>{`No add-ons yet. Add one for things like dinner or a transfer.`}</Text>
        ) : (
          payload.addOns.map((addOn) => {
            const on = addOnComesWith(addOn, key as string);
            const price = addOn.priceCents > 0 ? formatMinor(addOn.priceCents) : "Free";
            return (
              <View key={addOn.id} style={styles.row} testID={`target-add-on-${addOn.id}`}>
                <View style={styles.rowText}>
                  <Text style={styles.body} numberOfLines={1}>{addOn.name}</Text>
                  <Text style={styles.caption} numberOfLines={1}>
                    {addOn.appliesToAll === true ? `${price} · On every ${noun}` : price}
                  </Text>
                </View>
                {pendingId === addOn.id ? <ActivityIndicator accessibilityLabel="Saving" /> : null}
                <Switch
                  value={on}
                  disabled={save.isPending || offline}
                  onValueChange={(next) => void flip(addOn, next)}
                  accessibilityLabel={`${addOn.name} comes with ${displayName}`}
                  testID={`target-add-on-switch-${addOn.id}`}
                />
              </View>
            );
          })
        )}
        {offline ? (
          <Text style={styles.warning}>{"You're offline. Add-ons can't change right now."}</Text>
        ) : null}
        {error !== null ? (
          <Text style={styles.error} accessibilityLiveRegion="polite" testID="target-add-ons-error">
            {error}
          </Text>
        ) : null}
        <Pressable
          onPress={() => {
            setEditorMounted(true);
            setEditorOpen(true);
          }}
          disabled={offline}
          accessibilityRole="button"
          accessibilityLabel={`New add-on for ${displayName}`}
          style={styles.linkButton}
          testID="target-add-ons-new"
        >
          <Text style={styles.link} numberOfLines={1}>{`New add-on for ${displayName}`}</Text>
        </Pressable>
      </>
    );
  }

  return (
    <View style={styles.wrap} testID="target-add-ons">
      {header}
      {body}
      {editorMounted ? (
        <AddOnsEditorSheet
          visible={editorOpen}
          onClose={() => setEditorOpen(false)}
          eventId={savedEvent}
          offering={offering}
          currency={currency}
          filterTicketTypeId={savedTarget}
          startNew
        />
      ) : null}
    </View>
  );
};

export default TargetAddOnsSwitches;

const styles = StyleSheet.create({
  wrap: { gap: space[2], marginTop: space[3] },
  title: { fontSize: type.caption.fontSize, lineHeight: type.caption.lineHeight, fontWeight: "600", color: color.text2 },
  body: { fontSize: type.body.fontSize, lineHeight: type.body.lineHeight, color: color.text1 },
  caption: { fontSize: type.caption.fontSize, lineHeight: type.caption.lineHeight, color: color.text3 },
  warning: { fontSize: type.caption.fontSize, lineHeight: type.caption.lineHeight, color: color.warningText },
  error: { fontSize: type.caption.fontSize, lineHeight: type.caption.lineHeight, color: color.danger },
  loading: { minHeight: 44, justifyContent: "center", alignItems: "flex-start" },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[3],
    minHeight: 52,
    paddingHorizontal: space[3],
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.line,
    backgroundColor: color.fill.inset,
  },
  rowText: { flex: 1, minWidth: 0, gap: 2 },
  linkButton: { minHeight: 44, justifyContent: "center", alignSelf: "flex-start" },
  link: { fontSize: type.caption.fontSize, color: color.text1, fontWeight: "600" },
});
