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
  StyleSheet,
  View,
  useWindowDimensions,
} from "react-native";

import { EventCoverMedia } from "./EventCoverMedia";
import {
  buildHeroMediaAccessibleLabel,
  HeroMediaChangeAnnouncer,
} from "./heroMediaAccessibility";
import { heroCoverPageShift } from "./offeringHeroSequence";
import { type EventCoverMediaType, type OfferingGalleryImage } from "./types";

type PagerItem = OfferingGalleryImage & { stopIndex?: number };

// #4921: the cover follows the finger. The surface that owns the gesture
// (HeroSwipeSurface) writes the live drag into `dragX` (React Native core Animated,
// no new dependency) and animates the settle; this pager only DRAWS: the current
// page moves with the finger and the neighbour page rides in beside it.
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
  /** Live horizontal drag in points (negative = finger moving left). Owned by the swipe surface. */
  dragX?: Animated.Value;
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
  dragX,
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

  const { width: windowWidth } = useWindowDimensions();
  const fallbackDrag = React.useRef(new Animated.Value(0)).current;
  const drag = dragX ?? fallbackDrag;
  // Which side the finger is leaning (-1 = left, so the NEXT page rides in). Only a
  // sign change is state; the motion itself is the animated value.
  const [lean, setLean] = React.useState<-1 | 0 | 1>(0);
  React.useEffect(() => {
    const id = drag.addListener(({ value }) => {
      const next = value < 0 ? -1 : value > 0 ? 1 : 0;
      setLean((current) => (current === next ? current : next));
    });
    return () => drag.removeListener(id);
  }, [drag]);
  // #4921 P1-1 — page 0 (the cover, often a video) is drawn through ONE stable
  // node for the pager's whole life: drag + coverShift. It never swaps transform
  // nodes. Swapping the transform of a mounted view from one Animated node to
  // another (behindLeft -> drag) while the drag had just settled on the native
  // driver left iOS drawing page 0 at a stale off-screen translate: the swipe back
  // to the video showed a black cover while the player played underneath (Android
  // re-applied the value and was fine). With one node, the sum is continuous
  // across a commit (a swipe back ends at drag +width, shift -width = 0).
  const coverShift = React.useRef(
    new Animated.Value(heroCoverPageShift(clamped, windowWidth)),
  ).current;
  const coverTranslate = React.useMemo(
    () => Animated.add(drag, coverShift),
    [drag, coverShift],
  );
  // A new page is committed (swipe or row tap, either direction): the drag is
  // spent and the new page is at rest at translateX 0.
  React.useLayoutEffect(() => {
    drag.setValue(0);
    coverShift.setValue(heroCoverPageShift(clamped, windowWidth));
    setLean(0);
  }, [clamped, drag, coverShift, windowWidth]);

  const behindLeft = React.useMemo(
    () => Animated.add(drag, new Animated.Value(-windowWidth)),
    [drag, windowWidth],
  );
  const beside = React.useMemo(
    () => Animated.add(drag, new Animated.Value(windowWidth)),
    [drag, windowWidth],
  );
  const neighbourIndex = lean === -1 ? clamped + 1 : lean === 1 ? clamped - 1 : -1;
  const neighbour: PagerItem | undefined =
    neighbourIndex >= 1 && neighbourIndex <= gallery.length
      ? gallery[neighbourIndex - 1]
      : undefined;
  // Page 0 moves with the finger when it is the shown page, and slides in from the
  // left when it is the page being revealed from page 1 (coverTranslate above).

  return (
    <View style={styles.pager} testID={testID}>
      {/* #4921: page 0 (the cover, a video or a picture) is ALWAYS mounted. */}
      <Animated.View
        style={[styles.page, { transform: [{ translateX: coverTranslate }] }]}
        testID={testID !== undefined ? `${testID}-page-cover` : undefined}
      >
        {coverNode}
      </Animated.View>
      {/* A non-zero page is drawn on top of it, never instead of it. */}
      {item === undefined ? null : (
        <Animated.View
          style={[styles.pageOnTop, { transform: [{ translateX: drag }] }]}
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
      {neighbour === undefined ? null : (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.pageOnTop,
            { transform: [{ translateX: lean === -1 ? beside : behindLeft }] },
          ]}
        >
          <EventCoverMedia
            mediaUrl={neighbour.url}
            mediaType={neighbour.type ?? "image"}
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
