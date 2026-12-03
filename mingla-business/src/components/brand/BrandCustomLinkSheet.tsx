/**
 * #4737 — the Add / Edit link sheet for "Your links" (loaded on demand by
 * BrandCustomLinksSection).
 *
 * Fields: "Name people will see" (counter n / 40, cannot be typed past 40)
 * and "Link". The url is checked on blur and on submit, never per keystroke;
 * a bare domain shows https:// added on blur. Under the fields, a live preview
 * of the exact public row (CustomLinkRow from @mingla/brand-rendering). The
 * primary button stays disabled until both fields are valid.
 *
 * A social address (instagram.com, …) shows advice, not a block: "Add it to
 * your Instagram icon instead" moves it into that social field.
 * "Remove link" (edit only) sits at the bottom, away from Done.
 */
import React, { useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  createThemePalette,
  resolveTheme,
  type ThemeInput,
} from "@mingla/offering-rendering";
// #4737 rework (P1-1): types only. The rules and the public row arrive as
// `kit`, the links feature's lazy chunk (customLinksLoader), loaded together
// with this sheet; a static import would make two chunks share them.
import type {
  CustomLinkSocialPlatform,
  CustomLinkUrlError,
} from "@mingla/brand-rendering/customLinks";
import type { CustomLinksModule } from "@mingla/brand-rendering/customLinksLoader";

import { color, space, type } from "../../constants/designSystem";
import type { BrandCustomLink } from "../../types/brand";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { Sheet } from "../ui/Sheet";
import { SheetScrollLayout } from "../ui/SheetScrollLayout";

const URL_ERROR_COPY: Record<CustomLinkUrlError, string> = {
  empty: "Paste the link people should open.",
  insecure: "This link isn't secure. Use one that starts with https://",
  unsupported: "This doesn't look like a web link. Paste the full address.",
  invalid: "This doesn't look like a web link. Paste the full address.",
  too_long: "This link is too long.",
};
export const CUSTOM_LINK_LABEL_EMPTY_COPY = "Add a name people will see.";
export const CUSTOM_LINK_DUPLICATE_COPY = "You already have this link.";

const PLATFORM_NAME: Record<CustomLinkSocialPlatform, string> = {
  instagram: "Instagram",
  tiktok: "TikTok",
  x: "X",
  facebook: "Facebook",
  youtube: "YouTube",
  linkedin: "LinkedIn",
  threads: "Threads",
};

/** The url's verdict: the normalised url, or the copy to show. */
export const checkCustomLinkUrl = (
  kit: Pick<CustomLinksModule, "normalizeCustomLinkUrl" | "isDuplicateCustomLink">,
  raw: string,
  otherUrls: ReadonlyArray<string>,
): { ok: true; url: string } | { ok: false; message: string } => {
  const result = kit.normalizeCustomLinkUrl(raw);
  if (!result.ok) return { ok: false, message: URL_ERROR_COPY[result.reason] };
  if (kit.isDuplicateCustomLink(result.url, otherUrls)) {
    return { ok: false, message: CUSTOM_LINK_DUPLICATE_COPY };
  }
  return { ok: true, url: result.url };
};

export interface BrandCustomLinkSheetProps {
  /** The links feature's rules and public row (customLinksLoader). */
  kit: CustomLinksModule;
  visible: boolean;
  /** null ⇒ Add; a link ⇒ Edit. */
  initial: BrandCustomLink | null;
  /** Every other link's url, for the duplicate check. */
  otherUrls: string[];
  theme?: ThemeInput | null;
  onCancel: () => void;
  onSubmit: (link: BrandCustomLink) => void;
  /** Edit only: remove the link (the section offers Undo). */
  onRemove?: () => void;
  onMoveToSocial: (platform: CustomLinkSocialPlatform, url: string) => void;
}

