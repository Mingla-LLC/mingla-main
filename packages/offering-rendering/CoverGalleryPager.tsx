// CoverGalleryPager — issue #868 [cover-gallery], Section M.1a (+ Pass 4 fixes),
// issue #4921 (the video page stays mounted).
//
// The pinned cover for the consumer detail screens (which hand-roll their own
// pinned cover behind a gorhom BottomSheetScrollView instead of mounting
// ParallaxCoverShell). It shows the hero sequence (the one owner is
// offeringHeroSequence.ts: cover, then gallery, then stop or day photos),
// controlled by a single `activeIndex` owned by the screen (shared with
// CoverGalleryRow and the HeroSwipeSurface).
//
// Pass 4 — DETERMINISTIC render (fixes "the cover never pages"). A horizontal
// paging ScrollView pinned BEHIND the vertical gorhom sheet could not lay out /
// scroll its pages (the sheet owns the scroll surface). We render the shown item
// from `activeIndex` directly: index 0 = the screen's EXISTING <EventCoverMedia>
// `coverNode` (video-capable); i = gallery[i-1] via EventCoverMedia.
//
// #4921 — page 0 is ALWAYS mounted. A non-zero page is drawn ON TOP of it
// (absolute fill), never instead of it, so the cover video keeps its player: the
// screen passes `playbackActive={coverIndex === 0 && !viewerOpen}`, the video
// pauses off page 0 and carries on from the same frame when the guest returns —
// no second download, no restart, no still-picture flash (I-4921-HERO-VIDEO-
// PAUSES-NOT-UNMOUNTS).
//
// Pass 4 — ON-DEVICE FINDING (Samsung, FIFA event): NO control ON the pinned
// cover is reachable. The swipe (#4921) therefore lives on the cover SPACER, in
// front of the sheet content (HeroSwipeSurface), and the row-cards tap too. No
// dead on-cover chevrons are drawn.
//
// Pure: react-native + @mingla/offering-rendering only (I-MOR-0827). Reuses the
// EXISTING EventCoverMedia; adds NO new presentation resolver.

import React from "react";
import {
  Animated,
  Easing,
  StyleSheet,
  View,
  useWindowDimensions,
} from "react-native";

import { EventCoverMedia } from "./EventCoverMedia";
import {
  buildHeroMediaAccessibleLabel,
  HeroMediaChangeAnnouncer,
} from "./heroMediaAccessibility";
import { type EventCoverMediaType, type OfferingGalleryImage } from "./types";
import { useReduceMotionPreference } from "./useReduceMotionPreference";

type PagerItem = OfferingGalleryImage & { stopIndex?: number };

// A page change settles in 320 ms, ease-out, from the side the guest swiped
// towards. Reduce motion: the change is instant. Returning to page 0 is instant
// too (the video was never unmounted, so nothing needs to arrive).
const PAGE_SETTLE_MS = 320;
const PAGE_SETTLE_EASING = Easing.bezier(0.33, 1, 0.68, 1);

export interface CoverGalleryPagerProps {
  /** sequence index 0 — the screen's EXISTING <EventCoverMedia> (unchanged, video-capable). */
  coverNode: React.ReactNode;
  /** sequence indices 1..N — image/GIF gallery items. */
  gallery: Array<OfferingGalleryImage & { stopIndex?: number }>;
  /** shown item: 0 = cover, i = gallery[i-1]. Owned by the screen (driven by the row). */
  activeIndex: number;
  onActiveIndexChange: (index: number) => void;
  heroAccessibilitySubject?: string | null;
  coverMediaAlt?: string | null;
  coverMediaType?: EventCoverMediaType | null;
  testID?: string;
}

