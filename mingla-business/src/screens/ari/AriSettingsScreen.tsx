/**
 * ORCH-0821 — AriSettingsScreen
 * Memory transparency + privacy controls. Three sections:
 *   - Mode (locked to Co-pilot in MVP)
 *   - What Ari knows (profile fields with edit/forget)
 *   - Privacy (delete all data + AI disclosure note)
 */

import React, { useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { showAlert } from "../../components/ui/showAlert";
// ORCH-0892-B v2: ScrollView via SmartScrollView wrapper. Per SPEC §7.F.
import { ScrollView } from "../../wrappers/SmartScrollView";
import { useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import {
  ariPalette,
  color,
  radius,
  space,
  type,
} from "../../constants/designSystem";
import { useAriPreferences } from "../../hooks/useAriPreferences";
import { useAriKnowledge } from "../../hooks/useAriKnowledge";
import { useCurrentBrand } from "../../hooks/useCurrentBrand";
import { ConfirmDialog } from "../../components/ui/ConfirmDialog";
import { DesktopColumns } from "../../components/ui/DesktopCanvas";
import { useResponsiveLayout } from "../../hooks/useResponsiveLayout";
import { Icon } from "../../components/ui/Icon";
// #4420 round 3 item 12: a time zone is never shown as a slug
// ("America/New_York"); the shared picker shows "Eastern Time (New York) ·
// GMT-5" and still saves the IANA zone.
import { BrandEditTimezoneField } from "../../components/brand/BrandEditTimezoneField";
import type {
  AriAgentJob,
  AriMemoryKind,
  AriMemoryNote,
} from "../../services/ariKnowledgeService";
import { describeUserFacingError } from "../../utils/paidPublishGuards";

// #3355 Wave D: the kinds Ari's remember_note uses (older notes may still be
// business_fact or workflow and keep their own label).
const MEMORY_KINDS: AriMemoryKind[] = ["preference", "fact", "correction"];

function jobErrorCopy(code: string): string {
  if (code === "PERMISSION_DENIED") {
    return "You do not currently have permission to complete this step.";
  }
  if (code === "UNAUTHENTICATED") {
    return "Your session needs to be refreshed.";
  }
  if (code === "TOOL_TIMEOUT") {
    return "This step took too long to finish. It is safe to try again.";
  }
  return "This step needs attention before it can continue.";
}

function labelForMemoryKind(kind: AriMemoryKind): string {
  return kind.replace("_", " ").replace(/^./, (value) => value.toUpperCase());
}

/**
 * #3355 Wave D (D1) — who can see a note, and what the caller can do with it.
 * A brand note is shared with the brand's team; only its author edits it, and
 * the author or a brand admin can forget it. Older rows without the fields
 * are the caller's own.
 */
export function memoryNoteAccess(note: AriMemoryNote): {
  whoSees: string;
  canEdit: boolean;
  canForget: boolean;
} {
  const mine = note.mine !== false;
  return {
    whoSees: note.scope === "brand"
      ? mine ? "Shared with your team" : "Shared by a teammate"
      : note.brand_id
      ? "Only you · this brand"
      : "Only you · all brands",
    canEdit: mine,
    canForget: note.can_forget ?? mine,
  };
}

function labelForJobStatus(status: AriAgentJob["status"]): string {
  return status.replace("_", " ").replace(/^./, (value) => value.toUpperCase());
}

export const AriSettingsScreen: React.FC = () => {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const prefs = useAriPreferences();
  const currentBrand = useCurrentBrand();
  const knowledge = useAriKnowledge(currentBrand?.id ?? null);
  const { isWideDesktop } = useResponsiveLayout();
  const [displayName, setDisplayName] = useState(
    prefs.profile?.display_name ?? "",
  );
  const [timezone, setTimezone] = useState(
    prefs.profile?.preferred_timezone ?? "",
  );
  const [memoryKind, setMemoryKind] = useState<AriMemoryKind>("preference");
  const [memoryDraft, setMemoryDraft] = useState("");
  const [forgetTarget, setForgetTarget] = useState<AriMemoryNote | null>(null);
  const [forgetBusy, setForgetBusy] = useState(false);
  const [forgetError, setForgetError] = useState<string | null>(null);
  const [editingMemoryId, setEditingMemoryId] = useState<string | null>(null);

  React.useEffect(() => {
    if (prefs.profile) {
      setDisplayName(prefs.profile.display_name ?? "");
      setTimezone(prefs.profile.preferred_timezone ?? "");
    }
  }, [prefs.profile]);

  const handleSave = async (): Promise<void> => {
    try {
      await prefs.update({
        display_name: displayName.trim() || null,
        preferred_timezone: timezone.trim() || null,
      });
      showAlert("Saved", "Your preferences are updated.", undefined, { kind: "success" });
    } catch (err) {
      showAlert(
        "Couldn't save",
        describeUserFacingError(err, { screen: "ari_settings_screen", fallback: "Unknown error" }),
      );
    }
  };

  const handleDeleteAll = (): void => {
    showAlert(
      "Delete all Ari data?",
      "This permanently removes every conversation, fact, and preference Ari has stored for you. This cannot be undone.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete everything",
          style: "destructive",
          onPress: async () => {
            try {
              await prefs.deleteAll();
              showAlert(
                "Deleted",
                "All Ari data for your account has been removed.",
                undefined,
                { kind: "success" },
              );
              router.back();
            } catch (err) {
              showAlert(
                "Couldn't delete",
                describeUserFacingError(err, { screen: "ari_settings_screen", fallback: "Unknown error" }),
              );
            }
          },
        },
      ],
    );
  };

  const resetMemoryComposer = (): void => {
    setEditingMemoryId(null);
    setMemoryKind("preference");
    setMemoryDraft("");
  };

  const handleSaveMemory = async (): Promise<void> => {
    const content = memoryDraft.trim();
    if (!content) return;
    try {
      if (editingMemoryId) {
        await knowledge.updateMemory({
          noteId: editingMemoryId,
          kind: memoryKind,
          content,
        });
      } else {
        await knowledge.saveMemory({ kind: memoryKind, content });
      }
      resetMemoryComposer();
    } catch (err) {
      showAlert(
        "Couldn't save memory",
        describeUserFacingError(err, { screen: "ari_settings_screen", fallback: "Unknown error" }),
      );
    }
  };

  const beginMemoryEdit = (note: AriMemoryNote): void => {
    setEditingMemoryId(note.id);
    setMemoryKind(note.kind);
    setMemoryDraft(note.content);
  };

  // #3355 rework 3 (R3-6): Alert.alert's buttons do nothing on Host web
  // (react-native-web), so Delete was a dead tap there. The app's own
  // cross-platform ConfirmDialog asks on every surface.
  const handleForgetMemory = (note: AriMemoryNote): void => {
    setForgetError(null);
    setForgetTarget(note);
  };

  const confirmForgetMemory = async (): Promise<void> => {
    const note = forgetTarget;
    if (!note) return;
    setForgetBusy(true);
    setForgetError(null);
    try {
      await knowledge.forgetMemory(note.id);
      if (editingMemoryId === note.id) resetMemoryComposer();
      setForgetTarget(null);
    } catch (err) {
      setForgetError(
        describeUserFacingError(err, {
          screen: "ari_settings_screen",
          fallback: "Couldn't delete the note. Try again.",
        }),
      );
    } finally {
      setForgetBusy(false);
    }
  };

  const handleJobControl = async (
    job: AriAgentJob,
    action: "pause" | "resume" | "cancel",
  ): Promise<void> => {
    try {
      await knowledge.controlJob({
        jobId: job.id,
        revision: job.revision,
        action,
      });
    } catch (err) {
      showAlert(
        "Couldn't update task",
        describeUserFacingError(err, { screen: "ari_settings_screen", fallback: "Unknown error" }),
      );
    }
  };

  const modeSection = (
        <Section title="Mode">
          <View style={styles.row}>
            <Text style={styles.rowLabel}>
              Co-pilot (always ask before writes)
            </Text>
            <Text style={styles.rowValue}>Active</Text>
          </View>
          <Text style={styles.hint}>
            Autopilot for reads is coming in a future update.
          </Text>
        </Section>
  );
  const knowsSection = (
        <Section title="What Ari knows about you">
          <FieldRow label="Display name">
            <TextInput
              value={displayName}
              onChangeText={setDisplayName}
              placeholder="Your name"
              placeholderTextColor={color.text3}
              style={styles.input}
              accessibilityLabel="Display name for Ari"
            />
          </FieldRow>
          <FieldRow label="Preferred timezone">
            <BrandEditTimezoneField
              value={timezone}
              onChange={setTimezone}
              testID="ari-settings-timezone"
            />
          </FieldRow>
          <Pressable
            onPress={handleSave}
            style={({ pressed }) => [styles.saveBtn, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel="Save preferences"
          >
            <Text style={styles.saveBtnText}>Save</Text>
          </Pressable>
        </Section>
  );
  const remembersSection = (
        <Section
          title={`What Ari remembers${currentBrand ? ` · ${currentBrand.displayName}` : ""}`}
        >
          <Text style={styles.about}>
            Ari keeps short notes when you correct it or tell it a preference,
            and uses them in later chats. Notes shared with the brand are seen
            by your team. Ari never keeps emails, phone numbers, card or bank
            details, passwords or ID numbers.
          </Text>
          <View style={styles.kindRow}>
            {MEMORY_KINDS.map((kind) => (
              <Pressable
                key={kind}
                onPress={() => setMemoryKind(kind)}
                style={({ pressed }) => [
                  styles.kindChip,
                  memoryKind === kind && styles.kindChipSelected,
                  pressed && styles.pressed,
                ]}
                accessibilityRole="button"
                accessibilityLabel={`Show ${labelForMemoryKind(kind)} memories`}
                accessibilityState={{ selected: memoryKind === kind }}
              >
                <Text
                  style={[
                    styles.kindChipText,
                    memoryKind === kind && styles.kindChipTextSelected,
                  ]}
                >
                  {labelForMemoryKind(kind)}
                </Text>
              </Pressable>
            ))}
          </View>
          <TextInput
            value={memoryDraft}
            onChangeText={setMemoryDraft}
            multiline
            maxLength={1200}
            placeholder="What should Ari remember?"
            placeholderTextColor={color.text3}
            style={styles.memoryInput}
            accessibilityLabel="Memory content"
          />
          <View style={styles.inlineActions}>
            {editingMemoryId ? (
              <Pressable
                onPress={resetMemoryComposer}
                style={styles.secondaryAction}
                accessibilityRole="button"
                accessibilityLabel="Cancel memory edit"
              >
                <Text style={styles.secondaryActionText}>Cancel edit</Text>
              </Pressable>
            ) : null}
            <Pressable
              onPress={handleSaveMemory}
              disabled={!memoryDraft.trim() || knowledge.isSaving}
              accessibilityRole="button"
              accessibilityLabel={
                editingMemoryId ? "Update Ari memory" : "Save Ari memory"
              }
              accessibilityState={{
                disabled: !memoryDraft.trim() || knowledge.isSaving,
              }}
              style={({ pressed }) => [
                styles.primaryAction,
                (!memoryDraft.trim() || knowledge.isSaving) && styles.disabled,
                pressed && styles.pressed,
              ]}
            >
              <Text style={styles.primaryActionText}>
                {editingMemoryId ? "Update memory" : "Remember this"}
              </Text>
            </Pressable>
          </View>
          {knowledge.isLoading ? (
            <ActivityIndicator color={ariPalette.flame} />
          ) : null}
          {!knowledge.isLoading && knowledge.memory.length === 0 ? (
            <Text style={styles.emptyText}>
              Ari has no saved memories for this scope yet.
            </Text>
          ) : null}
          {knowledge.memory.map((note) => {
            const access = memoryNoteAccess(note);
            return (
              <View key={note.id} style={styles.memoryCard}>
                <View style={styles.cardHeader}>
                  <Text style={styles.memoryKind}>
                    {labelForMemoryKind(note.kind)}
                  </Text>
                  <Text style={styles.cardMeta}>{access.whoSees}</Text>
                </View>
                <Text style={styles.memoryContent}>{note.content}</Text>
                {access.canEdit || access.canForget ? (
                  <View style={styles.inlineActions}>
                    {access.canEdit ? (
                      <Pressable
                        onPress={() => beginMemoryEdit(note)}
                        style={styles.textAction}
                        accessibilityRole="button"
                        accessibilityLabel={`Edit ${labelForMemoryKind(note.kind)} memory`}
                      >
                        <Text style={styles.textActionLabel}>Edit</Text>
                      </Pressable>
                    ) : null}
                    {access.canForget ? (
                      <Pressable
                        onPress={() => handleForgetMemory(note)}
                        style={styles.textAction}
                        accessibilityRole="button"
                        accessibilityLabel={`Delete ${labelForMemoryKind(note.kind)} memory`}
                      >
                        <Text style={styles.forgetLabel}>Delete</Text>
                      </Pressable>
                    ) : null}
                  </View>
                ) : null}
              </View>
            );
          })}
        </Section>
  );
  const tasksSection = (
        <Section title="Long-running tasks">
          <Text style={styles.about}>
            Ari keeps completed steps when you close the app. Pause, resume, or
            cancel any unfinished task without repeating finished work.
          </Text>
          {!knowledge.isLoading && knowledge.jobs.length === 0 ? (
            <Text style={styles.emptyText}>No saved Ari tasks yet.</Text>
          ) : null}
          {knowledge.jobs.map((job) => (
            <View key={job.id} style={styles.memoryCard}>
              <View style={styles.cardHeader}>
                <Text style={styles.jobTitle}>{job.goal_summary}</Text>
                <View style={styles.statusPill}>
                  <Text style={styles.statusText}>
                    {labelForJobStatus(job.status)}
                  </Text>
                </View>
              </View>
              <Text style={styles.cardMeta}>
                {job.completed_step_keys.length} completed ·{" "}
                {job.pending_step_keys.length} remaining
              </Text>
              {job.last_error_code ? (
                <Text style={styles.errorText}>
                  Needs attention: {jobErrorCopy(job.last_error_code)}
                </Text>
              ) : null}
              {!["completed", "cancelled"].includes(job.status) ? (
                <View style={styles.inlineActions}>
                  {job.status === "paused" ? (
                    <Pressable
                      onPress={() => handleJobControl(job, "resume")}
                      style={styles.primaryAction}
                      disabled={knowledge.isControllingJob}
                      accessibilityRole="button"
                      accessibilityLabel={`Resume ${job.goal_summary}`}
                      accessibilityState={{
                        disabled: knowledge.isControllingJob,
                      }}
                    >
                      <Text style={styles.primaryActionText}>Resume</Text>
                    </Pressable>
                  ) : (
                    <Pressable
                      onPress={() => handleJobControl(job, "pause")}
                      style={styles.secondaryAction}
                      disabled={knowledge.isControllingJob}
                      accessibilityRole="button"
                      accessibilityLabel={`Pause ${job.goal_summary}`}
                      accessibilityState={{
                        disabled: knowledge.isControllingJob,
                      }}
                    >
                      <Text style={styles.secondaryActionText}>Pause</Text>
                    </Pressable>
                  )}
                  <Pressable
                    onPress={() => handleJobControl(job, "cancel")}
                    style={styles.textAction}
                    disabled={knowledge.isControllingJob}
                    accessibilityRole="button"
                    accessibilityLabel={`Cancel ${job.goal_summary}`}
                    accessibilityState={{
                      disabled: knowledge.isControllingJob,
                    }}
                  >
                    <Text style={styles.forgetLabel}>Cancel task</Text>
                  </Pressable>
                </View>
              ) : null}
            </View>
          ))}
        </Section>
  );
  const privacySection = (
        <Section title="Privacy">
          <Pressable
            onPress={handleDeleteAll}
            style={({ pressed }) => [
              styles.destructiveBtn,
              pressed && styles.pressed,
            ]}
            accessibilityRole="button"
            accessibilityLabel="Delete all Ari data for my account"
          >
            <Text style={styles.destructiveText}>Delete all Ari data</Text>
          </Pressable>
        </Section>
  );
  const aboutSection = (
        <Section title="About">
          <Text style={styles.about}>
            {"Ari is powered by Mingla's AI. Your conversations are stored so "}
            {"Ari remembers context across visits. Ari is not a financial, legal, "}
            {"or tax advisor."}
          </Text>
        </Section>
  );
  const previewSection = (
        <>{__DEV__ ? (
          <Section title="Local preview">
            <Text style={styles.about}>
              Inspect every Ari response, research, recovery, and memory state
              with deterministic local data.
            </Text>
            <Pressable
              onPress={() => router.push("/auth/ari-renditions" as never)}
              style={({ pressed }) => [
                styles.previewBtn,
                pressed && styles.pressed,
              ]}
              accessibilityRole="button"
              accessibilityLabel="Open Ari rendition gallery"
            >
              <Text style={styles.previewBtnText}>Open 65-state gallery</Text>
            </Pressable>
          </Section>
        ) : null}</>
  );

  return (
    <View style={[styles.host, { paddingTop: insets.top }]}>
      <View style={styles.header}>
        <Pressable
          onPress={() => router.back()}
          style={({ pressed }) => [styles.backBtn, pressed && styles.pressed]}
          accessibilityRole="button"
          accessibilityLabel="Back to chat"
        >
          <Icon name="chevL" size={20} color={color.text2} />
          <Text style={styles.backText}>Back</Text>
        </Pressable>
        <Text style={styles.title} accessibilityRole="header">Ari Settings</Text>
        <View style={styles.headerSpacer} />
      </View>

      <ScrollView contentContainerStyle={styles.content}>
        {/* #4420 kit (ari-settings__form, web): desktop lays the cards in
            two columns; the phone keeps one column in the original order. */}
        {isWideDesktop ? (
          <DesktopColumns
            main={<View style={styles.column}>{modeSection}{remembersSection}{tasksSection}</View>}
            aside={<View style={styles.column}>{knowsSection}{privacySection}{aboutSection}{previewSection}</View>}
          />
        ) : (
          <>
            {modeSection}
            {knowsSection}
            {remembersSection}
            {tasksSection}
            {privacySection}
            {aboutSection}
            {previewSection}
          </>
        )}
      </ScrollView>
      <ConfirmDialog
        visible={forgetTarget !== null}
        onClose={() => {
          if (!forgetBusy) {
            setForgetTarget(null);
            setForgetError(null);
          }
        }}
        onConfirm={confirmForgetMemory}
        title="Delete this note?"
        description={forgetTarget?.scope === "brand"
          ? "Ari will stop using it in future conversations for everyone on the brand."
          : "Ari will stop using it in future conversations."}
        confirmLabel="Delete"
        cancelLabel="Keep"
        destructive
        confirmLoading={forgetBusy}
        closeDisabled={forgetBusy}
        errorMessage={forgetError}
        confirmTestID="ari-memory-delete-confirm"
        cancelTestID="ari-memory-delete-keep"
        testID="ari-memory-delete-dialog"
      />
    </View>
  );
};

const Section: React.FC<{ title: string; children: React.ReactNode }> = ({
  title,
  children,
}) => (
  <View style={styles.section}>
    <Text style={styles.sectionTitle}>{title.toUpperCase()}</Text>
    <View style={styles.sectionInner}>{children}</View>
  </View>
);

const FieldRow: React.FC<{ label: string; children: React.ReactNode }> = ({
  label,
  children,
}) => (
  <View style={styles.fieldRow}>
    <Text style={styles.fieldLabel}>{label}</Text>
    {children}
  </View>
);

const styles = StyleSheet.create({
  host: {
    flex: 1,
    backgroundColor: color.canvas,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: space[4],
    paddingVertical: space[2],
  },
  backBtn: {
    height: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: space[1],
    width: 88,
  },
  backText: {
    ...type.body,
    color: color.text2,
  },
  headerSpacer: { width: 88 },
  title: {
    ...type.h2,
    color: color.text1,
  },
  pressed: {
    opacity: 0.7,
  },
  // #4420: one centred settings column (T5) so desktop never stretches the
  // fields across the canvas; phone keeps the 16 gutter.
  content: {
    padding: space[4],
    gap: space[4],
    paddingBottom: space[9],
    width: "100%",
    maxWidth: 1120,
    alignSelf: "center",
  },
  column: { gap: space[4] },
  // #4420 kit (ari-settings__form): each section is one card with its label
  // inside, phone card radius, 20 inner padding.
  section: {
    backgroundColor: color.fill.tile,
    borderWidth: 1,
    borderColor: color.line,
    borderRadius: radius.xl,
    padding: space[5],
    gap: space[3],
  },
  sectionTitle: {
    ...type.label,
    color: color.text3,
  },
  sectionInner: {
    gap: space[4],
  },
  row: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    minHeight: 44,
  },
  rowLabel: {
    fontSize: type.body.fontSize,
    color: color.text1,
    flex: 1,
  },
  rowValue: {
    fontSize: type.small.fontSize,
    color: color.text3,
  },
  hint: {
    fontSize: type.small.fontSize,
    color: color.text3,
  },
  fieldRow: {
    gap: space[2],
  },
  fieldLabel: {
    ...type.small,
    color: color.text2,
  },
  input: {
    ...type.body,
    color: color.text1,
    paddingHorizontal: space[4],
    borderWidth: 1,
    borderColor: color.line,
    borderRadius: radius.md,
    backgroundColor: color.fill.input,
    minHeight: 52,
  },
  kindRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  kindChip: {
    minHeight: 36,
    paddingHorizontal: 12,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: color.line,
    justifyContent: "center",
    backgroundColor: color.canvas,
  },
  kindChipSelected: {
    backgroundColor: ariPalette.userBubble,
    borderColor: ariPalette.userBubble,
  },
  kindChipText: {
    fontSize: type.caption.fontSize,
    color: color.text2,
  },
  kindChipTextSelected: {
    color: color.ink,
    fontWeight: "700",
  },
  memoryInput: {
    minHeight: 96,
    padding: space[4],
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.line,
    color: color.text1,
    fontSize: type.body.fontSize,
    lineHeight: type.body.lineHeight,
    textAlignVertical: "top",
    backgroundColor: color.fill.input,
  },
  inlineActions: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: space[2],
  },
  primaryAction: {
    minHeight: 40,
    paddingHorizontal: space[4],
    borderRadius: radius.full,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: ariPalette.userBubble,
  },
  primaryActionText: {
    color: color.ink,
    fontSize: type.small.fontSize,
    fontWeight: "700",
  },
  secondaryAction: {
    minHeight: 40,
    paddingHorizontal: space[4],
    borderRadius: radius.full,
    borderWidth: 1,
    borderColor: color.line,
    alignItems: "center",
    justifyContent: "center",
  },
  secondaryActionText: {
    color: color.text1,
    fontSize: type.small.fontSize,
    fontWeight: "600",
  },
  disabled: {
    opacity: 0.45,
  },
  emptyText: {
    color: color.text3,
    fontSize: type.small.fontSize,
    lineHeight: type.small.lineHeight,
  },
  memoryCard: {
    gap: space[2],
    paddingTop: space[4],
    borderTopWidth: 1,
    borderTopColor: color.line,
  },
  cardHeader: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: space[2],
  },
  memoryKind: {
    color: color.text1,
    fontSize: type.small.fontSize,
    fontWeight: "700",
  },
  memoryContent: {
    color: color.text1,
    fontSize: type.body.fontSize,
    lineHeight: type.body.lineHeight,
  },
  cardMeta: {
    color: color.text3,
    fontSize: type.caption.fontSize,
  },
  textAction: {
    minHeight: 40,
    justifyContent: "center",
    paddingHorizontal: space[2],
  },
  textActionLabel: {
    color: color.text1,
    fontSize: type.small.fontSize,
    fontWeight: "600",
  },
  forgetLabel: {
    color: color.danger,
    fontSize: type.small.fontSize,
    fontWeight: "600",
  },
  jobTitle: {
    flex: 1,
    color: color.text1,
    fontSize: type.body.fontSize,
    fontWeight: "600",
  },
  statusPill: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: radius.full,
    backgroundColor: color.fill.tile,
  },
  statusText: {
    color: color.text2,
    fontSize: type.caption.fontSize,
    fontWeight: "600",
  },
  errorText: {
    color: color.danger,
    fontSize: type.small.fontSize,
  },
  // #4420 kit: Save is the Paper pill, sized to its label.
  saveBtn: {
    alignSelf: "flex-start",
    minHeight: 44,
    paddingHorizontal: space[6],
    borderRadius: radius.full,
    backgroundColor: color.paper,
    alignItems: "center",
    justifyContent: "center",
  },
  saveBtnText: {
    ...type.btn,
    color: color.ink,
  },
  // #4420 kit: the solid danger pill, sized to its label.
  destructiveBtn: {
    alignSelf: "flex-start",
    minHeight: 44,
    paddingHorizontal: space[6],
    borderRadius: radius.full,
    backgroundColor: color.danger,
    alignItems: "center",
    justifyContent: "center",
  },
  destructiveText: {
    ...type.btn,
    color: color.textStrong,
  },
  about: {
    fontSize: type.small.fontSize,
    lineHeight: type.small.lineHeight,
    color: color.text2,
  },
  previewBtn: {
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.md,
    backgroundColor: ariPalette.userBubble,
    paddingHorizontal: space[4],
  },
  previewBtnText: {
    color: color.ink,
    fontSize: type.body.fontSize,
    lineHeight: type.body.lineHeight,
    fontWeight: "700",
  },
});

export default AriSettingsScreen;
