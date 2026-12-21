/**
 * #4114 Wave 6 — one message's photo or video in the host's event chat.
 *
 * Explorer media since #4114 Wave 4 is a private-bucket path: it is signed
 * here (cached per path) before it is shown. A public URL from older messages
 * and host uploads is shown as it is. A view-once photo or video is never
 * shown: the host sees "View once photo" (only the sender may read the file).
 *
 * #4969: every chat picture draws through expo-image (GIFs move on Android
 * too); a GIF by GIPHY reference draws as the shared GifMessage; a document
 * as the shared FileMessageCard (Open / Share / Save; "Checking file…" for
 * the sender until the server has read it).
 */
import React, { useEffect, useState } from "react";
import { ActivityIndicator, Linking, Pressable, StyleSheet, Text, View } from "react-native";
import { LazyGifMessage as GifMessage } from "@mingla/offering-rendering/gif/lazyChatMedia";
import { readGifRef } from "@mingla/offering-rendering/gif/gifRef";
import { LazyFileMessageCard as FileMessageCard, LazyChatImage as Image } from "@mingla/offering-rendering/gif/lazyChatMedia";
import { chatDocumentMime, chatFileCardState } from "@mingla/offering-rendering/chatFiles";

import { color, radius, space } from "../../constants/designSystem";
import { supabase } from "../../services/supabase";
import {
  GROUP_CHAT_MEDIA_BUCKET,
  GroupChatSignedUrlCache,
  createGroupChatMediaResolver,
  groupChatMediaKind,
  type GroupChatMediaMessage,
} from "../../utils/groupChatMedia";
import { registerSignOutCleanup } from "../../utils/signOutCleanups";
import { Icon } from "../ui/Icon";
import { OfferingPhotoViewer } from "../media/LazyOfferingPhotoViewer";
import { GUEST_CHAT_MEDIA_PALETTE } from "./guestChatMediaPalette";
import { openGuestChatFile, saveGuestChatFile, shareGuestChatFile, GuestChatFileActionError } from "../../services/guestChatFileActions";

// Lives here (only the event chat panel imports it) so the signing code stays
// out of the shared groupChatService chunk.
const signedUrls = new GroupChatSignedUrlCache(async (path, seconds) => {
  const { data, error } = await supabase.storage.from(GROUP_CHAT_MEDIA_BUCKET).createSignedUrl(path, seconds);
  if (error || !data?.signedUrl) throw error ?? new Error("sign_failed");
  return data.signedUrl;
});
// Signed links belong to the signed-in host: sign-out drops them (Constitution #6).
registerSignOutCleanup(() => signedUrls.clear());
const media = createGroupChatMediaResolver(signedUrls);
const resolveGroupChatMediaUrl = media.resolve;
const peekGroupChatMediaUrl = media.peek;

interface GroupChatMessageMediaProps {
  message: GroupChatMediaMessage & {
    file_name: string | null;
    file_size?: number | null;
    thumb_path?: string | null;
    file_check_status?: "pending" | "ok" | "refused" | null;
  };
  mine: boolean;
  /** #4931: long-press on the photo or video still opens the message sheet. */
  onLongPress?: () => void;
}

