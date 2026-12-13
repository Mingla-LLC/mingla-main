/**
 * #4764 N2 — "Choose people". Nothing is ticked on open. Select all ticks the
 * visible reachable rows (only the search results while searching). Contacts
 * with no phone and no email are greyed and skipped.
 */
import React, { useMemo, useState } from "react";
import { FlatList, Pressable, StyleSheet, Text, TextInput, View } from "react-native";

import { Button } from "../../components/ui/Button";
import { radius, space } from "../../constants/designSystem";
import { useHostTheme } from "../../hooks/useHostTheme";
import {
  ADD_PERSON,
  ADD_TO_CONTACTS_ONLY,
  CANCEL,
  CHOOSE_MORE_CONTACTS,
  CLEAR_ALL,
  LIMITED_BANNER,
  NO_CONTACTS,
  OFFLINE_LINE,
  PICK_AT_LEAST_ONE,
  PICKER_SEARCH_PLACEHOLDER,
  PICKER_TITLE,
  skippedNote,
} from "./phoneContactsCopy";
import {
  allVisibleSelected,
  filterContacts,
  isReachable,
  primaryDisabled,
  primaryLabel,
  selectAllRowLabel,
  selectAllVisible,
  showContactsOnlyLink,
  skippedCount,
  toggleContact,
  type PickerMode,
} from "./phoneContactsPickerModel";
import type { PhoneContact } from "./phoneContactsTypes";

export type PhoneContactsPickerProps = {
  contacts: PhoneContact[];
  mode: PickerMode;
  hasEvent: boolean;
  limited: boolean;
  online: boolean;
  onCancel: () => void;
  onChooseMore: () => void;
  /** textNow=false: "Add to my contacts only" (or book mode). */
  onSubmit: (picked: PhoneContact[], textNow: boolean) => void;
  onAddPerson?: () => void;
};

