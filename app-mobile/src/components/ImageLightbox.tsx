import React, { useRef, useState, useCallback, useEffect } from 'react';
import {
  AccessibilityInfo,
  Modal,
  View,
  Text,
  ScrollView,
  TouchableOpacity,
  StyleSheet,
  useWindowDimensions,
  NativeScrollEvent,
  NativeSyntheticEvent,
  StatusBar,
} from 'react-native';
import {
  Gesture,
  GestureDetector,
  GestureHandlerRootView,
} from 'react-native-gesture-handler';
import Animated, {
  Easing,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';
import { OfferingRoutedImage } from '@mingla/offering-rendering/useOfferingImageUri';
import { Image as ExpoImage } from 'expo-image';
import { isStoredGifFile } from './chat/chatMediaPalette';
import { Icon } from './ui/Icon';
import { useTranslation } from 'react-i18next';
import {
  LIGHTBOX_MIN_ZOOM,
  clampLightboxZoom,
  lightboxBackdropOpacity,
  lightboxPanLimit,
  nextLightboxDoubleTapZoom,
  shouldDismissLightbox,
} from './imageLightboxMath';

interface ImageLightboxProps {
  images: string[];
  initialIndex: number;
  visible: boolean;
  onClose: () => void;
  /**
   * issue #4921 — optional line under the count, e.g. "Stop 1 · Kizomba Studio".
   * Also read with each photo: "Photo 2 of 4, Stop 1 · Kizomba Studio".
   */
  title?: string | null;
}

const ZOOM_TIMING_MS = 220;
const EASE_OUT = Easing.bezier(0.33, 1, 0.68, 1);

/**
 * One photo: pinch 1x to 4x, double-tap 1x <-> 2.5x, pan while zoomed, and a swipe
 * down (1x only) that follows the finger, fades the black behind it and closes
 * past 120 pt or 800 pt/s. Paging between photos and the swipe-down both switch
 * off while zoomed (the parent reads `onZoomChange`).
 */
function LightboxPage({
  uri,
  width,
  height,
  label,
  zoomed,
  active,
  reduceMotion,
  backdrop,
  onZoomChange,
  onDismiss,
}: {
  uri: string;
  width: number;
  height: number;
  label: string;
  zoomed: boolean;
  active: boolean;
  reduceMotion: boolean;
  backdrop: SharedValue<number>;
  onZoomChange: (zoomed: boolean) => void;
  onDismiss: () => void;
}): React.ReactElement {
  const scale = useSharedValue(1);
  const savedScale = useSharedValue(1);
  const tx = useSharedValue(0);
  const ty = useSharedValue(0);
  const savedTx = useSharedValue(0);
  const savedTy = useSharedValue(0);
  const dragY = useSharedValue(0);

  // A page that is no longer the current one goes back to 1x.
  useEffect(() => {
    if (active) return;
    scale.value = 1;
    savedScale.value = 1;
    tx.value = 0;
    ty.value = 0;
    savedTx.value = 0;
    savedTy.value = 0;
    dragY.value = 0;
  }, [active, scale, savedScale, tx, ty, savedTx, savedTy, dragY]);

  // issue #4921 P0-2 — every gesture callback below runs on the UI thread as a
  // Reanimated worklet. Anything it calls must be a worklet too (the helpers in
  // imageLightboxMath.ts and `settle` carry the directive; withTiming / withSpring
  // are worklets), and every JS-only call (onClose, onZoomChange, state setters)
  // goes through runOnJS. A plain JS call there throws inside the worklet and
  // aborts the app (the swipe-down-to-close SIGABRT). Guarded by
  // issue_4921_image_lightbox_worklets.implementor.test.ts.
  const settle = (to: number): number => {
    'worklet';
    return reduceMotion ? to : withTiming(to, { duration: ZOOM_TIMING_MS, easing: EASE_OUT });
  };

  const pinch = Gesture.Pinch()
    .onUpdate((e) => {
      scale.value = clampLightboxZoom(savedScale.value * e.scale);
    })
    .onEnd(() => {
      const next = clampLightboxZoom(scale.value);
      savedScale.value = next;
      if (next <= LIGHTBOX_MIN_ZOOM) {
        tx.value = settle(0);
        ty.value = settle(0);
        savedTx.value = 0;
        savedTy.value = 0;
      }
      runOnJS(onZoomChange)(next > LIGHTBOX_MIN_ZOOM);
    });

  const doubleTap = Gesture.Tap()
    .numberOfTaps(2)
    .onEnd(() => {
      const next = nextLightboxDoubleTapZoom(scale.value);
      scale.value = settle(next);
      savedScale.value = next;
      tx.value = settle(0);
      ty.value = settle(0);
      savedTx.value = 0;
      savedTy.value = 0;
      runOnJS(onZoomChange)(next > LIGHTBOX_MIN_ZOOM);
    });

  // Moves around the photo while zoomed (the swipe-down below is off then).
  const zoomPan = Gesture.Pan()
    .enabled(zoomed)
    .onUpdate((e) => {
      const limitX = lightboxPanLimit(width, scale.value);
      const limitY = lightboxPanLimit(height * 0.7, scale.value);
      tx.value = Math.max(-limitX, Math.min(limitX, savedTx.value + e.translationX));
      ty.value = Math.max(-limitY, Math.min(limitY, savedTy.value + e.translationY));
    })
    .onEnd(() => {
      savedTx.value = tx.value;
      savedTy.value = ty.value;
    });

  // Swipe down to close, 1x only.
  const dismissPan = Gesture.Pan()
    .enabled(!zoomed)
    .activeOffsetY(20)
    .failOffsetX([-15, 15])
    .onUpdate((e) => {
      dragY.value = Math.max(0, e.translationY);
      backdrop.value = lightboxBackdropOpacity(dragY.value);
    })
    .onEnd((e) => {
      if (
        shouldDismissLightbox({
          translationY: e.translationY,
          velocityY: e.velocityY,
          zoom: scale.value,
        })
      ) {
        runOnJS(onDismiss)();
        return;
      }
      dragY.value = reduceMotion ? 0 : withSpring(0, { damping: 20, stiffness: 220 });
      backdrop.value = reduceMotion ? 1 : withTiming(1, { duration: 160 });
    });

  const gesture = Gesture.Simultaneous(doubleTap, pinch, zoomPan, dismissPan);

  const imageStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: tx.value },
      { translateY: ty.value + dragY.value },
      { scale: scale.value },
    ],
  }));

  return (
    <GestureDetector gesture={gesture}>
      <Animated.View
        style={[styles.imageContainer, { width, height }, imageStyle]}
        accessible
        accessibilityRole="image"
        accessibilityLabel={label}
      >
        {isStoredGifFile(uri) ? (
          // #4969: a GIF animates through expo-image (React Native's Image does not on Android).
          <ExpoImage
            source={{ uri }}
            style={{ width, height: height * 0.7 }}
            contentFit="contain"
            autoplay
            accessible={false}
          />
        ) : (
          <OfferingRoutedImage
            source={{ uri }}
            style={{ width, height: height * 0.7 }}
            resizeMode="contain"
            accessible={false}
          />
        )}
      </Animated.View>
    </GestureDetector>
  );
}