export const BrandCustomLinkSheet: React.FC<BrandCustomLinkSheetProps> = ({
  kit,
  visible,
  initial,
  otherUrls,
  theme = null,
  onCancel,
  onSubmit,
  onRemove,
  onMoveToSocial,
}) => {
  const [label, setLabel] = useState<string>(initial?.label ?? "");
  const [url, setUrl] = useState<string>(initial?.url ?? "");
  const [labelError, setLabelError] = useState<string | null>(null);
  const [urlError, setUrlError] = useState<string | null>(null);
  // The social advice shows once the url has been checked (blur or submit).
  const [urlChecked, setUrlChecked] = useState<boolean>(initial !== null);

  const palette = useMemo(
    () => createThemePalette(resolveTheme(theme ?? null, null)),
    [theme],
  );

  const labelOk = kit.validateCustomLinkLabel(label);
  const urlVerdict = checkCustomLinkUrl(kit, url, otherUrls);
  const canSubmit = labelOk && urlVerdict.ok;
  const social = urlChecked && urlVerdict.ok ? kit.socialPlatformForUrl(urlVerdict.url) : null;
  const isEdit = initial !== null;

  const handleUrlBlur = (): void => {
    if (url.trim().length === 0) return;
    setUrlChecked(true);
    if (urlVerdict.ok) {
      setUrl(urlVerdict.url);
      setUrlError(null);
    } else {
      setUrlError(urlVerdict.message);
    }
  };

  const handleLabelBlur = (): void => {
    if (label.length > 0 && !labelOk) setLabelError(CUSTOM_LINK_LABEL_EMPTY_COPY);
  };

  const handleSubmit = (): void => {
    setUrlChecked(true);
    const nextLabelError = labelOk ? null : CUSTOM_LINK_LABEL_EMPTY_COPY;
    const nextUrlError = urlVerdict.ok ? null : urlVerdict.message;
    setLabelError(nextLabelError);
    setUrlError(nextUrlError);
    if (!labelOk || !urlVerdict.ok) return;
    onSubmit({ label: label.trim(), url: urlVerdict.url });
  };

  const previewUrl = urlVerdict.ok ? urlVerdict.url : null;
  const previewLabel = label.trim().length > 0 ? label.trim() : "Name people will see";

  return (
    <Sheet visible={visible} onClose={onCancel} snapPoint="full" testID="issue-4737-link-sheet">
      <SheetScrollLayout
        keyboardAware
        contentStyle={styles.content}
        footer={
          <View style={styles.footer}>
            <View style={styles.actionRow}>
              <View style={styles.actionCell}>
                <Button label="Cancel" variant="ghost" size="md" onPress={onCancel} fullWidth />
              </View>
              <View style={styles.actionCell}>
                <Button
                  label={isEdit ? "Done" : "Add link"}
                  variant="primary"
                  size="md"
                  onPress={handleSubmit}
                  disabled={!canSubmit}
                  fullWidth
                  testID="issue-4737-link-sheet-submit"
                />
              </View>
            </View>
            {onRemove !== undefined ? (
              <Pressable
                onPress={onRemove}
                accessibilityRole="button"
                accessibilityLabel={`Remove link ${initial?.label ?? ""}`.trim()}
                style={styles.removeBtn}
                testID="issue-4737-link-sheet-remove"
              >
                <Text style={styles.removeText}>Remove link</Text>
              </Pressable>
            ) : null}
          </View>
        }
      >
        <Text style={styles.title} accessibilityRole="header">
          {isEdit ? "Edit link" : "Add a link"}
        </Text>
        <View style={styles.field}>
          <Text style={styles.fieldLabel}>Name people will see</Text>
          <Input
            variant="text"
            value={label}
            onChangeText={(next) => {
              setLabel(next.slice(0, kit.CUSTOM_LINK_LABEL_MAX));
              if (labelError !== null) setLabelError(null);
            }}
            onBlur={handleLabelBlur}
            maxLength={kit.CUSTOM_LINK_LABEL_MAX}
            placeholder="Dinner menu"
            accessibilityLabel="Name people will see"
            error={labelError}
            testID="issue-4737-link-label"
          />
          <Text style={styles.counter} testID="issue-4737-link-label-counter">
            {`${label.length} / ${kit.CUSTOM_LINK_LABEL_MAX}`}
          </Text>
        </View>
        <View style={styles.field}>
          <Text style={styles.fieldLabel}>Link</Text>
          <Input
            variant="text"
            value={url}
            onChangeText={(next) => {
              setUrl(next);
              if (urlError !== null) setUrlError(null);
            }}
            onBlur={handleUrlBlur}
            placeholder="https://"
            leadingIcon="link"
            accessibilityLabel="Link"
            error={urlError}
            testID="issue-4737-link-url"
          />
        </View>
        {social !== null && urlVerdict.ok ? (
          <View style={styles.socialNote} testID="issue-4737-link-social-note">
            <Text style={styles.socialText}>
              {`This looks like your ${PLATFORM_NAME[social]}.`}
            </Text>
            <Button
              label={`Add it to your ${PLATFORM_NAME[social]} icon instead`}
              variant="secondary"
              size="sm"
              onPress={() => onMoveToSocial(social, urlVerdict.url)}
              testID="issue-4737-link-move-to-social"
            />
          </View>
        ) : null}
        <View style={styles.previewWrap}>
          <Text style={styles.fieldLabel}>Preview</Text>
          <View style={[styles.previewSurface, { backgroundColor: palette.page }]}>
            <kit.CustomLinkRow
              link={{ label: previewLabel, url: previewUrl ?? "https://example.com" }}
              palette={palette}
              testID="issue-4737-link-preview"
            />
          </View>
        </View>
      </SheetScrollLayout>
    </Sheet>
  );
};

const styles = StyleSheet.create({
  content: {
    paddingTop: space[6],
    paddingBottom: space[7],
    gap: space[4],
  },
  title: {
    fontSize: type.h2.fontSize,
    lineHeight: type.h2.lineHeight,
    fontWeight: "700",
    color: color.text1,
  },
  field: {
    gap: space[2],
  },
  fieldLabel: {
    fontSize: type.caption.fontSize,
    lineHeight: type.caption.lineHeight,
    fontWeight: "700",
    color: color.text2,
  },
  counter: {
    alignSelf: "flex-end",
    fontSize: type.caption.fontSize,
    lineHeight: type.caption.lineHeight,
    color: color.text3,
  },
  socialNote: {
    gap: space[2],
    padding: space[3],
    borderRadius: 12,
    backgroundColor: color.infoTint,
  },
  socialText: {
    fontSize: type.caption.fontSize,
    lineHeight: type.caption.lineHeight,
    color: color.infoText,
  },
  previewWrap: {
    gap: space[2],
  },
  previewSurface: {
    borderRadius: 16,
    padding: space[3],
  },
  footer: {
    gap: space[3],
  },
  actionRow: {
    flexDirection: "row",
    gap: space[2],
  },
  actionCell: {
    flex: 1,
  },
  removeBtn: {
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  removeText: {
    fontSize: type.body.fontSize,
    fontWeight: "700",
    color: color.errorText,
  },
});
