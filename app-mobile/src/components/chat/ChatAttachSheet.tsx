/**
 * Issue #4114 Wave 4: the attach sheet — a dark panel ABOVE the composer (the
 * old menu was drawn inside the 56pt capsule, which clipped it out of sight).
 *
 * Camera · Photos and videos (up to 10) · File, a View once switch, the picked
 * items with remove buttons, and Send with a count. Picking itself lives in
 * MessageInterface (permissions go through utils/mediaLibraryPermission there);
 * this component only draws and reports taps.
 *
 * #4969: GIF is a second step inside this same panel (the shared GIPHY picker,
 * no second window). A picked GIF sends at once by reference and the panel
 * closes. With no GIPHY key in this build the GIF row is hidden.
 */
import React, { useEffect, useState } from "react";
import {
  ActivityIndicator,
  Image,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from "react-native";
import { useTranslation } from "react-i18next";
import { Icon } from "../ui/Icon";
import { chatTokens } from "../../constants/chatTokens";
import { MAX_CHAT_MEDIA_ITEMS, type PickedChatMedia } from "../../utils/chatMedia";
import { videoPosterFor } from "../../services/chatMediaUploadService";
import { GifPickerPanel } from "@mingla/offering-rendering/gif/GifPickerPanel";
import type { GifRef } from "@mingla/offering-rendering/gif/gifRef";
import { CHAT_MEDIA_PALETTE } from "./chatMediaPalette";
import { gifStepHeight } from "./gifStepHeight";

interface ChatAttachSheetProps {
  items: readonly PickedChatMedia[];
  viewOnce: boolean;
  onToggleViewOnce: (next: boolean) => void;
  /** Managed program threads keep media durable for Admin review. */
  allowViewOnce?: boolean;
  /** Managed program threads accept the requested photos and videos only. */
  allowFiles?: boolean;
  /** Name shown in the view-once hint ("Ada can open it one time…"); null in groups. */
  recipientName: string | null;
  picking: boolean;
  onCamera: () => void;
  onLibrary: () => void;
  onFile: () => void;
  onRemoveItem: (index: number) => void;
  onSend: () => void;
  /** Issue #4261: plan chats get "Add a plan" as the first row. */
  onAddPlan?: () => void;
  /** Issue #4261: collab chats get "Pick from the deck" (opens the swipe deck). */
  onPickFromDeck?: () => void;
  /** #4969: the build's GIPHY key (null hides GIF) and what to do with a picked GIF. */
  gifApiKey?: string | null;
  onPickGif?: (gif: GifRef) => void;
  /**
   * #4969: the room between the chat header and the composer right now (the
   * keyboard already taken out). The GIF step never grows past it, so its
   * header, back button and search field stay on screen with the keyboard open.
   */
  availableHeight?: number;
}

/**
 * Issue #4114 QA run 2: a picked video shows its poster frame (the same Wave 7
 * grab the upload uses for the bubble thumbnail) with a play badge; the video
 * icon shows only while the frame is grabbed or if it cannot be.
 */
function VideoThumb({ uri }: { uri: string }): React.ReactElement {
  const [posterUri, setPosterUri] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setPosterUri(null);
    videoPosterFor(uri)
      .then((poster) => {
        if (live) setPosterUri(poster.uri);
      })
      .catch((error: unknown) => {
        console.warn("[ChatAttachSheet] video poster failed; showing the video icon", error);
      });
    return () => {
      live = false;
    };
  }, [uri]);
  if (!posterUri) {
    return (
      <View style={[styles.thumbImage, styles.thumbIcon]}>
        <Icon name="videocam" size={20} color={chatTokens.textSecondary} />
      </View>
    );
  }
  return (
    <View>
      <Image source={{ uri: posterUri }} style={styles.thumbImage} resizeMode="cover" />
      <View style={styles.playBadge} pointerEvents="none">
        <Icon name="play" size={10} color={chatTokens.textPrimary} />
      </View>
    </View>
  );
}