export const CoverGalleryPager: React.FC<CoverGalleryPagerProps> = ({
  coverNode,
  gallery,
  activeIndex,
  // onActiveIndexChange is part of the controlled contract (the CoverGalleryRow
  // drives activeIndex); this deterministic renderer only READS activeIndex.
  onActiveIndexChange: _onActiveIndexChange,
  heroAccessibilitySubject = null,
  coverMediaAlt = null,
  coverMediaType = null,
  testID,
}) => {
  const lastIndex = gallery.length; // sequence indices are 0..gallery.length
  // Clamp defensively so a stale/out-of-range index never renders a blank cover.
  const clamped =
    activeIndex < 0 ? 0 : activeIndex > lastIndex ? lastIndex : activeIndex;
  const item = clamped === 0 ? undefined : gallery[clamped - 1];
  const accessibleLabel = buildHeroMediaAccessibleLabel({
    subject: heroAccessibilitySubject,
    mediaType: clamped === 0 ? coverMediaType : (item?.type ?? "image"),
    position: clamped + 1,
    total: gallery.length + 1,
    description: clamped === 0 ? coverMediaAlt : item?.alt,
    stopNumber:
      item !== undefined && typeof item.stopIndex === "number"
        ? item.stopIndex + 1
        : null,
  });

  const reduceMotion = useReduceMotionPreference();
  const { width: windowWidth } = useWindowDimensions();
  const slide = React.useRef(new Animated.Value(0)).current;
  const previousIndexRef = React.useRef(clamped);
  const previousItemRef = React.useRef<PagerItem | undefined>(item);
  // The page that was showing, kept underneath while the new one slides in, so
  // the paused video never shows through mid-slide.
  const [under, setUnder] = React.useState<PagerItem | null>(null);

  React.useLayoutEffect(() => {
    const previous = previousIndexRef.current;
    const previousItem = previousItemRef.current;
    previousIndexRef.current = clamped;
    previousItemRef.current = item;
    if (previous === clamped || clamped === 0 || reduceMotion) {
      slide.setValue(0);
      setUnder(null);
      return;
    }
    setUnder(previousItem ?? null);
    slide.setValue(clamped > previous ? windowWidth : -windowWidth);
    Animated.timing(slide, {
      toValue: 0,
      duration: PAGE_SETTLE_MS,
      easing: PAGE_SETTLE_EASING,
      useNativeDriver: true,
    }).start(() => setUnder(null));
    // item is derived from clamped + gallery; clamped is the trigger
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clamped]);

  return (
    <View style={styles.pager} testID={testID}>
      {/* #4921: page 0 (the cover, a video or a picture) is ALWAYS mounted. */}
      <View
        style={styles.page}
        testID={testID !== undefined ? `${testID}-page-cover` : undefined}
      >
        {coverNode}
      </View>
      {under === null ? null : (
        <View style={styles.pageOnTop} pointerEvents="none">
          <EventCoverMedia
            mediaUrl={under.url}
            mediaType={under.type ?? "image"}
            height="100%"
            width="100%"
          />
        </View>
      )}
      {/* A non-zero page is drawn on top of it, never instead of it. */}
      {item === undefined ? null : (
        <Animated.View
          style={[styles.pageOnTop, { transform: [{ translateX: slide }] }]}
          testID={testID !== undefined ? `${testID}-page-${clamped}` : undefined}
        >
          <EventCoverMedia
            mediaUrl={item.url}
            mediaType={item.type ?? "image"}
            accessibleLabel={accessibleLabel}
            height="100%"
            width="100%"
          />
        </Animated.View>
      )}
      <HeroMediaChangeAnnouncer
        activeIndex={clamped}
        accessibleLabel={accessibleLabel}
        testID={testID !== undefined ? `${testID}-announcement` : undefined}
      />
    </View>
  );
};

const styles = StyleSheet.create({
  pager: {
    width: "100%",
    height: "100%",
  },
  page: {
    width: "100%",
    height: "100%",
  },
  // Opaque, so the paused video under it never shows through a loading photo.
  pageOnTop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: "#000000",
  },
});

export default CoverGalleryPager;
