// CoverGalleryRow — issue #868 [cover-gallery].
//
// The body's FIRST row: a horizontally-scrolling strip of rounded cards over the
// FULL hero sequence [cover] ++ gallery. Card 0 = the primary COVER (its poster
// when the cover is a video, via the existing deriveCoverPosterUrl — no edit to
// that helper); cards 1..N = the ADDITIONAL image/GIF gallery items. Tapping a
// card swaps the shown hero item (onSelect); the active card is ringed AND badged
// (WCAG: state via ≥2 signals, never color alone). Lives inside the scrolling
// body so it scrolls away over the pinned pager (parallax unchanged).
//
// Constitution #9: gallery.length < 1 ⇒ renders NOTHING (no additional photos =
// no row; the single cover renders exactly as today).
//
// Pure: react-native + react-native-svg + @mingla/offering-rendering only
// (I-MOR-0827-PACKAGE-ISOLATION). Reuses deriveCoverPosterUrl; adds NO new
// presentation resolver.

import React, { useEffect, useRef } from "react";
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from "react-native";
import Svg, { Path } from "react-native-svg";

import { deriveCoverPosterUrl } from "./coverMediaPresentation";
import { type ThemePalette } from "./themePalette";
import { type OfferingGalleryImage } from "./types";
// issue #4518 — thumbnails take the picture road (one fallback).
import { OfferingRoutedImage } from "./useOfferingImageUri";
import { accentFill, accentOutline } from "./themeAccentStyle";
import { useReduceMotionPreference } from "./useReduceMotionPreference";

export interface CoverGalleryRowProps {
  /** Hero sequence index 0 — the primary cover (image OR video OR gif). */
  cover: { url: string | null; type: "image" | "video" | "gif" | null };
  /** ADDITIONAL image/GIF items, hero sequence indices 1..N. */
  gallery: OfferingGalleryImage[];
  /** The shown hero item: 0 = cover, i = gallery[i-1]. Single-owner state. */
  activeIndex: number;
  /** Tap a card → swap the shown item. */
  onSelect: (index: number) => void;
  palette: ThemePalette;
  variant?: "phone" | "desktop";
  testID?: string;
}

const CARD = {
  phone: { width: 64, height: 48 },
  desktop: { width: 88, height: 56 },
} as const;
const ROW_GAP = 8;

// RNW promotes aria-disabled on its semantic <button> host to the native
// disabled attribute. Keep Pressable as the single activation owner, but let a
// real child button own web focus and ARIA so current-item state never drops
// the browser focus that selected it.
const WEB_BUTTON_BASE_STYLE: React.CSSProperties = {
  alignContent: "flex-start",
  alignItems: "stretch",
  appearance: "none",
  borderStyle: "solid",
  boxSizing: "border-box",
  cursor: "pointer",
  display: "flex",
  flexBasis: "auto",
  flexDirection: "column",
  flexShrink: 0,
  listStyle: "none",
  margin: 0,
  minHeight: 0,
  minWidth: 0,
  padding: 0,
  position: "relative",
  textDecoration: "none",
  touchAction: "manipulation",
  zIndex: 0,
};

type WebInlineRect = { left: number; right: number };
type WebGalleryScrollOwner = {
  getBoundingClientRect: () => WebInlineRect;
  scrollLeft: number;
};
type WebGalleryFocusTarget = {
  closest?: (selector: string) => WebGalleryScrollOwner | null;
  getBoundingClientRect?: () => WebInlineRect;
};
type WebGalleryFocusEvent = { currentTarget: WebGalleryFocusTarget };

const WEB_GALLERY_SELECTOR =
  '[role="group"][aria-label="Choose cover photo"]';
const WEB_GALLERY_BUTTON_SELECTOR =
  'button[data-mingla-cover-gallery-button="true"]';
const WEB_GALLERY_FOCUS_CSS = `
${WEB_GALLERY_BUTTON_SELECTOR}:focus-visible {
  outline: none;
  box-shadow: inset 0 0 0 2px #FFFFFF, inset 0 0 0 4px #000000;
}
@media (forced-colors: active) {
  ${WEB_GALLERY_BUTTON_SELECTOR}:focus-visible {
    box-shadow: none;
    outline: 2px solid Highlight;
    outline-offset: -2px;
    forced-color-adjust: auto;
  }
}
`;
// Keep the established two-pixel local reveal margin for right-edge focus and
// fractional-layout rounding. The inset indicator itself consumes no layout
// space and first-edge focus remains valid at scrollLeft zero.
const WEB_FOCUS_HALO_PX = 2;

