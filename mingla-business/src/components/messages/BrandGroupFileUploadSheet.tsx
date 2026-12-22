import React, { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { showAlert } from "../ui/showAlert";

import { color, radius, space } from "../../constants/designSystem";
import {
  prepareBrandGroupFiles,
  type PreparedBrandGroupFile,
} from "../../services/brandGroupFilesService";
import { Icon } from "../ui/Icon";
import { Sheet } from "../ui/Sheet";
import { sheetFitHeight } from "../ui/sheetFitHeight";
import { pickBrandGroupFiles } from "./brandGroupFilePicker";
import {
  BrandGroupFilePermissionError,
  type BrandGroupFileSource,
  type BrandGroupPickedFile,
  type BrandGroupPickOptions,
} from "./brandGroupFilePickerShared";
import { describeUserFacingError } from "../../utils/paidPublishGuards";
import { LazyGifPickerPanel as GifPickerPanel } from "@mingla/offering-rendering/gif/lazyChatMedia";
import type { GifRef } from "@mingla/offering-rendering/gif/gifRef";
import { GUEST_CHAT_MEDIA_PALETTE } from "../groupChat/guestChatMediaPalette";

/**
 * #3720 picker sheet. #4304 (media speed): the sheet now only picks, shrinks
 * (native photos) and prepares; it hands the prepared files to the thread's
 * upload queue and closes, so the files show in the conversation at once with
 * their progress, and a failure stays there with Retry.
 *
 * #4255 W5: Mingla team chats reuse this sheet. They pass `onPicked`, which
 * receives the picked (and, on phones, shrunk) files instead of the Brand group
 * prepare step, plus their own subtitle, photos label and picker options.
 *
 * #4969 (SC-1.4): with `gifApiKey` and `onPickGif`, a GIF row opens the shared
 * GIPHY picker as a second step inside this same sheet (one window). A picked
 * GIF is handed over only once the sheet has gone (its onDismissed), so the
 * caller's send and any alert never race the closing window.
 */
export function BrandGroupFileUploadSheet({
  visible,
  conversationId,
  actorMode,
  onClose,
  onQueued,
  onPicked,
  pickOptions,
  remaining = 10,
  copy,
  gifApiKey,
  onPickGif,
}: {
  visible: boolean;
  conversationId: string;
  actorMode: "brand" | "support";
  onClose: () => void;
  onQueued: (prepared: PreparedBrandGroupFile[]) => void;
  onPicked?: (picked: BrandGroupPickedFile[]) => void;
  pickOptions?: BrandGroupPickOptions;
  remaining?: number;
  copy?: { title: string; subtitle: string; camera: string; photos: string; files: string; close: string };
  gifApiKey?: string | null;
  onPickGif?: (gif: GifRef) => void;
}): React.ReactElement {
  const [preparing, setPreparing] = useState(false);
  const [step, setStep] = useState<"menu" | "gif">("menu");
  const insets = useSafeAreaInsets();
  const [menuHeight, setMenuHeight] = useState<number | null>(null);
  const pickedGif = useRef<GifRef | null>(null);
  const gifAvailable = Boolean(gifApiKey && onPickGif);

  useEffect(() => {
    if (!visible) setPreparing(false);
    if (visible) {
      setStep("menu");
      pickedGif.current = null;
    }
  }, [visible]);

  const handleDismissed = (): void => {
    const gif = pickedGif.current;
    pickedGif.current = null;
    if (gif && onPickGif) onPickGif(gif);
  };

  async function choose(source: BrandGroupFileSource): Promise<void> {
    if (preparing) return;
    setPreparing(true);
    try {
      const picked = await pickBrandGroupFiles(source, Math.max(1, remaining), pickOptions);
      if (!picked.length) return;
      if (onPicked) {
        onPicked(picked);
        onClose();
        return;
      }
      const prepared = await prepareBrandGroupFiles({ conversationId, actorMode, files: picked });
      onQueued(prepared);
      onClose();
    } catch (cause) {
      if (cause instanceof BrandGroupFilePermissionError) {
        showAlert(cause.source === "camera" ? "Camera access is off" : "Photo access is off", "Allow access in device settings, then try again.", undefined, { kind: "warn" });
      } else {
        showAlert("Files not added", describeUserFacingError(cause, { screen: "brand_group_file_upload_sheet", fallback: "Try again." }));
      }
    } finally {
      setPreparing(false);
    }
  }

  return (
    <Sheet
      visible={visible}
      onClose={() => {
        if (!preparing) onClose();
      }}
      dismissOnScrimTap={!preparing}
      dismissDisabled={preparing}
      onDismissed={handleDismissed}
      // #4969 live check: the menu sizes to its measured rows plus the bottom
      // safe area (sheetFitHeight, #4764). The old fixed "half" height hid the
      // fourth row (GIF) behind the Android navigation bar on the A72.
      snapPoint={step === "gif" ? 0.72 : sheetFitHeight(menuHeight, insets.bottom)}
    >
      {step === "gif" && gifAvailable ? (
        <View style={styles.gifStep}>
          <GifPickerPanel
            apiKey={gifApiKey}
            palette={GUEST_CHAT_MEDIA_PALETTE}
            onBack={() => setStep("menu")}
            onClose={onClose}
            onPick={(gif) => {
              pickedGif.current = gif;
              onClose();
            }}
            testID="brand-group-gif-picker"
          />
        </View>
      ) : (
      <View style={styles.sheet} onLayout={(event) => setMenuHeight(event.nativeEvent.layout.height)}>
        <View style={styles.header}>
          <View style={styles.headerCopy}>
            <Text style={styles.title}>{copy?.title ?? "Add files"}</Text>
            <Text style={styles.subtitle}>
              {copy?.subtitle ??
                "Up to 10 files, 100 MB each. Access follows this Brand group."}
            </Text>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={copy?.close ?? "Close"}
            disabled={preparing}
            onPress={onClose}
            style={styles.closeButton}
          >
            <Icon
              name="close"
              size={18}
              color={preparing ? color.text3 : color.text1}
            />
          </Pressable>
        </View>

        <View style={styles.choices}>
          {Platform.OS !== "web" ? (
            <SourceButton
              icon="scan"
              label={copy?.camera ?? "Camera"}
              onPress={() => void choose("camera")}
              disabled={preparing}
            />
          ) : null}
          <SourceButton
            icon="grid"
            label={copy?.photos ?? "Photos & video"}
            onPress={() => void choose("photos")}
            disabled={preparing}
          />
          <SourceButton
            icon="upload"
            label={copy?.files ?? "Browse files"}
            onPress={() => void choose("files")}
            disabled={preparing}
          />
          {gifAvailable ? (
            <SourceButton icon="sparkle" label="GIF" onPress={() => setStep("gif")} disabled={preparing} />
          ) : null}
          {preparing ? <ActivityIndicator color={color.text2} /> : null}
        </View>
      </View>
      )}
    </Sheet>
  );
}

function SourceButton({ icon, label, onPress, disabled }: { icon: "scan" | "grid" | "upload" | "sparkle"; label: string; onPress: () => void; disabled: boolean }): React.ReactElement {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={onPress} style={styles.sourceButton}>
      <View style={styles.sourceIcon}><Icon name={icon} size={20} color={color.text1} /></View>
      <Text style={styles.sourceText}>{label}</Text>
      <Icon name="chevR" size={18} color={color.text3} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  sheet: { gap: space[6] },
  gifStep: { flex: 1, minHeight: 0 },
  header: { flexDirection: "row", alignItems: "flex-start", gap: space[4] },
  headerCopy: { flex: 1 },
  title: { color: color.text1, fontSize: 20, fontWeight: "800" },
  subtitle: { color: color.text2, fontSize: 12, lineHeight: 18, marginTop: 4 },
  closeButton: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  choices: { gap: space[2] },
  sourceButton: { minHeight: 58, flexDirection: "row", alignItems: "center", gap: space[4], paddingHorizontal: space[4], borderRadius: radius.lg, borderWidth: 1, borderColor: color.lineStrong, backgroundColor: color.fill.tile },
  sourceIcon: { width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center", backgroundColor: color.fill.tile },
  sourceText: { color: color.text1, fontSize: 15, fontWeight: "700", flex: 1 },
});
