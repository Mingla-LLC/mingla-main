/** #4764 — "Sent {done} of {total}" with a bar; the send keeps going if the host leaves. */
import React from "react";
import { StyleSheet, Text, View } from "react-native";

import { radius, space } from "../../../constants/designSystem";
import { useHostTheme } from "../../../hooks/useHostTheme";
import { useInviteSendProgress } from "../../../hooks/useInviteSendProgress";
import { deriveProgressView } from "./inviteProgressModel";
import { LEAVE_SCREEN } from "./textEveryoneCopy";

export function InviteSendProgressCard({ eventId, clientRequestId }: { eventId: string; clientRequestId: string }): React.ReactElement | null {
  const t = useHostTheme();
  const q = useInviteSendProgress(eventId, clientRequestId);
  const view = deriveProgressView(q.data);
  if (!view) return null;
  const pct = view.total > 0 ? Math.min(1, view.done / view.total) : 0;
  return (
    <View style={[s.card, { borderColor: t.line }]} testID="invite-send-progress" accessibilityLiveRegion="polite">
      <Text style={[s.title, { color: t.text1 }]}>{view.line}</Text>
      <View style={[s.track, { backgroundColor: t.line }]} accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: view.total, now: view.done }}>
        <View style={[s.fill, { width: `${Math.round(pct * 100)}%`, backgroundColor: t.text1 }]} />
      </View>
      {view.failedLine ? <Text style={[s.note, { color: t.errorText }]}>{view.failedLine}</Text> : null}
      {!view.finished ? <Text style={[s.note, { color: t.text2 }]}>{LEAVE_SCREEN}</Text> : null}
    </View>
  );
}

const s = StyleSheet.create({
  card: { borderWidth: 1, borderRadius: radius.md, padding: space[4], gap: space[2] },
  title: { fontSize: 16, fontWeight: "600" },
  track: { height: 6, borderRadius: 3, overflow: "hidden" },
  fill: { height: 6, borderRadius: 3 },
  note: { fontSize: 13 },
});
