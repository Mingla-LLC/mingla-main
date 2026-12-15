/**
 * ORCH-0821 — ToolEditForm
 * Inline form expansion for ToolProposalCard.
 *
 * #4599 P9 — the event and RSVP editor (design section 2): name, a day and a
 * start and end time on the event's own clock ("Lagos time"), the place, and
 * who can find it in the event screens' words. The stored args are read into
 * that model once and written back only on "Save changes" (ariEventEditModel).
 * The form never shows "ISO", a UTC value, a value ending in Z or a zone id.
 *
 * Every edit form ends with the same footer: "Discard" brings back Ari's
 * version, "Save changes" keeps the edits and closes the form. The card then
 * confirms exactly what it shows.
 */

import React, { useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";

import { ariThread, color, radius, space, type } from "../../constants/designSystem";
import { DateField } from "../ui/DateField";
import { TimeField } from "../ui/TimeField";
import {
  applyEventDraft,
  ARI_VISIBILITY_ORDER,
  ARI_VISIBILITY_WORDS,
  type AriEventDraft,
  eventZone,
  eventZoneWords,
  hasSingleDate,
  isAriEventTool,
  readEventDraft,
} from "./ariEventEditModel";
import { ariCardTokens, useAriTheme } from "./ariTheme";

export interface ToolEditFormProps {
  toolName: string;
  args: Record<string, unknown>;
  onChange: (next: Record<string, unknown>) => void;
  /** "Save changes": keep these args and close the form. */
  onSave?: (next: Record<string, unknown>) => void;
  /** "Discard": bring back Ari's version and close the form. */
  onDiscard?: () => void;
}

const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"] as const;

export function isToolProposalEditable(
  toolName: string,
  args: Record<string, unknown>,
): boolean {
  return toolName === "create_brand" ||
    toolName === "update_brand" ||
    isAriEventTool(toolName) ||
    toolName === "manage_brand_hours" ||
    (toolName === "manage_brand_discovery_currency" &&
      args.action === "set_provisional_currency");
}

/** The one footer of every edit form: Discard on the left, Save changes on the right. */
const EditFooter: React.FC<{ onDiscard?: () => void; onSave: () => void }> = ({
  onDiscard,
  onSave,
}) => {
  const theme = useAriTheme();
  return (
    <View style={styles.footer}>
      <Pressable
        onPress={onDiscard}
        hitSlop={ariCardTokens.buttonHitSlop}
        style={({ pressed }) => [styles.linkBtn, pressed && styles.pressed]}
        accessibilityRole="button"
        accessibilityLabel="Discard changes"
        testID="ari-edit-discard"
      >
        <Text style={[styles.linkText, { color: theme.text2 }]} numberOfLines={1}>
          Discard
        </Text>
      </Pressable>
      <View style={styles.spacer} />
      <Pressable
        onPress={onSave}
        hitSlop={ariCardTokens.buttonHitSlop}
        style={({ pressed }) => [
          styles.saveBtn,
          { backgroundColor: theme.primaryFill },
          pressed && styles.pressed,
        ]}
        accessibilityRole="button"
        accessibilityLabel="Save changes"
        testID="ari-edit-save"
      >
        <Text style={[styles.saveText, { color: theme.onPrimary }]} numberOfLines={1}>
          Save changes
        </Text>
      </Pressable>
    </View>
  );
};

/** #4599 P9 — the event / RSVP editor. Holds the host's draft until Save. */
const EventEditForm: React.FC<ToolEditFormProps> = ({ toolName, args, onSave, onDiscard }) => {
  const theme = useAriTheme();
  const initial = useMemo(() => readEventDraft(toolName, args), [toolName, args]);
  const [draft, setDraft] = useState<AriEventDraft>(initial);
  const set = (patch: Partial<AriEventDraft>): void => setDraft((prev) => ({ ...prev, ...patch }));
  const zone = eventZone(args);
  const fieldBox = { borderColor: theme.lineStrong, color: theme.text1 };
  return (
    <View style={styles.form} testID="ari-event-edit-form">
      <Text style={[styles.edLabel, { color: theme.text2 }]}>Name</Text>
      <TextInput
        value={draft.title}
        onChangeText={(title) => set({ title })}
        placeholder="Event name"
        placeholderTextColor={theme.text3}
        style={[styles.box, fieldBox]}
        accessibilityLabel="Event name"
        testID="ari-edit-title"
      />
      {hasSingleDate(toolName, args) ? (
        <>
          <Text style={[styles.edLabel, { color: theme.text2 }]} numberOfLines={1}>
            {`Date and time · ${eventZoneWords(args)}`}
          </Text>
          <View style={styles.whenRow}>
            <View style={styles.whenDate}>
              <DateField
                label=""
                value={draft.date}
                onChangeValue={(date) => set({ date })}
                accessibilityLabel="Event date"
                placeholder="Choose a day"
                timeZone={zone}
                testID="ari-edit-date"
              />
            </View>
            <View style={styles.whenTime}>
              <TimeField
                label=""
                value={draft.start}
                onChangeValue={(start) => set({ start })}
                accessibilityLabel="Start time"
                placeholder="Starts"
                testID="ari-edit-start"
              />
            </View>
            <View style={styles.whenTime}>
              <TimeField
                label=""
                value={draft.end}
                onChangeValue={(end) => set({ end })}
                accessibilityLabel="End time"
                placeholder="Ends"
                testID="ari-edit-end"
              />
            </View>
          </View>
        </>
      ) : null}
      <Text style={[styles.edLabel, { color: theme.text2 }]}>Where</Text>
      <TextInput
        value={draft.place}
        onChangeText={(place) => set({ place })}
        placeholder="Venue or address"
        placeholderTextColor={theme.text3}
        style={[styles.box, fieldBox]}
        accessibilityLabel="Where"
        testID="ari-edit-place"
      />
      <Text style={[styles.edLabel, { color: theme.text2 }]}>Who can find it</Text>
      <View
        style={[styles.seg, { borderColor: theme.lineStrong }]}
        accessibilityRole="radiogroup"
        accessibilityLabel="Who can find it"
      >
        {ARI_VISIBILITY_ORDER.map((value, index) => {
          const on = draft.visibility === value;
          return (
            <Pressable
              key={value}
              onPress={() => set({ visibility: value })}
              style={({ pressed }) => [
                styles.segItem,
                index > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.line },
                on && { backgroundColor: theme.primaryFill },
                pressed && styles.pressed,
              ]}
              accessibilityRole="radio"
              accessibilityState={{ checked: on }}
              accessibilityLabel={ARI_VISIBILITY_WORDS[value]}
              testID={`ari-edit-visibility-${value}`}
            >
              <Text
                style={[
                  styles.segText,
                  { color: on ? theme.onPrimary : theme.text2 },
                  on && styles.segTextOn,
                ]}
                numberOfLines={1}
              >
                {ARI_VISIBILITY_WORDS[value]}
              </Text>
            </Pressable>
          );
        })}
      </View>
      <EditFooter
        onDiscard={onDiscard}
        onSave={() => onSave?.(applyEventDraft(toolName, args, initial, draft))}
      />
    </View>
  );
};

