import React from "react";
import { ActivityIndicator, Pressable, StyleSheet, Switch, Text, View } from "react-native";

import { color, radius, space } from "../../constants/designSystem";
import { Sheet } from "../ui/Sheet";
import { Icon } from "../ui/Icon";
import { SheetScrollLayout } from "../ui/SheetScrollLayout";
import type { EventGroupParticipant } from "../../services/groupChatService";
import { AvatarLetters } from "../ui/AvatarLetters";

export interface GroupChatModerationSheetProps {
  visible: boolean;
  onClose: () => void;
  broadcastOnly: boolean;
  participants: EventGroupParticipant[];
  loading: boolean;
  onToggleBroadcastOnly: (value: boolean) => void;
  onRemoveParticipant: (userId: string) => void;
  /** #4931 N1: your own mute for this chat; null while it loads or if it failed. */
  notificationsMuted?: boolean | null;
  notificationsMuteSaving?: boolean;
  notificationsMuteError?: string | null;
  onToggleNotificationsMuted?: (value: boolean) => void;
}

export const GroupChatModerationSheet: React.FC<GroupChatModerationSheetProps> = ({
  visible,
  onClose,
  broadcastOnly,
  participants,
  loading,
  onToggleBroadcastOnly,
  onRemoveParticipant,
  notificationsMuted = null,
  notificationsMuteSaving = false,
  notificationsMuteError = null,
  onToggleNotificationsMuted,
}) => (
  <Sheet visible={visible} onClose={onClose} snapPoint="full">
    <View style={styles.host}>
      {/* #4894: only the title stays pinned. The toggle, the note and the
          count scroll WITH the members: when they were pinned too, the "half"
          sheet on an Android phone at its default text size left the list a
          strip about half a row tall (shared-phone check, 15 Dec 2026). The
          sheet opens tall so several members show at once. */}
      <Text style={styles.title} testID="group-chat-moderation-header">Guest chat settings</Text>
      <SheetScrollLayout testID="group-chat-moderation-members">
        <View style={styles.toggleRow}>
          <View style={styles.toggleCopy}>
            <Text style={styles.rowTitle}>Announcements only</Text>
            <Text style={styles.rowSub}>Only your brand can post. Guests can still read.</Text>
          </View>
          <Switch
            value={broadcastOnly}
            onValueChange={onToggleBroadcastOnly}
            trackColor={{ false: color.fill.step, true: color.paper }}
            thumbColor={broadcastOnly ? color.ink : color.text1}
          />
        </View>

        {onToggleNotificationsMuted ? (
          <View style={styles.toggleRow} testID="group-chat-mute-row">
            <View style={styles.toggleCopy}>
              <Text style={styles.rowTitle}>Mute notifications</Text>
              <Text style={styles.rowSub}>
                {notificationsMuteError ?? "Only for you. A tag or a reply to you still notifies you."}
              </Text>
            </View>
            {notificationsMuted === null && notificationsMuteError === null ? (
              <ActivityIndicator color={color.text2} accessibilityLabel="Loading your notification setting" />
            ) : (
              <Switch
                value={notificationsMuted === true}
                disabled={notificationsMuted === null || notificationsMuteSaving}
                onValueChange={onToggleNotificationsMuted}
                accessibilityLabel="Mute notifications for this Guest chat"
                testID="group-chat-mute-switch"
                trackColor={{ false: color.fill.step, true: color.paper }}
                thumbColor={notificationsMuted === true ? color.ink : color.text1}
              />
            )}
          </View>
        ) : null}

        <Text style={styles.rowSub}>Your posts notify every guest. Guest messages notify your team unless you mute this chat.</Text>
        <Text style={styles.sectionLabel} testID="group-chat-moderation-count">All members · {participants.length}</Text>
        {loading ? <ActivityIndicator color={color.text2} /> : null}
        {participants.map((participant) => (
          <View key={participant.user_id} style={styles.memberRow} testID={`group-chat-member-${participant.user_id}`}>
            <View style={styles.avatar}>
              <AvatarLetters style={styles.avatarText}>
                {participant.display_name.trim().charAt(0).toUpperCase() || "B"}
              </AvatarLetters>
            </View>
            <View style={styles.memberInfo}>
              <Text style={styles.rowTitle} numberOfLines={1}>
                {participant.display_name}
              </Text>
              <Text style={styles.rowSub} numberOfLines={1}>
                {participant.is_team
                  ? "Your team"
                  : `${participant.shown_as_going ? "Shown as going · " : ""}Joined ${new Date(participant.joined_at).toLocaleDateString()}`}
              </Text>
            </View>
            {/* #4459: the brand team stays in its Guest chat; only guests can be removed. */}
            {participant.is_team ? null : (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Remove ${participant.display_name} from the Guest chat`}
                onPress={() => onRemoveParticipant(participant.user_id)}
                style={styles.removeButton}
              >
                <Icon name="trash" size={16} color={color.errorText} />
              </Pressable>
            )}
          </View>
        ))}
      </SheetScrollLayout>
    </View>
  </Sheet>
);

const styles = StyleSheet.create({
  host: {
    flex: 1,
    gap: space[4],
    paddingHorizontal: space[6],
    paddingTop: space[6],
  },
  title: {
    fontSize: 18,
    fontWeight: "700",
    color: color.text1,
  },
  toggleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[4],
    padding: space[4],
    borderRadius: radius.md,
    overflow: "hidden",
    backgroundColor: color.fill.inset,
    borderWidth: 1,
    borderColor: color.line,
  },
  toggleCopy: {
    flex: 1,
  },
  sectionLabel: {
    fontSize: 12,
    fontWeight: "700",
    color: color.text3,
    textTransform: "uppercase",
  },
  memberRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[2],
  },
  avatar: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: color.fill.tile,
  },
  avatarText: {
    color: color.text1,
    fontWeight: "700",
  },
  memberInfo: {
    flex: 1,
  },
  rowTitle: {
    fontSize: 14,
    fontWeight: "600",
    color: color.text1,
  },
  rowSub: {
    marginTop: 2,
    fontSize: 12,
    color: color.text3,
  },
  removeButton: {
    width: 36,
    height: 36,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 18,
    backgroundColor: color.errorTint,
  },
});

export default GroupChatModerationSheet;