function ItemThumb({ item }: { item: PickedChatMedia }): React.ReactElement {
  if (item.kind === "image") {
    return <Image source={{ uri: item.uri }} style={styles.thumbImage} resizeMode="cover" />;
  }
  if (item.kind === "video") return <VideoThumb uri={item.uri} />;
  return (
    <View style={[styles.thumbImage, styles.thumbIcon]}>
      <Icon name="document-text" size={20} color={chatTokens.textSecondary} />
    </View>
  );
}

export function ChatAttachSheet({
  items,
  viewOnce,
  onToggleViewOnce,
  allowViewOnce = true,
  allowFiles = true,
  recipientName,
  picking,
  onCamera,
  onLibrary,
  onFile,
  onRemoveItem,
  onSend,
  onAddPlan,
  onPickFromDeck,
  gifApiKey,
  onPickGif,
  availableHeight,
}: ChatAttachSheetProps): React.ReactElement {
  const { t } = useTranslation(["chat"]);
  const { height: windowHeight } = useWindowDimensions();
  const [step, setStep] = useState<"menu" | "gif">("menu");
  const gifAvailable = Boolean(gifApiKey && onPickGif);
  const full = items.length >= MAX_CHAT_MEDIA_ITEMS;
  const hasFile = items.some((item) => item.kind === "file");
  // View once applies to photos and videos only.
  const viewOnceAvailable = allowViewOnce && !hasFile;

  // #4969 design C: one row of tiles, Photos · Camera · GIF · File.
  const rows: Array<{ key: string; icon: string; color: string; title: string; a11y?: string; onPress: () => void; disabled: boolean }> = [
    { key: "library", icon: "images", color: "#3b82f6", title: t("chat:attachLibraryTile"), a11y: t("chat:attachLibrary"), onPress: onLibrary, disabled: full || picking },
    { key: "camera", icon: "camera", color: "#f97316", title: t("chat:attachCamera"), onPress: onCamera, disabled: full || picking },
    // A GIF sends on its own (by reference), so it waits for an empty tray.
    ...(gifAvailable
      ? [{ key: "gif", icon: "sparkles", color: "#a855f7", title: "GIF", onPress: () => setStep("gif"), disabled: picking || items.length > 0 || viewOnce }]
      : []),
    // A file can't be view once, so File is off while the switch is on.
    ...(allowFiles
      ? [{ key: "file", icon: "document-text", color: "#10b981", title: t("chat:attachFile"), onPress: onFile, disabled: full || picking || viewOnce }]
      : []),
  ];

  if (step === "gif" && gifAvailable && onPickGif) {
    return (
      <View style={[styles.sheet, styles.gifStep, { height: gifStepHeight(windowHeight, availableHeight) }]} testID="chat-attach-sheet">
        <GifPickerPanel
          apiKey={gifApiKey}
          palette={CHAT_MEDIA_PALETTE}
          onBack={() => setStep("menu")}
          onPick={(gif) => {
            setStep("menu");
            onPickGif(gif);
          }}
          testID="chat-gif-picker"
        />
      </View>
    );
  }

  return (
    <View style={styles.sheet} testID="chat-attach-sheet">
      {items.length > 0 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.thumbRow}>
          {items.map((item, index) => (
            <View key={`${item.uri}-${index}`} style={styles.thumb}>
              <ItemThumb item={item} />
              <TouchableOpacity
                style={styles.thumbRemove}
                onPress={() => onRemoveItem(index)}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                accessibilityRole="button"
                accessibilityLabel={t("chat:a11yRemoveAttachment")}
              >
                <Icon name="close" size={12} color={chatTokens.textPrimary} />
              </TouchableOpacity>
            </View>
          ))}
        </ScrollView>
      ) : null}

      {onAddPlan && items.length === 0 ? (
        <TouchableOpacity
          onPress={onAddPlan}
          style={styles.planRow}
          accessibilityRole="button"
          accessibilityLabel={`${t("chat:plan_add_title")}. ${t("chat:plan_add_sub")}`}
          testID="chat-attach-add-plan"
        >
          <View style={styles.planIcon}>
            <Icon name="calendar-outline" size={20} color={chatTokens.textPrimary} />
          </View>
          <View style={styles.rowText}>
            <Text style={styles.planTitle}>{t("chat:plan_add_title")}</Text>
            <Text style={styles.planSub} numberOfLines={1}>{t("chat:plan_add_sub")}</Text>
          </View>
          <View style={styles.newChip}>
            <Text style={styles.newChipText}>{t("chat:plan_new_badge")}</Text>
          </View>
        </TouchableOpacity>
      ) : null}
      {onPickFromDeck && items.length === 0 ? (
        <TouchableOpacity
          onPress={onPickFromDeck}
          style={styles.deckRow}
          accessibilityRole="button"
          accessibilityLabel={`${t("chat:plan_from_deck_title")}. ${t("chat:plan_from_deck_sub")}`}
          testID="chat-attach-from-deck"
        >
          <View style={styles.deckIcon}>
            <Icon name="albums-outline" size={20} color={chatTokens.textPrimary} />
          </View>
          <View style={styles.rowText}>
            <Text style={styles.deckTitle}>{t("chat:plan_from_deck_title")}</Text>
            <Text style={styles.rowSubtitle} numberOfLines={1}>{t("chat:plan_from_deck_sub")}</Text>
          </View>
        </TouchableOpacity>
      ) : null}
      {(onAddPlan || onPickFromDeck) && items.length === 0 ? <View style={styles.divider} /> : null}

      <View style={styles.tileRow}>
        {rows.map((row) => (
          <TouchableOpacity
            key={row.key}
            onPress={row.onPress}
            disabled={row.disabled}
            style={[styles.tile, row.disabled && styles.rowDisabled]}
            accessibilityRole="button"
            accessibilityLabel={row.a11y ?? row.title}
            accessibilityState={{ disabled: row.disabled }}
            testID={`chat-attach-${row.key}`}
          >
            <View style={styles.tileIcon}>
              <Icon name={row.icon} size={20} color={row.color} />
            </View>
            {/* No numberOfLines: a long label (large font, other languages) wraps, never "…". */}
            <Text style={styles.tileLabel} testID={`chat-attach-${row.key}-label`}>{row.title}</Text>
          </TouchableOpacity>
        ))}
      </View>
      <Text style={styles.helper} numberOfLines={2}>
        {allowFiles ? t("chat:attachHelper") : t("chat:attachHelperNoFiles")}
      </Text>

      {allowViewOnce ? <View style={styles.divider} /> : null}

      {allowViewOnce ? <View style={[styles.row, !viewOnceAvailable && styles.rowDisabled]}>
        <View style={styles.rowIcon}>
          <Icon name="eye-off" size={16} color={chatTokens.accent} />
        </View>
        <View style={styles.rowText}>
          <Text style={styles.rowTitle}>{t("chat:viewOnce")}</Text>
          <Text style={styles.rowSubtitle} numberOfLines={2}>
            {recipientName
              ? t("chat:viewOnceHint", { name: recipientName })
              : t("chat:viewOnceHintGroup")}
          </Text>
        </View>
        <Switch
          value={viewOnce && viewOnceAvailable}
          onValueChange={onToggleViewOnce}
          disabled={!viewOnceAvailable}
          trackColor={{ false: chatTokens.hairline, true: chatTokens.accent }}
          thumbColor={chatTokens.textPrimary}
          accessibilityLabel={t("chat:viewOnce")}
          testID="chat-attach-view-once"
        />
      </View> : null}

      <TouchableOpacity
        onPress={onSend}
        disabled={items.length === 0 || picking}
        style={[styles.send, (items.length === 0 || picking) && styles.sendDisabled]}
        accessibilityRole="button"
        accessibilityLabel={t("chat:attachSend", { count: items.length })}
        accessibilityState={{ disabled: items.length === 0 || picking }}
        testID="chat-attach-send"
      >
        {picking ? (
          <ActivityIndicator size="small" color={chatTokens.textPrimary} />
        ) : (
          <Text style={styles.sendText}>{t("chat:attachSend", { count: items.length })}</Text>
        )}
      </TouchableOpacity>
    </View>
  );
}