export const GroupChatMessageMedia: React.FC<GroupChatMessageMediaProps> = ({ message, mine, onLongPress }) => {
  const kind = groupChatMediaKind(message);
  const needsUrl = kind === "image" || kind === "video";
  // #4969: a file's first-page preview (signed like a photo), and the card's action error.
  const previewPath = kind === "file" && message.file_check_status !== "pending" && message.file_check_status !== "refused"
    ? message.thumb_path ?? null
    : null;
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [fileActionFailed, setFileActionFailed] = useState(false);
  const [url, setUrl] = useState<string | null>(() => (needsUrl ? peekGroupChatMediaUrl(message.file_url) : null));
  const [failed, setFailed] = useState(false);
  // A video that would not open says so inline (no silent failure) and stays tappable.
  const [openFailed, setOpenFailed] = useState(false);
  // #4931: a tapped photo opens full screen in the shared photo viewer.
  const [viewerOpen, setViewerOpen] = useState(false);

  useEffect(() => {
    if (!needsUrl) return;
    const cached = peekGroupChatMediaUrl(message.file_url);
    if (cached) {
      setUrl(cached);
      setFailed(false);
      return;
    }
    let active = true;
    setFailed(false);
    resolveGroupChatMediaUrl(message.file_url)
      .then((resolved) => {
        if (!active) return;
        setUrl(resolved);
        setFailed(resolved === null);
      })
      .catch((error: unknown) => {
        if (!active) return;
        console.warn("[GroupChatMessageMedia] could not get a link for chat media", error);
        setUrl(null);
        setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [message.file_url, needsUrl]);

  useEffect(() => {
    if (!previewPath) return;
    let active = true;
    resolveGroupChatMediaUrl(previewPath)
      .then((resolved) => {
        if (active) setPreviewUrl(resolved);
      })
      .catch((error: unknown) => {
        // No preview is shown (the icon card stays); never a fake one.
        console.warn("[GroupChatMessageMedia] could not get a link for a file preview", error);
      });
    return () => {
      active = false;
    };
  }, [previewPath]);

  if (kind === "none") return null;

  if (kind === "gif") {
    const gif = readGifRef(message.gif);
    if (gif === null) return null;
    return <GifMessage gif={gif} palette={GUEST_CHAT_MEDIA_PALETTE} maxWidth={280} onLongPress={onLongPress} testID="group-chat-gif" />;
  }

  if (kind === "file") {
    const fileName = message.file_name ?? "File";
    const mimeType = chatDocumentMime(null, fileName);
    const act = (action: "open" | "share" | "save"): void => {
      setFileActionFailed(false);
      resolveGroupChatMediaUrl(message.file_url)
        .then(async (fresh) => {
          if (!fresh) throw new Error("no_file_url");
          if (action === "open") await openGuestChatFile(fresh);
          else if (action === "share") await shareGuestChatFile(fresh, fileName);
          else await saveGuestChatFile(fresh, fileName, mimeType);
        })
        .catch((error: unknown) => {
          if (error instanceof GuestChatFileActionError && error.code === "save_cancelled") return;
          console.warn(`[GroupChatMessageMedia] file ${action} failed`, error);
          setFileActionFailed(true);
        });
    };
    return (
      <View>
        <FileMessageCard
          fileName={fileName}
          sizeBytes={message.file_size ?? null}
          mimeType={mimeType}
          previewUri={previewUrl}
          state={chatFileCardState({ checkStatus: message.file_check_status ?? null })}
          mine={mine}
          palette={GUEST_CHAT_MEDIA_PALETTE}
          onOpen={() => act("open")}
          onShare={() => act("share")}
          onSave={() => act("save")}
          onLongPress={onLongPress}
          testID="group-chat-file"
        />
        {fileActionFailed ? (
          <Text style={styles.fileError} accessibilityRole="alert" accessibilityLiveRegion="polite">
            Couldn't open that file. Try again.
          </Text>
        ) : null}
      </View>
    );
  }

  if (kind === "view_once_photo" || kind === "view_once_video") {
    const label = kind === "view_once_video" ? "View once video" : "View once photo";
    return (
      <View style={styles.notice} accessibilityRole="text" accessibilityLabel={label} testID="group-chat-view-once">
        <Icon name="eye" size={14} color={mine ? color.textStrong : color.text2} />
        <Text style={[styles.noticeText, mine && styles.noticeTextMine]}>{label}</Text>
      </View>
    );
  }

  if (failed) {
    const label = kind === "video" ? "Video unavailable" : "Photo unavailable";
    return (
      <View style={styles.notice} accessibilityRole="text" accessibilityLabel={label}>
        <Text style={[styles.noticeText, mine && styles.noticeTextMine]}>{label}</Text>
      </View>
    );
  }

  if (!url) {
    return (
      <View style={styles.placeholder} accessibilityRole="progressbar" accessibilityLabel="Loading attachment">
        <ActivityIndicator color={color.text2} />
      </View>
    );
  }

  if (kind === "video") {
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={message.file_name ? `Play video ${message.file_name}` : "Play video"}
        accessibilityHint={openFailed ? "The video did not open. Tap to try again." : undefined}
        onLongPress={onLongPress}
        delayLongPress={350}
        onPress={() => {
          setOpenFailed(false);
          // A fresh link (the cached one is re-signed shortly before it expires).
          resolveGroupChatMediaUrl(message.file_url)
            .then((fresh) => Linking.openURL(fresh ?? url))
            .catch((error: unknown) => {
              console.warn("[GroupChatMessageMedia] could not open the video", error);
              setOpenFailed(true);
            });
        }}
        style={styles.notice}
        testID="group-chat-video"
      >
        <Icon name="play" size={14} color={mine ? color.textStrong : color.text1} />
        <Text style={[styles.noticeText, mine && styles.noticeTextMine]}>
          {openFailed ? "Couldn't open the video. Tap to try again." : "Video"}
        </Text>
      </Pressable>
    );
  }

  return (
    <>
      <Pressable
        accessibilityRole="imagebutton"
        accessibilityLabel="Open photo"
        onPress={() => setViewerOpen(true)}
        onLongPress={onLongPress}
        delayLongPress={350}
        testID="group-chat-photo"
      >
        <Image
          source={{ uri: url }}
          style={styles.image}
          contentFit="cover"
          autoplay
          accessibilityLabel={message.file_name ?? "Attached image"}
        />
      </Pressable>
      <OfferingPhotoViewer
        request={viewerOpen ? { images: [url], index: 0, title: null } : null}
        onClose={() => setViewerOpen(false)}
      />
    </>
  );
};

const styles = StyleSheet.create({
  image: {
    width: "100%",
    aspectRatio: 4 / 3,
    borderRadius: radius.sm,
    backgroundColor: color.fill.tile,
  },
  placeholder: {
    width: "100%",
    aspectRatio: 4 / 3,
    borderRadius: radius.sm,
    backgroundColor: color.fill.tile,
    alignItems: "center",
    justifyContent: "center",
  },
  notice: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[1],
    paddingVertical: space[1],
  },
  noticeText: {
    fontSize: 14,
    fontStyle: "italic",
    color: color.text2,
  },
  noticeTextMine: {
    color: color.textStrong,
  },
  fileError: {
    marginTop: space[1],
    fontSize: 13,
    color: color.errorText,
  },
});
