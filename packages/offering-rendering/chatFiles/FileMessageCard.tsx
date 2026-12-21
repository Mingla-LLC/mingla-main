/**
 * #4969 — a document in a chat (design D), shared by Explorer and Host.
 *
 * Width 262, radius 20; my card has an accent rim (no fill). A first-page
 * preview when the message has one; a coloured type tile (PDF red, Word blue,
 * Excel green, PowerPoint orange, text graphite), the name on one line
 * (middle ellipsis), a meta line, and Open / Share / Save. States: uploading
 * (progress track, Cancel), checking ("Checking file…", no actions), ready,
 * refused ("This file couldn't be sent"), failed ("Not sent" + Retry),
 * offline (Open disabled, "You're offline").
 *
 * Opening, sharing and saving differ per app and platform, so they come in as
 * props. Props only (I-MOR-0827-PACKAGE-ISOLATION).
 */
// React comes from the package bridge (see offeringRenderingReact.ts), never a bare "react" import.
import { OfferingRenderingReact as React } from "../offeringRenderingReact";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Image } from "expo-image";

import type { ChatMediaPalette } from "../gif/chatMediaPalette.ts";
import type { ChatFileCardState } from "../chatFiles.ts";
import { CHAT_FILE_FAMILY_STYLE, chatFileA11yLabel, chatFileFamily, chatFileMetaLine } from "./cardFacts.ts";

export interface FileMessageCardProps {
  fileName: string;
  sizeBytes: number | null | undefined;
  mimeType?: string | null;
  /** A signed link to the first-page preview, when the message has one. */
  previewUri?: string | null;
  state: ChatFileCardState;
  mine: boolean;
  palette: ChatMediaPalette;
  onOpen?: () => void;
  onShare?: () => void;
  onSave?: () => void;
  onRetry?: () => void;
  onCancel?: () => void;
  onLongPress?: () => void;
  testID?: string;
}

export const FILE_CARD_WIDTH = 262;

function ActionButton({
  label,
  onPress,
  disabled,
  palette,
  testID,
}: {
  label: string;
  onPress?: () => void;
  disabled?: boolean;
  palette: ChatMediaPalette;
  testID: string;
}) {
  const off = disabled === true || onPress === undefined;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: off }}
      disabled={off}
      onPress={onPress}
      style={[styles.action, { backgroundColor: palette.control }, off && styles.actionOff]}
      testID={testID}
    >
      <Text style={[styles.actionText, { color: palette.text }]}>{label}</Text>
    </Pressable>
  );
}

export function FileMessageCard({
  fileName,
  sizeBytes,
  mimeType,
  previewUri,
  state,
  mine,
  palette,
  onOpen,
  onShare,
  onSave,
  onRetry,
  onCancel,
  onLongPress,
  testID = "file-card",
}: FileMessageCardProps) {
  const family = chatFileFamily(mimeType, fileName);
  const style = CHAT_FILE_FAMILY_STYLE[family];
  const meta = chatFileMetaLine(state, sizeBytes);
  const problem = state.kind === "failed" || state.kind === "refused";
  const ready = state.kind === "ready" || state.kind === "offline";
  return (
    <Pressable
      accessibilityLabel={chatFileA11yLabel(family, fileName, sizeBytes)}
      accessibilityHint={state.kind === "ready" ? "Opens the file" : undefined}
      onPress={state.kind === "ready" ? onOpen : undefined}
      onLongPress={onLongPress}
      delayLongPress={350}
      // Nothing to handle: let the chat row's own tap and long-press through.
      disabled={!(state.kind === "ready" && onOpen) && onLongPress === undefined}
      style={[
        styles.card,
        { backgroundColor: palette.surface, borderColor: problem ? palette.error : mine ? palette.highlight : palette.line },
      ]}
      testID={testID}
    >
      {previewUri && ready ? (
        <View style={[styles.preview, { backgroundColor: palette.control }]}>
          <Image source={{ uri: previewUri }} contentFit="cover" style={StyleSheet.absoluteFill} testID={`${testID}-preview`} />
        </View>
      ) : null}
      <View style={styles.row}>
        <View style={[styles.typeTile, { backgroundColor: style.color }]} testID={`${testID}-type-${family}`}>
          <Text style={styles.typeText}>{style.label}</Text>
        </View>
        <View style={styles.copy}>
          <Text style={[styles.name, { color: palette.text }]} numberOfLines={1} ellipsizeMode="middle">
            {fileName}
          </Text>
          <Text
            style={[styles.meta, { color: problem ? palette.error : palette.textSoft }]}
            numberOfLines={1}
            accessibilityLiveRegion={state.kind === "uploading" || problem ? "polite" : undefined}
            testID={`${testID}-meta`}
          >
            {meta}
          </Text>
        </View>
      </View>
      {state.kind === "uploading" ? (
        <>
          <View style={[styles.track, { backgroundColor: palette.control }]}>
            <View style={[styles.fill, { width: `${Math.round(state.progress * 100)}%`, backgroundColor: palette.highlight }]} />
          </View>
          {onCancel ? (
            <View style={styles.actions}>
              <ActionButton label="Cancel" onPress={onCancel} palette={palette} testID={`${testID}-cancel`} />
            </View>
          ) : null}
        </>
      ) : null}
      {state.kind === "failed" && onRetry ? (
        <View style={styles.actions}>
          <ActionButton label="Retry" onPress={onRetry} palette={palette} testID={`${testID}-retry`} />
        </View>
      ) : null}
      {ready ? (
        <View style={styles.actions}>
          <ActionButton label="Open" onPress={onOpen} disabled={state.kind === "offline"} palette={palette} testID={`${testID}-open`} />
          <ActionButton label="Share" onPress={onShare} disabled={state.kind === "offline"} palette={palette} testID={`${testID}-share`} />
          <ActionButton label="Save" onPress={onSave} disabled={state.kind === "offline"} palette={palette} testID={`${testID}-save`} />
        </View>
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: { width: FILE_CARD_WIDTH, maxWidth: "100%", borderRadius: 20, borderWidth: StyleSheet.hairlineWidth, padding: 10, gap: 10 },
  preview: { height: 118, borderRadius: 12, overflow: "hidden" },
  row: { flexDirection: "row", alignItems: "center", gap: 10 },
  typeTile: { width: 36, height: 44, borderRadius: 8, alignItems: "center", justifyContent: "center" },
  typeText: { color: "#ffffff", fontSize: 10, fontWeight: "800" },
  copy: { flex: 1, minWidth: 0 },
  name: { fontSize: 15, fontWeight: "600" },
  meta: { fontSize: 13, marginTop: 2 },
  track: { height: 4, borderRadius: 2, overflow: "hidden" },
  fill: { height: 4, borderRadius: 2 },
  actions: { flexDirection: "row", gap: 6 },
  action: { flex: 1, height: 36, borderRadius: 10, alignItems: "center", justifyContent: "center" },
  actionOff: { opacity: 0.4 },
  actionText: { fontSize: 14, fontWeight: "600" },
});