const styles = StyleSheet.create({
  // #4969 design C: tile 84 high, radius 16, 36 icon well radius 12, label 13/600, gap 10.
  tileRow: {
    flexDirection: "row",
    gap: 10,
    paddingHorizontal: 4,
    paddingTop: 4,
  },
  tile: {
    flex: 1,
    minHeight: 84,
    paddingVertical: 8,
    paddingHorizontal: 4,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    backgroundColor: chatTokens.strip,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: chatTokens.hairline,
  },
  tileIcon: {
    width: 36,
    height: 36,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: chatTokens.surfaceRaised,
  },
  tileLabel: {
    textAlign: "center",
    fontSize: 13,
    fontWeight: "600",
    color: chatTokens.textPrimary,
  },
  helper: {
    fontSize: 12,
    color: chatTokens.textSoft,
    paddingHorizontal: 6,
    paddingTop: 8,
    paddingBottom: 2,
  },
  gifStep: {
    paddingHorizontal: 12,
  },
  sheet: {
    marginBottom: 6,
    backgroundColor: chatTokens.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: chatTokens.chromeHairline,
    borderRadius: 18,
    padding: 8,
  },
  thumbRow: {
    gap: 8,
    paddingHorizontal: 4,
    paddingTop: 4,
    paddingBottom: 8,
  },
  thumb: {
    width: 56,
    height: 56,
  },
  thumbImage: {
    width: 56,
    height: 56,
    borderRadius: 10,
  },
  playBadge: {
    position: "absolute",
    left: 4,
    bottom: 4,
    width: 18,
    height: 18,
    borderRadius: 9,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(0, 0, 0, 0.55)",
  },
  thumbIcon: {
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: chatTokens.strip,
  },
  thumbRemove: {
    position: "absolute",
    top: -4,
    right: -4,
    width: 20,
    height: 20,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: chatTokens.surfaceRaised,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: chatTokens.hairline,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 48,
    paddingHorizontal: 10,
    borderRadius: 10,
  },
  rowDisabled: {
    opacity: 0.4,
  },
  rowIcon: {
    width: 32,
    height: 32,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: chatTokens.strip,
  },
  rowText: {
    flex: 1,
  },
  rowTitle: {
    fontSize: 14,
    fontWeight: "600",
    color: chatTokens.textPrimary,
  },
  rowSubtitle: {
    fontSize: 12,
    color: chatTokens.textSoft,
  },
  // Issue #4261: "Add a plan" (64pt, accent at 45% border) and "Pick from the deck".
  planRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 64,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: chatTokens.accentBorder,
    backgroundColor: chatTokens.accentSoft,
    marginBottom: 4,
  },
  planIcon: {
    width: 40,
    height: 40,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: chatTokens.accent,
  },
  planTitle: { fontSize: 16, fontWeight: "700", color: chatTokens.textPrimary },
  planSub: { fontSize: 13, color: chatTokens.textSecondary },
  newChip: { borderRadius: 8, paddingHorizontal: 7, paddingVertical: 2, backgroundColor: chatTokens.tagDeck },
  newChipText: { fontSize: 11, fontWeight: "800", color: chatTokens.tagText },
  deckRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 56,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 14,
  },
  deckIcon: {
    width: 40,
    height: 40,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: chatTokens.strip,
  },
  deckTitle: { fontSize: 15, fontWeight: "600", color: chatTokens.textPrimary },
  divider: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: chatTokens.hairline,
    marginVertical: 4,
    marginHorizontal: 10,
  },
  send: {
    marginTop: 8,
    minHeight: 44,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: chatTokens.accent,
  },
  sendDisabled: {
    opacity: 0.4,
  },
  sendText: {
    fontSize: 15,
    fontWeight: "700",
    color: chatTokens.textPrimary,
  },
});