export function PhoneContactsPicker(props: PhoneContactsPickerProps): React.ReactElement {
  const t = useHostTheme();
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const visible = useMemo(() => filterContacts(props.contacts, query), [props.contacts, query]);
  const skipped = useMemo(() => skippedCount(props.contacts), [props.contacts]);
  const count = selected.size;
  const allOn = allVisibleSelected(selected, visible);
  const textMode = !(props.mode === "book" && !props.hasEvent);
  const picked = (): PhoneContact[] => props.contacts.filter((c) => selected.has(c.id));

  const empty = props.contacts.length === 0;

  return (
    <View style={[s.root, { backgroundColor: t.canvas }]} testID="phone-contacts-picker">
      <View style={s.header}>
        <Text style={[s.title, { color: t.text1 }]}>{PICKER_TITLE}</Text>
        <Pressable onPress={props.onCancel} accessibilityRole="button" accessibilityLabel={CANCEL} testID="phone-contacts-cancel">
          <Text style={{ color: t.text2, fontSize: 15 }}>{CANCEL}</Text>
        </Pressable>
      </View>
      {props.limited ? (
        <View style={[s.banner, { borderColor: t.line }]} testID="phone-contacts-limited">
          <Text style={{ color: t.text2, fontSize: 13 }}>{LIMITED_BANNER}</Text>
          <Pressable onPress={props.onChooseMore} accessibilityRole="button" accessibilityLabel={CHOOSE_MORE_CONTACTS} testID="phone-contacts-choose-more">
            <Text style={[s.link, { color: t.text1 }]}>{CHOOSE_MORE_CONTACTS}</Text>
          </Pressable>
        </View>
      ) : null}
      {empty ? (
        <View style={s.empty} testID="phone-contacts-empty">
          <Text style={{ color: t.text2, fontSize: 15 }}>{NO_CONTACTS}</Text>
          {props.onAddPerson ? <Button label={ADD_PERSON} variant="secondary" onPress={props.onAddPerson} /> : null}
        </View>
      ) : (
        <>
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder={PICKER_SEARCH_PLACEHOLDER}
            placeholderTextColor={t.text3}
            style={[s.search, { color: t.text1, backgroundColor: t.field, borderColor: t.fieldBorder }]}
            autoCorrect={false}
            autoCapitalize="none"
            testID="phone-contacts-search"
          />
          <View style={s.selectRow}>
            <Pressable
              onPress={() => setSelected(allOn ? new Set() : selectAllVisible(selected, visible))}
              accessibilityRole="checkbox"
              accessibilityLabel={selectAllRowLabel(visible, query)}
              accessibilityState={{ checked: allOn }}
              testID="phone-contacts-select-all"
            >
              <Text style={[s.rowName, { color: t.text1 }]}>{selectAllRowLabel(visible, query)}</Text>
            </Pressable>
            {count > 0 ? (
              <Pressable onPress={() => setSelected(new Set())} accessibilityRole="button" accessibilityLabel={CLEAR_ALL} testID="phone-contacts-clear-all">
                <Text style={{ color: t.text2, fontSize: 15 }}>{CLEAR_ALL}</Text>
              </Pressable>
            ) : null}
          </View>
          {skipped > 0 ? <Text style={[s.note, { color: t.text3 }]}>{skippedNote(skipped)}</Text> : null}
          <FlatList
            data={visible}
            keyExtractor={(c) => c.id}
            keyboardShouldPersistTaps="handled"
            renderItem={({ item }) => {
              const ok = isReachable(item);
              const on = selected.has(item.id);
              return (
                <Pressable
                  disabled={!ok}
                  onPress={() => setSelected(toggleContact(selected, item))}
                  accessibilityRole="checkbox"
                  accessibilityLabel={item.name || item.phones[0] || item.emails[0] || "—"}
                  accessibilityState={{ checked: on, disabled: !ok }}
                  style={[s.row, { borderColor: t.line, opacity: ok ? 1 : 0.4 }]}
                  testID={`phone-contact-${item.id}`}
                >
                  <View style={s.rowMain}>
                    <Text style={[s.rowName, { color: t.text1 }]} numberOfLines={1}>{item.name || item.phones[0] || item.emails[0] || "—"}</Text>
                    <Text style={{ color: t.text2, fontSize: 13 }} numberOfLines={1}>{item.phones[0] ?? item.emails[0] ?? ""}</Text>
                  </View>
                  <View style={[s.tick, { borderColor: on ? t.text1 : t.fieldBorder, backgroundColor: on ? t.text1 : "transparent" }]}>
                    {on ? <Text style={{ color: t.canvas, fontSize: 12 }}>✓</Text> : null}
                  </View>
                </Pressable>
              );
            }}
          />
        </>
      )}
      <View style={s.footer}>
        {!props.online ? <Text style={[s.note, { color: t.errorText }]}>{OFFLINE_LINE}</Text> : null}
        {count === 0 && !empty ? <Text style={[s.note, { color: t.text3 }]}>{PICK_AT_LEAST_ONE}</Text> : null}
        <Button
          label={primaryLabel(props.mode, props.hasEvent, count)}
          onPress={() => props.onSubmit(picked(), textMode)}
          disabled={primaryDisabled(count, props.online)}
          fullWidth
          testID="phone-contacts-primary"
        />
        {showContactsOnlyLink(props.mode, props.hasEvent, count) ? (
          <Pressable onPress={() => props.onSubmit(picked(), false)} disabled={!props.online} accessibilityRole="button" accessibilityLabel={ADD_TO_CONTACTS_ONLY} testID="phone-contacts-only">
            <Text style={[s.link, { color: t.text1, textAlign: "center" }]}>{ADD_TO_CONTACTS_ONLY}</Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, paddingHorizontal: space[4], paddingTop: space[3] },
  header: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: space[3] },
  title: { fontSize: 20, fontWeight: "600" },
  banner: { borderWidth: 1, borderRadius: radius.md, padding: space[3], gap: space[2], marginBottom: space[3] },
  search: { borderWidth: 1, borderRadius: radius.md, paddingHorizontal: space[3], minHeight: 44, fontSize: 15 },
  selectRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", minHeight: 48 },
  row: { flexDirection: "row", alignItems: "center", minHeight: 56, borderBottomWidth: StyleSheet.hairlineWidth, gap: space[3] },
  rowMain: { flex: 1 },
  rowName: { fontSize: 15, fontWeight: "500" },
  tick: { width: 22, height: 22, borderRadius: 11, borderWidth: 1.5, alignItems: "center", justifyContent: "center" },
  note: { fontSize: 13, lineHeight: 18 },
  link: { fontSize: 15, textDecorationLine: "underline", paddingVertical: space[2] },
  empty: { flex: 1, alignItems: "center", justifyContent: "center", gap: space[3] },
  footer: { gap: space[2], paddingVertical: space[3] },
});
