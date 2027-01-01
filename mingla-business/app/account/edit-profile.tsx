/**
 * Edit profile route — Cycle 14 J-A1 (DEC-096 D-14-1 + D-14-2 + D-14-3).
 *
 * D-14-1: email read-only via OAuth (Mingla Host is Google + Apple only)
 * D-14-2: profile photo via NEW creator_avatars bucket per SPEC §1.5 SPEC-pivot
 * D-14-3: persistence via direct React Query mutation (useUpdateCreatorAccount)
 *
 * Selector pattern rule (Cycle 9c v2 + Cycle 12 lesson): React Query hooks
 * for server state; useState for form state; no Zustand.
 *
 * I-21: operator-side route. Uses useAuth via useCurrentBrandRole. NEVER
 * imported by anon-tolerant buyer routes.
 *
 * ORCH-0710: ALL hooks declared BEFORE any conditional early-return.
 *
 * Per Cycle 14 SPEC §4.7.2.
 */

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Image,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
// ORCH-0892-B v2: ScrollView via SmartScrollView wrapper. Keyboard listener
// + keyboardVisible state + auto-insets all DELETED. Per SPEC §7.F.
import { ScrollView } from "../../src/wrappers/SmartScrollView";
import { useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import {
  color,
  radius,
  scrim,
  size,
  space,
  type,
} from "../../src/constants/designSystem";
import { useResponsiveLayout } from "../../src/hooks/useResponsiveLayout";
import { useAuth } from "../../src/context/AuthContext";
import {
  useCreatorAccount,
  useUpdateCreatorAccount,
} from "../../src/hooks/useCreatorAccount";
import { uploadCreatorAvatar } from "../../src/services/creatorAvatarService";
import {
  CREATOR_AVATAR_MAX_BYTES,
  CreatorAvatarError,
} from "../../src/utils/creatorAvatarRules";
import {
  pickBrowserFiles,
  revokeBrowserPickedFiles,
  type BrowserPickedFile,
} from "../../src/utils/browserFilePicker";

import { Button } from "../../src/components/ui/Button";
import { ConfirmDialog } from "../../src/components/ui/ConfirmDialog";
import { EmptyState } from "../../src/components/ui/EmptyState";
import { IconChrome } from "../../src/components/ui/IconChrome";
import { Pill } from "../../src/components/ui/Pill";
import { Toast } from "../../src/components/ui/Toast";
import { usePermissionWithFallback } from "../../src/hooks/usePermissionWithFallback";
import {
  launchImageLibraryAsync,
  requestMediaLibraryPermissionsAsync,
} from "../../src/utils/platformImagePicker";
import { describeUserFacingError } from "../../src/utils/paidPublishGuards";
import { AvatarLetters } from "../../src/components/ui/AvatarLetters";

const NAME_MAX_LENGTH = 80;

export default function EditProfileRoute(): React.ReactElement {
  const insets = useSafeAreaInsets();
  const { isWideDesktop } = useResponsiveLayout();
  const router = useRouter();
  const { user } = useAuth();
  const { data: account, isLoading, isError, refetch } = useCreatorAccount();
  const { mutateAsync: updateAccount, isPending: updating } =
    useUpdateCreatorAccount();

  const [name, setName] = useState<string>("");
  const [photoUri, setPhotoUri] = useState<string | null>(null);
  const [uploadingPhoto, setUploadingPhoto] = useState<boolean>(false);
  const [toast, setToast] = useState<{ visible: boolean; message: string }>({
    visible: false,
    message: "",
  });
  // ORCH-0786 — render-only cache-bust token. Bumped after a successful upload
  // and on onError retry. NEVER persisted into creator_accounts.avatar_url
  // (I-PROPOSED-AE: STORAGE-URL-PERSISTED-WITHOUT-CACHE-BUSTER).
  const [avatarRenderToken, setAvatarRenderToken] = useState<number | null>(
    null,
  );
  const [avatarLoadFailed, setAvatarLoadFailed] = useState<boolean>(false);

  const avatarImageSource = useMemo<{ uri: string } | null>(() => {
    if (photoUri === null || photoUri.length === 0) return null;
    return {
      uri:
        avatarRenderToken === null
          ? photoUri
          : `${photoUri}${photoUri.includes("?") ? "&" : "?"}t=${avatarRenderToken}`,
    };
  }, [photoUri, avatarRenderToken]);

  useEffect(() => {
    setAvatarLoadFailed(false);
  }, [photoUri]);

  // Save CTA is reserved for name edits. Avatar auto-saves on pick.
  const nameDirty = useMemo<boolean>(
    () => name.trim() !== (account?.display_name ?? "").trim(),
    [name, account?.display_name],
  );

  // Hydrate form once account row resolves
  useEffect(() => {
    if (account !== null) {
      setName(account.display_name ?? "");
      setPhotoUri(account.avatar_url ?? null);
    }
  }, [account]);

  // ORCH-0892-B v2: keyboard listener + keyboardVisible state DELETED.
  // KAS via SmartScrollView handles focused-input scroll automatically.

  const provider = useMemo<"google" | "apple" | "unknown">(() => {
    const p = user?.app_metadata?.provider;
    return p === "google" || p === "apple" ? p : "unknown";
  }, [user]);

  const showToast = useCallback((message: string): void => {
    setToast({ visible: true, message });
  }, []);

  const handleBack = useCallback((): void => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace("/(tabs)/account" as never);
    }
  }, [router]);

  // Cycle 16a J-X6 (DEC-098): consolidated permission UX — denied with
  // canAskAgain=false → ConfirmDialog with "Open Settings" CTA. Replaces
  // Cycle 14 toast-only fallback ("Photo permission required.") with a
  // settings-deeplink path so users can recover from earlier denial.
  const photoGate = usePermissionWithFallback({
    request: async () => {
      const result = await requestMediaLibraryPermissionsAsync();
      return {
        granted: result.granted,
        canAskAgain: result.canAskAgain ?? true,
      };
    },
    permissionLabel: "Photo library",
    permissionRationale:
      "Mingla needs photo library access to upload your profile picture.",
  });

  const handlePickPhoto = useCallback(async (): Promise<void> => {
    if (user === null) return;
    if (Platform.OS !== "web") {
      const granted = await photoGate.requestWithFallback();
      if (!granted) {
        // Two paths handled here:
        //  - Denied with canAskAgain=true: hook returned false, no dialog;
        //    show toast so user knows why nothing happened.
        //  - Denied with canAskAgain=false: hook opened settings dialog;
        //    user sees the dialog (no toast needed; dialog tells them what to do).
        if (!photoGate.settingsDialogVisible) {
          showToast("Photo permission required.");
        }
        return;
      }
    }
    let browserFiles: BrowserPickedFile[] = [];
    let asset:
      | {
          uri: string;
          mimeType?: string | null;
          fileName?: string | null;
          fileSize?: number | null;
        }
      | undefined;
    try {
      if (Platform.OS === "web") {
        const result = await pickBrowserFiles({
          accept: "image/jpeg,image/png,image/webp",
          maxBytes: CREATOR_AVATAR_MAX_BYTES,
          maxFiles: 1,
        });
        if (result.canceled || result.files.length === 0) return;
        browserFiles = result.files;
        const picked = result.files[0];
        asset = {
          fileName: picked.name,
          fileSize: picked.size,
          mimeType: picked.mimeType,
          uri: picked.uri,
        };
      } else {
        const result = await launchImageLibraryAsync({
          mediaTypes: ["images"],
          allowsEditing: true,
          aspect: [1, 1],
          quality: 0.8,
        });
        if (result.canceled || result.assets.length === 0) return;
        asset = result.assets[0];
      }
    } catch (err) {
      showToast(describeUserFacingError(err, { screen: "account_edit_profile", fallback: "Couldn't open photos. Try again." }));
      return;
    }
    if (asset === undefined) return;
    setUploadingPhoto(true);
    try {
      const { publicUrl } = await uploadCreatorAvatar(
        user.id,
        {
          uri: asset.uri,
          mimeType: asset.mimeType ?? null,
          fileName: asset.fileName ?? null,
          fileSize: asset.fileSize ?? null,
        },
        { previousPublicUrl: account?.avatar_url ?? null },
      );
      // Persist canonical URL only — render-time cache-bust lives in avatarImageSource.
      setPhotoUri(publicUrl);
      setAvatarRenderToken(Date.now());
      // Auto-persist avatar_url so storage bytes and DB row commit together.
      // Save CTA is reserved for name edits (handleSave below).
      await updateAccount({
        display_name: (account?.display_name ?? name).trim(),
        avatar_url: publicUrl,
      });
      showToast("Photo updated.");
    } catch (err) {
      if (err instanceof CreatorAvatarError) {
        showToast(describeUserFacingError(err, { screen: "account_edit_profile_photo", fallback: "Couldn't upload photo. Tap to try again." }));
      } else {
        showToast("Couldn't upload photo. Tap to try again.");
      }
    } finally {
      revokeBrowserPickedFiles(browserFiles);
      setUploadingPhoto(false);
    }
  }, [user, photoGate, account, name, updateAccount, showToast]);

  const handleSave = useCallback(async (): Promise<void> => {
    const trimmedName = name.trim();
    if (trimmedName.length === 0) {
      showToast("Name can't be empty.");
      return;
    }
    if (trimmedName.length > NAME_MAX_LENGTH) {
      showToast(`Name must be ${NAME_MAX_LENGTH} characters or less.`);
      return;
    }
    try {
      await updateAccount({
        display_name: trimmedName,
        avatar_url: photoUri,
      });
      showToast("Profile updated.");
      setTimeout(() => router.back(), 800);
    } catch (_err) {
      showToast("Couldn't save. Tap to try again.");
    }
  }, [name, photoUri, updateAccount, router, showToast]);

  const handleDeleteAccount = useCallback((): void => {
    router.push("/account/delete" as never);
  }, [router]);

  // ---- Early returns (after all hooks per ORCH-0710) ----

  if (isLoading) {
    return (
      <View
        style={[
          styles.host,
          { paddingTop: insets.top, backgroundColor: color.canvas },
        ]}
      >
        <ChromeRow title="Edit profile" onBack={handleBack} />
        <View style={styles.loadingHost}>
          <ActivityIndicator size="large" color={color.text1} />
        </View>
      </View>
    );
  }

  if (isError) {
    return (
      <View
        style={[
          styles.host,
          { paddingTop: insets.top, backgroundColor: color.canvas },
        ]}
      >
        <ChromeRow title="Edit profile" onBack={handleBack} />
        <View style={styles.emptyHost}>
          <EmptyState
            illustration="user"
            title="Couldn't load profile"
            description="Pull to retry, or tap below."
            cta={{
              label: "Retry",
              onPress: () => {
                void refetch();
              },
              variant: "primary",
            }}
          />
        </View>
      </View>
    );
  }

  const initials = (account?.display_name ?? user?.email ?? "U")
    .trim()
    .split(/\s+/)
    .map((p) => p[0])
    .filter(Boolean)
    .slice(0, 2)
    .join("")
    .toUpperCase();

  return (
    <View
      style={[
        styles.host,
        { paddingTop: insets.top, backgroundColor: color.canvas },
      ]}
    >
      <ChromeRow title="Edit profile" onBack={handleBack} />
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[
          styles.scrollContent,
          { paddingBottom: insets.bottom + space[7] },
        ]}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        showsVerticalScrollIndicator={false}
      >
        {/* #4420 — desktop: the form sits in one 560 pane (mockup). */}
        <View style={isWideDesktop ? styles.formPaneDesktop : styles.formCol}>
        {/* Avatar section */}
        <View style={styles.avatarSection}>
          <Pressable
            onPress={handlePickPhoto}
            disabled={uploadingPhoto || updating}
            accessibilityRole="button"
            accessibilityLabel="Change profile photo"
            style={({ pressed }) => [
              styles.avatarWrap,
              pressed && styles.avatarWrapPressed,
            ]}
          >
            {avatarImageSource !== null && !avatarLoadFailed ? (
              <Image
                source={avatarImageSource}
                style={styles.avatarImage}
                onError={() => {
                  setAvatarLoadFailed(true);
                  showToast(
                    "Couldn't show your photo. Tap the avatar to retry.",
                  );
                }}
                accessibilityIgnoresInvertColors
              />
            ) : (
              <View style={styles.avatarFallback}>
                <AvatarLetters style={styles.avatarInitials}>{initials}</AvatarLetters>
              </View>
            )}
            {uploadingPhoto ? (
              <View style={styles.avatarOverlay}>
                <ActivityIndicator size="small" color={color.text1} />
              </View>
            ) : (
              <View style={styles.avatarEditBadge}>
                <Text style={styles.avatarEditText}>Edit</Text>
              </View>
            )}
          </Pressable>
        </View>

        {/* Name field */}
        <View style={styles.fieldGroup}>
          <Text style={styles.fieldLabel}>Display name</Text>
          <TextInput
            style={styles.textInput}
            placeholder="Your name"
            placeholderTextColor={color.text3}
            value={name}
            onChangeText={setName}
            maxLength={NAME_MAX_LENGTH + 10}
            editable={!updating}
            autoCapitalize="words"
          />
          <Text style={styles.fieldHint}>
            {name.trim().length} / {NAME_MAX_LENGTH}
          </Text>
        </View>

        {/* Email read-only */}
        <View style={styles.fieldGroup}>
          <Text style={styles.fieldLabel}>Email</Text>
          <View style={styles.emailRow}>
            <Text style={styles.emailValue} numberOfLines={1}>
              {account?.email ?? user?.email ?? ""}
            </Text>
            <Pill variant="info">
              {provider === "google"
                ? "via Google"
                : provider === "apple"
                  ? "via Apple"
                  : "via OAuth"}
            </Pill>
          </View>
          <Text style={styles.fieldHint}>
            Email is managed by your sign-in provider.
          </Text>
        </View>

        {/* #4420 — one action row: Delete account left, Save right. Save is
            always shown and enabled only with unsaved name edits (the avatar
            still auto-saves on pick). */}
        <View style={styles.actionRow}>
          <Button
            label="Delete account"
            onPress={handleDeleteAccount}
            variant="destructive"
            size="md"
            leadingIcon="trash"
          />
          <Button
            label={updating ? "Saving..." : "Save"}
            onPress={handleSave}
            variant="primary"
            size="md"
            disabled={!nameDirty || updating || uploadingPhoto}
          />
        </View>
        </View>
      </ScrollView>

      <View style={styles.toastWrap} pointerEvents="box-none">
        <Toast
          visible={toast.visible}
          kind="info"
          message={toast.message}
          onDismiss={() => setToast({ visible: false, message: "" })}
        />
      </View>

      {/* Cycle 16a J-X6 — permission settings dialog (DEC-098). Renders
          INSIDE consumer tree per feedback_rn_sub_sheet_must_render_inside_parent. */}
      <ConfirmDialog
        visible={photoGate.settingsDialogVisible}
        onClose={photoGate.dismissSettingsDialog}
        onConfirm={photoGate.openSettings}
        title={photoGate.dialogTitle}
        description={photoGate.dialogDescription}
        confirmLabel="Open Settings"
        cancelLabel="Not now"
      />
    </View>
  );
}