const keepFocusedGalleryButtonInlineVisible = (
  event: WebGalleryFocusEvent,
): void => {
  const target = event.currentTarget;
  const buttonRect = target.getBoundingClientRect?.();
  const scrollOwner = target.closest?.(WEB_GALLERY_SELECTOR);
  if (
    buttonRect === undefined ||
    scrollOwner === null ||
    scrollOwner === undefined
  ) {
    return;
  }

  const ownerRect = scrollOwner.getBoundingClientRect();
  const rightOverrun = buttonRect.right + WEB_FOCUS_HALO_PX - ownerRect.right;
  const leftOverrun = ownerRect.left - (buttonRect.left - WEB_FOCUS_HALO_PX);

  // Own only the inline axis. scrollIntoView would also move the public page
  // vertically, which is outside this horizontal gallery's responsibility.
  if (rightOverrun > 0) {
    scrollOwner.scrollLeft += Math.ceil(rightOverrun);
    return;
  }
  if (leftOverrun > 0) {
    scrollOwner.scrollLeft = Math.max(
      0,
      scrollOwner.scrollLeft - Math.ceil(leftOverrun),
    );
  }
};

const opaqueTileBg = (palette: ThemePalette): string =>
  Platform.select({ android: "#1A1A1C", default: palette.card }) ??
  palette.card;

const PlayBadge: React.FC = () => (
  <View style={styles.playBadge} pointerEvents="none" testID="cover-play-badge">
    <Svg width={12} height={12} viewBox="0 0 24 24" fill="none">
      <Path d="M8 5v14l11-7z" fill="#FFFFFF" />
    </Svg>
  </View>
);

// Active-card SECOND signal (ring is the first): a small check dot, so the
// selected state is never color-alone (WCAG). Mirrors CoverPicker's selectedBadge.
const CheckBadge: React.FC<{ palette: ThemePalette }> = ({ palette }) => (
  <View
    style={[styles.checkBadge, accentFill(palette)]}
    pointerEvents="none"
    testID="cover-active-check"
  >
    <Svg width={10} height={10} viewBox="0 0 24 24" fill="none">
      <Path
        d="M5 13l4 4L19 7"
        stroke={palette.accentText}
        strokeWidth={3}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  </View>
);