export function ImageLightbox({ images, initialIndex, visible, onClose, title }: ImageLightboxProps): React.ReactElement | null {
  const { t } = useTranslation(['modals', 'common']);
  // issue #4921: the live window size, so pages resize on rotation and fold.
  const { width, height } = useWindowDimensions();
  const scrollRef = useRef<ScrollView>(null);
  const [currentIndex, setCurrentIndex] = useState(initialIndex);
  const [zoomed, setZoomed] = useState(false);
  const [reduceMotion, setReduceMotion] = useState(false);
  const backdrop = useSharedValue(1);
  const announcedIndexRef = useRef<number | null>(null);

  useEffect(() => {
    let mounted = true;
    AccessibilityInfo.isReduceMotionEnabled().then((enabled) => {
      if (mounted) setReduceMotion(enabled);
    });
    return () => {
      mounted = false;
    };
  }, []);

  // Reset to initialIndex when lightbox opens
  useEffect(() => {
    if (visible) {
      setCurrentIndex(initialIndex);
      setZoomed(false);
      backdrop.value = 1;
      announcedIndexRef.current = initialIndex;
      // Scroll to the initial image after layout
      setTimeout(() => {
        scrollRef.current?.scrollTo({ x: initialIndex * width, animated: false });
      }, 50);
    }
    // width is read once at open; a later resize re-pages through onLayout below
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, initialIndex]);

  const pageLabel = useCallback(
    (index: number): string => {
      const base = `Photo ${index + 1} of ${images.length}`;
      return title !== undefined && title !== null && title.length > 0 ? `${base}, ${title}` : base;
    },
    [images.length, title],
  );

  const goTo = useCallback(
    (index: number): void => {
      if (index < 0 || index >= images.length) return;
      scrollRef.current?.scrollTo({ x: index * width, animated: !reduceMotion });
      setCurrentIndex(index);
    },
    [images.length, reduceMotion, width],
  );

  // Announce each page change (not the first page on open).
  useEffect(() => {
    if (!visible) return;
    if (announcedIndexRef.current === currentIndex) return;
    announcedIndexRef.current = currentIndex;
    AccessibilityInfo.announceForAccessibility(pageLabel(currentIndex));
  }, [currentIndex, pageLabel, visible]);

  const handleScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const offsetX = event.nativeEvent.contentOffset.x;
    const index = Math.round(offsetX / width);
    if (index >= 0 && index < images.length && index !== currentIndex) {
      setCurrentIndex(index);
    }
  }, [currentIndex, images.length, width]);

  const backdropStyle = useAnimatedStyle(() => ({ opacity: backdrop.value }));

  if (!visible || images.length === 0) return null;

  const hasTitle = title !== undefined && title !== null && title.length > 0;

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <StatusBar barStyle="light-content" backgroundColor="rgba(0,0,0,0.95)" />
      {/* Gestures inside an Android Modal need their own root. */}
      <GestureHandlerRootView style={styles.root}>
        <View style={styles.overlay} accessibilityViewIsModal>
          <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.backdrop, backdropStyle]} />
          {/* Close button */}
          <TouchableOpacity
            style={styles.closeButton}
            onPress={onClose}
            hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
            accessibilityLabel={t('modals:image_lightbox.close_label')}
            accessibilityRole="button"
          >
            <Icon name="close" size={24} color="#ffffff" />
          </TouchableOpacity>

          {/* Photo counter pill — top left ("2 of 4"), with the optional title under it */}
          <View style={styles.counterBlock} pointerEvents="none">
            <View style={styles.counterPill}>
              <Icon name="images-outline" size={12} color="#ffffff" />
              <Text style={styles.counterText}>
                {t('modals:image_lightbox.position', { index: currentIndex + 1, total: images.length })}
              </Text>
            </View>
            {hasTitle ? (
              <Text style={styles.titleText} numberOfLines={1}>
                {title}
              </Text>
            ) : null}
          </View>

          {/* Scrollable images. Paging is off while a photo is zoomed. */}
          <ScrollView
            ref={scrollRef}
            horizontal
            pagingEnabled
            scrollEnabled={!zoomed}
            showsHorizontalScrollIndicator={false}
            onScroll={handleScroll}
            scrollEventThrottle={16}
            decelerationRate="fast"
            bounces={false}
            contentOffset={{ x: initialIndex * width, y: 0 }}
            style={styles.scrollView}
            accessible
            accessibilityRole="adjustable"
            accessibilityLabel={pageLabel(currentIndex)}
            accessibilityValue={{ text: t('modals:image_lightbox.position', { index: currentIndex + 1, total: images.length }) }}
            accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
            onAccessibilityAction={(event) => {
              if (event.nativeEvent.actionName === 'increment') goTo(currentIndex + 1);
              if (event.nativeEvent.actionName === 'decrement') goTo(currentIndex - 1);
            }}
          >
            {/*
              PER-SLIDE LAZY LOAD — #1605 rework.

              `StopImageGallery` (deleted this wave) mounted an `<Image>` only for
              the current page and its immediate neighbours, so a five-photo stop
              decoded at most three. Its photos now open HERE instead, and this
              lightbox mounted every page at once — full-screen `resizeMode:
              "contain"` decodes, all of them, the moment it becomes visible. That
              is the one capability of the deleted component that its replacement
              did not carry, so it is carried here.

              The window is ±1, which is what makes it invisible: the neighbour is
              already decoded before a paging swipe can reach it, and `bounces` is
              off so nothing past ±1 can come into view without a scroll event
              first. Off-window pages keep their full width, so the scroll offsets
              and the initial `contentOffset` are unchanged.
            */}
            {images.map((uri, index) => (
              <View key={`${uri}-${index}`} style={[styles.imageContainer, { width, height }]}>
                {Math.abs(index - currentIndex) <= 1 ? (
                  <LightboxPage
                    uri={uri}
                    width={width}
                    height={height}
                    label={pageLabel(index)}
                    zoomed={zoomed && index === currentIndex}
                    active={index === currentIndex}
                    reduceMotion={reduceMotion}
                    backdrop={backdrop}
                    onZoomChange={setZoomed}
                    onDismiss={onClose}
                  />
                ) : null}
              </View>
            ))}
          </ScrollView>

          {/* Dot indicators */}
          {images.length > 1 && (
            <View style={styles.dotsRow} pointerEvents="none">
              {images.map((_, index) => (
                <View
                  key={index}
                  style={[
                    styles.dot,
                    index === currentIndex ? styles.dotActive : styles.dotInactive,
                  ]}
                />
              ))}
            </View>
          )}
        </View>
      </GestureHandlerRootView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  overlay: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  // The black behind the photo; it fades with a swipe-down (opacity is animated).
  backdrop: {
    backgroundColor: 'rgba(0,0,0,0.95)',
  },
  closeButton: {
    position: 'absolute',
    top: 54,
    right: 20,
    zIndex: 10,
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: 'rgba(255,255,255,0.15)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  counterBlock: {
    position: 'absolute',
    top: 58,
    left: 20,
    right: 72,
    zIndex: 10,
    alignItems: 'flex-start',
    gap: 6,
  },
  counterPill: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(255,255,255,0.15)',
    borderRadius: 12,
    paddingHorizontal: 10,
    paddingVertical: 5,
    gap: 5,
  },
  counterText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#ffffff',
  },
  titleText: {
    fontSize: 13,
    fontWeight: '600',
    color: 'rgba(255,255,255,0.8)',
    maxWidth: '100%',
  },
  scrollView: {
    flex: 1,
  },
  imageContainer: {
    justifyContent: 'center',
    alignItems: 'center',
  },
  dotsRow: {
    position: 'absolute',
    bottom: 50,
    left: 0,
    right: 0,
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    gap: 6,
  },
  dot: {
    borderRadius: 4,
    height: 6,
  },
  dotActive: {
    width: 20,
    backgroundColor: '#ffffff',
  },
  dotInactive: {
    width: 6,
    backgroundColor: 'rgba(255, 255, 255, 0.4)',
  },
});