// ============================================================
// Chrome (shared between loading/error/loaded)
// ============================================================

interface ChromeRowProps {
  title: string;
  onBack: () => void;
}

const ChromeRow: React.FC<ChromeRowProps> = ({ title, onBack }) => (
  <View style={styles.chromeRow}>
    <IconChrome
      icon="close"
      size={36}
      onPress={onBack}
      accessibilityLabel="Back"
    />
    <Text style={styles.chromeTitle}>{title}</Text>
    <View style={styles.chromeRightSlot} />
  </View>
);

// ============================================================
// Styles
// ============================================================

const styles = StyleSheet.create({
  host: {
    flex: 1,
  },
  chromeRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: space[4],
    paddingTop: space[2],
    paddingBottom: space[2],
    gap: space[2],
  },
  chromeTitle: {
    flex: 1,
    fontSize: 17,
    fontWeight: "600",
    color: color.text1,
    letterSpacing: -0.2,
    textAlign: "center",
  },
  chromeRightSlot: {
    width: 36,
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    paddingHorizontal: space[4],
    paddingTop: space[6],
    gap: space[6],
  },
  loadingHost: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  emptyHost: {
    flex: 1,
    paddingTop: space[7] * 2,
  },

  // Avatar -----------------------------------------------------------
  avatarSection: {
    alignItems: "center",
    marginBottom: space[4],
  },
  avatarWrap: {
    width: 96,
    height: 96,
    borderRadius: 48,
    borderWidth: 2,
    borderColor: color.lineStrong,
    backgroundColor: color.fill.inset,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
    position: "relative",
  },
  avatarWrapPressed: {
    opacity: 0.7,
  },
  avatarImage: {
    width: "100%",
    height: "100%",
  },
  avatarFallback: {
    width: "100%",
    height: "100%",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: color.fill.tabOn,
  },
  avatarInitials: {
    fontSize: 36,
    fontWeight: "700",
    color: color.text1,
    letterSpacing: -0.5,
  },
  avatarOverlay: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: scrim.modal,
    alignItems: "center",
    justifyContent: "center",
  },
  avatarEditBadge: {
    position: "absolute",
    bottom: 0,
    left: 0,
    right: 0,
    backgroundColor: scrim.modal,
    paddingVertical: 6,
    alignItems: "center",
  },
  avatarEditText: {
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 0.8,
    color: color.text1,
    textTransform: "uppercase",
  },

  // Field groups -----------------------------------------------------
  fieldGroup: {
    gap: 6,
  },
  fieldLabel: {
    ...type.caption,
    fontWeight: "600",
    color: color.text2,
  },
  textInput: {
    fontSize: 15,
    color: color.text1,
    backgroundColor: color.fill.inset,
    borderWidth: 1,
    borderColor: color.line,
    borderRadius: radius.md,
    paddingHorizontal: space[4],
    paddingVertical: space[3],
    minHeight: size.input,
  },
  fieldHint: {
    fontSize: 11,
    color: color.text3,
    fontVariant: ["tabular-nums"],
  },
  emailRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[2],
    backgroundColor: color.fill.inset,
    borderWidth: 1,
    borderColor: color.line,
    borderRadius: radius.md,
    paddingHorizontal: space[4],
    paddingVertical: space[3],
    minHeight: size.input,
  },
  emailValue: {
    flex: 1,
    fontSize: 15,
    color: color.text2,
  },

  // Actions ----------------------------------------------------------
  actionRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "space-between",
    alignItems: "center",
    gap: space[3],
    marginTop: space[2],
  },
  formCol: {
    gap: space[6],
  },
  formPaneDesktop: {
    gap: space[6],
    width: "100%",
    maxWidth: size.modal,
    alignSelf: "center",
    padding: space[6],
    borderRadius: radius.xl,
    backgroundColor: color.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
  },

  // Toast ------------------------------------------------------------
  toastWrap: {
    position: "absolute",
    top: 80,
    left: 0,
    right: 0,
    zIndex: 100,
    elevation: 12,
  },
});