export const CoverGalleryRow: React.FC<CoverGalleryRowProps> = ({
  cover,
  gallery,
  activeIndex,
  onSelect,
  palette,
  variant = "phone",
  testID,
}) => {
  // issue #4921 — the row scrolls itself so the active card is in view (a swipe on
  // the cover moves the active card; it must never leave the visible strip). The
  // scroll is not animated when the guest prefers reduced motion.
  const scrollRef = useRef<ScrollView | null>(null);
  const reduceMotion = useReduceMotionPreference();
  useEffect(() => {
    if (Platform.OS === "web") return; // web keeps its own focus-follow scrolling
    const card = CARD[variant];
    const x = Math.max(0, activeIndex * (card.width + ROW_GAP) - card.width);
    scrollRef.current?.scrollTo({ x, y: 0, animated: !reduceMotion });
  }, [activeIndex, reduceMotion, variant]);

  // Constitution #9 — no ADDITIONAL images ⇒ zero nodes (no empty frame).
  // issue #4921: the row shows whenever the hero sequence has 2 or more items.
  if (gallery.length < 1) return null;

  const size = CARD[variant];
  const isCoverVideo = cover.type === "video";
  // Card 0 thumbnail: video → derived poster (no eager video); image/gif → the url.
  const coverThumbUrl = isCoverVideo
    ? deriveCoverPosterUrl(cover.url)
    : cover.url;

  const renderCard = (
    index: number,
    thumbUrl: string | null,
    a11yLabel: string,
    showPlay: boolean,
  ): React.ReactNode => {
    const active = index === activeIndex;
    const cardContents = (
      <>
        {thumbUrl !== null ? (
          <OfferingRoutedImage
            source={{ uri: thumbUrl }}
            style={styles.cardImage}
            resizeMode="cover"
            accessibilityIgnoresInvertColors
          />
        ) : null}
        {showPlay ? <PlayBadge /> : null}
        {active ? <CheckBadge palette={palette} /> : null}
      </>
    );
    const selectCard = active ? undefined : () => onSelect(index);

    if (Platform.OS === "web") {
      return (
        <Pressable
          key={`cover-gallery-card-${index}`}
          onPress={selectCard}
          {...{ accessibilityDisabled: active }}
          accessibilityState={undefined}
          tabIndex={-1}
          style={[
            styles.webPressTarget,
            { width: size.width, height: size.height },
          ]}
        >
          {React.createElement(
            "button",
            {
              type: "button",
              role: "button",
              "aria-disabled": active ? true : undefined,
              "aria-label": a11yLabel,
              "data-mingla-cover-gallery-button": "true",
              tabIndex: 0,
              onFocus: keepFocusedGalleryButtonInlineVisible,
              "data-testid":
                testID !== undefined ? `${testID}-card-${index}` : undefined,
              style: {
                ...WEB_BUTTON_BASE_STYLE,
                width: "100%",
                height: "100%",
                overflow: "hidden",
                borderRadius: 12,
                backgroundColor: opaqueTileBg(palette),
                ...(active
                  ? accentOutline(palette, { opaqueBackground: opaqueTileBg(palette) })
                  : { borderColor: palette.panelBorder }),
                borderWidth: active ? 2 : 1,
              },
            },
            cardContents,
          )}
        </Pressable>
      );
    }

    return (
      <Pressable
        key={`cover-gallery-card-${index}`}
        onPress={() => onSelect(index)}
        accessibilityRole="imagebutton"
        accessibilityState={{ selected: active }}
        accessibilityLabel={a11yLabel + (active ? ", selected" : "")}
        testID={testID !== undefined ? `${testID}-card-${index}` : undefined}
        style={[
          styles.card,
          {
            width: size.width,
            height: size.height,
            backgroundColor: opaqueTileBg(palette),
            ...(active
                  ? accentOutline(palette, { opaqueBackground: opaqueTileBg(palette) })
                  : { borderColor: palette.panelBorder }),
            borderWidth: active ? 2 : 1,
          },
        ]}
      >
        {cardContents}
      </Pressable>
    );
  };

  return (
    <ScrollView
      ref={scrollRef}
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={styles.rowContent}
      style={styles.row}
      role={Platform.OS === "web" ? "group" : undefined}
      accessibilityLabel={
        Platform.OS === "web" ? "Choose cover photo" : "Cover photos"
      }
      testID={testID}
    >
      {Platform.OS === "web"
        ? React.createElement("style", null, WEB_GALLERY_FOCUS_CSS)
        : null}
      {/* Card 0 — the primary cover (▶ only when it is a video). */}
      {renderCard(
        0,
        coverThumbUrl,
        isCoverVideo ? "Cover, video" : "Cover",
        isCoverVideo,
      )}
      {/* Cards 1..N — the additional image/GIF gallery items. */}
      {gallery.map((item, i) =>
        renderCard(
          i + 1,
          typeof item.url === "string" && item.url.length > 0 ? item.url : null,
          `Photo ${i + 1} of ${gallery.length}`,
          false,
        ),
      )}
      {Platform.OS === "web" ? (
        <View
          aria-hidden
          pointerEvents="none"
          style={styles.webFocusScrollExtent}
        />
      ) : null}
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  row: {
    marginBottom: 16,
  },
  rowContent: {
    flexDirection: "row",
    gap: ROW_GAP,
    paddingVertical: 2,
  },
  webPressTarget: {
    flexShrink: 0,
  },
  // Positive overflow extends only the horizontal scroll range. It gives the
  // final focused button the established two-pixel local reveal margin without
  // adding a flex item, padding, gap, or any visible/layout geometry.
  webFocusScrollExtent: {
    position: "absolute",
    right: -WEB_FOCUS_HALO_PX,
    width: WEB_FOCUS_HALO_PX,
    height: 1,
  },
  card: {
    borderRadius: 12,
    overflow: "hidden",
  },
  cardImage: {
    width: "100%",
    height: "100%",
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
    backgroundColor: "rgba(0,0,0,0.6)",
  },
  checkBadge: {
    position: "absolute",
    top: 3,
    right: 3,
    width: 16,
    height: 16,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: "#FFFFFF",
  },
});

export default CoverGalleryRow;