export const ToolEditForm: React.FC<ToolEditFormProps> = (props) => {
  const { toolName, args, onChange, onSave, onDiscard } = props;
  if (isAriEventTool(toolName)) return <EventEditForm {...props} />;
  const footer = <EditFooter onDiscard={onDiscard} onSave={() => onSave?.(args)} />;
  return <LegacyEditForm toolName={toolName} args={args} onChange={onChange} footer={footer} />;
};

/** The brand, hours and currency forms: they edit the args as the host types. */
const LegacyEditForm: React.FC<{
  toolName: string;
  args: Record<string, unknown>;
  onChange: (next: Record<string, unknown>) => void;
  footer: React.ReactElement;
}> = ({ toolName, args, onChange, footer }) => {
  const setField = (key: string, value: string): void => {
    onChange({ ...args, [key]: value });
  };

  const setHourField = (
    weekday: number,
    key: "open_time" | "close_time" | "is_closed",
    value: string | boolean | null,
  ): void => {
    if (!Array.isArray(args.hours)) return;
    const hours = args.hours.map((raw) => {
      if (typeof raw !== "object" || raw === null) return raw;
      const row = raw as Record<string, unknown>;
      if (row.weekday !== weekday) return row;
      if (key === "is_closed") {
        const isClosed = value === true;
        return {
          ...row,
          is_closed: isClosed,
          open_time: isClosed
            ? row.open_time ?? null
            : typeof row.open_time === "string" ? row.open_time : "",
          close_time: isClosed
            ? row.close_time ?? null
            : typeof row.close_time === "string" ? row.close_time : "",
        };
      }
      return { ...row, [key]: value };
    });
    onChange({ ...args, hours });
  };

  if (toolName === "create_brand" || toolName === "update_brand") {
    return (
      <View style={styles.form}>
        <Field
          label="Name"
          value={String(args.name ?? "")}
          onChangeText={(v) => setField("name", v)}
          accessibilityLabel="Edit brand name"
        />
        <Field
          label="Description"
          value={String(args.description ?? "")}
          onChangeText={(v) => setField("description", v)}
          multiline
          accessibilityLabel="Edit brand description"
        />
        <Field
          label="Contact email"
          value={String(args.contact_email ?? "")}
          onChangeText={(v) => setField("contact_email", v)}
          accessibilityLabel="Edit brand contact email"
        />
        {footer}
      </View>
    );
  }

  if (toolName === "manage_brand_hours") {
    const hours = Array.isArray(args.hours)
      ? args.hours.filter((raw): raw is Record<string, unknown> =>
        typeof raw === "object" && raw !== null && Number.isInteger(raw.weekday)
      )
      : [];
    if (hours.length !== 7) {
      return (
        <View>
          <Text style={styles.note} accessibilityRole="alert">
            This schedule is incomplete. Cancel it and ask Ari to prepare all seven days again.
          </Text>
          {footer}
        </View>
      );
    }
    return (
      <View style={styles.form}>
        {hours
          .slice()
          .sort((a, b) => Number(a.weekday) - Number(b.weekday))
          .map((row) => {
            const weekday = Number(row.weekday);
            const isClosed = row.is_closed === true;
            return (
              <View key={weekday} style={styles.hourRow}>
                <View style={styles.hourHeader}>
                  <Text style={styles.hourDay}>{WEEKDAYS[weekday] ?? `Day ${weekday}`}</Text>
                  <Pressable
                    onPress={() => setHourField(weekday, "is_closed", !isClosed)}
                    accessibilityRole="switch"
                    accessibilityState={{ checked: isClosed }}
                    accessibilityLabel={`${WEEKDAYS[weekday] ?? `Day ${weekday}`} closed`}
                    style={({ pressed }) => [styles.closedToggle, pressed && styles.closedTogglePressed]}
                  >
                    <Text style={styles.closedToggleText}>{isClosed ? "Closed" : "Open"}</Text>
                  </Pressable>
                </View>
                {!isClosed ? (
                  <View style={styles.hourTimes}>
                    <View style={styles.hourTimeField}>
                      <Field
                        label="Opens"
                        value={typeof row.open_time === "string" ? row.open_time : ""}
                        onChangeText={(value) => setHourField(weekday, "open_time", value)}
                        placeholder="09:00"
                        accessibilityLabel={`${WEEKDAYS[weekday] ?? `Day ${weekday}`} opening time`}
                      />
                    </View>
                    <View style={styles.hourTimeField}>
                      <Field
                        label="Closes"
                        value={typeof row.close_time === "string" ? row.close_time : ""}
                        onChangeText={(value) => setHourField(weekday, "close_time", value)}
                        placeholder="17:00"
                        accessibilityLabel={`${WEEKDAYS[weekday] ?? `Day ${weekday}`} closing time`}
                      />
                    </View>
                  </View>
                ) : null}
              </View>
            );
          })}
        {footer}
      </View>
    );
  }

  if (
    toolName === "manage_brand_discovery_currency" &&
    args.action === "set_provisional_currency"
  ) {
    return (
      <View style={styles.form}>
        <Field
          label="Currency code"
          value={String(args.currency_code ?? "")}
          onChangeText={(value) => setField("currency_code", value.toUpperCase())}
          placeholder="USD"
          accessibilityLabel="Edit discovery currency code"
        />
        <Text style={styles.note}>
          Ari keeps the settings this change was based on, so it cannot overwrite a newer change.
        </Text>
        {footer}
      </View>
    );
  }

  return (
    <View>
      <Text style={styles.note}>No editable fields for this action.</Text>
      {footer}
    </View>
  );
};

