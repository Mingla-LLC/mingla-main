/**
 * #4514 wave 4 — the guest list's "Ask guests to answer" row (§4.7), under the
 * header, for event, experience and trip guest lists. It shows only when the
 * page has a live form; the guest list itself is event manager and up, the
 * same rank Ask needs (C5), and the edge checks again. Loaded through the lazy
 * forms owner only.
 */

import React, { useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import { color, space, type } from "../../constants/designSystem";
import { useRosterAnswers } from "../../hooks/useBrandForms";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { FORM_REQUEST_COPY as COPY } from "./brandFormsCopy";
import { FormRequestSheet } from "./FormRequestSheet";
import { useFormsToast } from "./useFormsToast";

export const GuestFormRequestRow: React.FC<{ eventId: string; eventTitle?: string | null }> = ({ eventId, eventTitle }) => {
  const answers = useRosterAnswers(eventId);
  const [open, setOpen] = useState(false);
  const { show, toast } = useFormsToast();
  const index = answers.data;
  if (index === undefined || index === null || index.page.form.status !== "live") return toast;
  // #4931 SC-6: one 60pt row. a = answers read, n = a + guests who have not answered; "a+" when the read was capped.
  const answered = index.page.total;
  const askedOf = answered + index.notAnswered.size;
  const countLine = index.truncated ? `${answered}+ answered` : `${answered} of ${askedOf} answered`;
  return (
    <View style={styles.row} testID="guest-form-request-row">
      <View style={styles.tile}><Icon name="template" size={18} color={color.text2} /></View>
      <View style={styles.text}>
        <Text style={styles.title} numberOfLines={1} ellipsizeMode="tail">{index.formName}</Text>
        <Text style={styles.line} numberOfLines={1} testID="guest-form-request-count">{countLine}</Text>
      </View>
      <Button label="Ask" accessibilityLabel={COPY.askTitle} variant="secondary" size="sm" onPress={() => setOpen(true)} testID="guest-form-request-open" />
      {open ? (
        <FormRequestSheet
          visible
          onClose={() => setOpen(false)}
          formId={index.page.form.id}
          eventId={eventId}
          mode="ask"
          eventTitle={eventTitle ?? null}
          notify={show}
        />
      ) : null}
      {toast}
    </View>
  );
};

const styles = StyleSheet.create({
  row: { minHeight: 60, flexDirection: "row", alignItems: "center", gap: space[3], paddingHorizontal: space[4], paddingVertical: space[2] },
  tile: { width: 36, height: 36, borderRadius: 10, alignItems: "center", justifyContent: "center", backgroundColor: color.fill.tile },
  text: { flex: 1, minWidth: 0, gap: 2 },
  title: { fontSize: 15, lineHeight: 20, fontWeight: "600", color: color.text1 },
  line: { ...type.caption, color: color.text3 },
});

export default GuestFormRequestRow;