interface FieldProps {
  label: string;
  value: string;
  onChangeText: (v: string) => void;
  placeholder?: string;
  multiline?: boolean;
  accessibilityLabel: string;
}

const Field: React.FC<FieldProps> = ({
  label,
  value,
  onChangeText,
  placeholder,
  multiline,
  accessibilityLabel,
}) => (
  <View style={styles.fieldRow}>
    <Text style={styles.label}>{label}</Text>
    <TextInput
      value={value}
      onChangeText={onChangeText}
      placeholder={placeholder}
      placeholderTextColor={color.text3}
      multiline={multiline}
      style={[styles.input, multiline && styles.inputMulti]}
      accessibilityLabel={accessibilityLabel}
    />
  </View>
);

const styles = StyleSheet.create({
  form: {
    marginTop: space[4],
    gap: space[4],
  },
  fieldRow: {
    gap: 4,
  },
  label: {
    fontSize: type.caption.fontSize,
    fontWeight: type.caption.fontWeight,
    color: color.text3,
    letterSpacing: type.caption.letterSpacing,
  },
  input: {
    // ORCH-1101: 13pt density (was body 16) to match the proposal-card field
    // values; hairline underline + a11y labels preserved verbatim.
    fontSize: 13,
    lineHeight: 17,
    color: color.text1,
    paddingVertical: ariThread.inputPadV, // 6 (was 8)
    borderBottomWidth: 1,
    borderBottomColor: color.fill.pager,
  },
  inputMulti: {
    minHeight: 60,
    textAlignVertical: "top",
  },
  hourRow: {
    gap: space[2],
    paddingBottom: space[2],
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: color.fill.pager,
  },
  hourHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  hourDay: {
    fontSize: type.small.fontSize,
    fontWeight: "600",
    color: color.text1,
  },
  hourTimes: {
    flexDirection: "row",
    gap: space[4],
  },
  hourTimeField: {
    flex: 1,
  },
  closedToggle: {
    minHeight: 44,
    minWidth: 64,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: color.fill.pager,
    borderRadius: 12,
    paddingHorizontal: space[2],
  },
  closedTogglePressed: {
    opacity: 0.72,
  },
  closedToggleText: {
    fontSize: type.caption.fontSize,
    color: color.text2,
  },
  note: {
    marginTop: space[4],
    fontSize: type.small.fontSize,
    color: color.text3,
  },
  // #4599 P9 — the event editor (design section 2): labels 11 semibold,
  // boxed fields radius 10 (radius.xs + 2 is not a token, so radius.xs),
  // one-line choices, and the Discard / Save changes footer.
  edLabel: {
    marginTop: space[2],
    marginBottom: space[1],
    fontSize: 11,
    lineHeight: 14,
    fontWeight: "600",
    letterSpacing: 0.2,
  },
  box: {
    minHeight: 40,
    borderWidth: 1,
    borderRadius: radius.xs,
    paddingHorizontal: 10,
    paddingVertical: space[2],
    fontSize: 13,
    lineHeight: 17,
  },
  whenRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
  },
  whenDate: { flexGrow: 1.4, flexBasis: 140, minWidth: 0 },
  whenTime: { flexGrow: 1, flexBasis: 96, minWidth: 0 },
  seg: {
    borderWidth: 1,
    borderRadius: radius.xs,
    overflow: "hidden",
  },
  segItem: {
    minHeight: 40,
    justifyContent: "center",
    paddingHorizontal: 12,
  },
  segText: { fontSize: 13, lineHeight: 17 },
  segTextOn: { fontWeight: "600" },
  footer: {
    marginTop: space[3],
    flexDirection: "row",
    alignItems: "center",
    gap: space[2],
  },
  spacer: { flex: 1 },
  linkBtn: {
    height: ariCardTokens.buttonHeight,
    justifyContent: "center",
    paddingHorizontal: space[1],
  },
  linkText: { fontSize: 13, fontWeight: "600" },
  saveBtn: {
    height: ariCardTokens.buttonHeight,
    borderRadius: radius.full,
    paddingHorizontal: 14,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  saveText: { fontSize: 13, fontWeight: "700" },
  pressed: { opacity: 0.85 },
});

export default ToolEditForm;
