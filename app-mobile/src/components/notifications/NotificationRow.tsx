/**
 * #4931 — one row of the notifications list, closed and open.
 *
 * Text here is never cut: no line limits, and nothing with words has a fixed
 * height. Swiping narrows the row instead of pushing its words off the edge.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  I18nManager,
  Pressable,
  StyleSheet,
  Text,
  View,
  type AccessibilityActionEvent,
  type LayoutChangeEvent,
} from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { Easing, runOnJS, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { useTranslation } from 'react-i18next';

import { colors, glass } from '../../constants/designSystem';
import type { ServerNotification } from '../../hooks/useNotifications';
import { ImageWithFallback } from '../figma/ImageWithFallback';
import { Icon } from '../ui/Icon';
import {
  fullText,
  kindIcon,
  pictureOf,
  requestOf,
  savedButton,
  settledAnswer,
  shortLine,
  timeAgo,
  type BellItem,
  type ButtonName,
} from './notificationActions';

const sheet = glass.discover.friendsSheet;
/** Text colours of the design: read titles and lines, then times and labels. */
export const SOFT_TEXT = 'rgba(255, 255, 255, 0.72)';
export const QUIET_TEXT = 'rgba(255, 255, 255, 0.56)';
export const MINGLA_ORANGE = '#F39A55';
const PRESSED_BG = 'rgba(255, 255, 255, 0.05)';
const OPEN_BG = 'rgba(255, 255, 255, 0.045)';
const REMOVE_RED = '#DC2626';
const FAILED_RED = '#F87171';
const FACE_COLORS = ['#7A4BD1', '#18806F', '#C2417C', '#356FCE'];

const PICTURE = 40;
const GAP = 12;
const SIDE = 16;
const TEXT_START = SIDE + PICTURE + GAP;
const GROW_MS = 340;
const GROW = Easing.bezier(0.22, 1, 0.36, 1);
/** No word is left alone on the last line; where a system has no such setting, text wraps as usual. */
const WRAPS = { lineBreakStrategyIOS: 'push-out', textBreakStrategy: 'balanced' } as const;
const REMOVE_WIDTH = 88;
const REMOVE_AT = 70;

export type Answer = 'accept' | 'decline';
/** An answer that did not go through, and whether sending it again can work. */
export interface FailedAnswer { answer: Answer; again: boolean }

export interface NotificationRowProps {
  item: BellItem;
  now: number;
  open: boolean;
  /** A hairline above, between two rows of a group. */
  divided: boolean;
  large: boolean;
  reduceMotion: boolean;
  offline: boolean;
  /** The answer on its way, if any. */
  answering: Answer | null;
  /** The answer that did not go through, if any. */
  failed: FailedAnswer | null;
  /** The opened row's button; null when the row has no screen of its own. */
  button: ButtonName | null;
  /** The same, for each message inside the From Mingla row. */
  newsButton: (row: ServerNotification) => ButtonName | null;
  onPress: () => void;
  onGo: (row: ServerNotification) => void;
  onFold: () => void;
  onRemove: () => void;
  onAnswer: (answer: Answer) => void;
}

/** The words of a row's title, settled answers in the app's language. */
export function useRowTitle(): (item: BellItem) => string {
  const { t } = useTranslation(['notifications']);
  return useCallback(({ row, news }: BellItem): string => {
    if (news) {
      // The count is kept apart, or Arabic and Hebrew would draw it before the word Mingla.
      return `${t('notifications:news.title')} · \u2068${t('notifications:news.updates', { count: news.length })}\u2069`;
    }
    const settled = settledAnswer(row);
    if (settled && !settled.accepted) return t('notifications:settled.declined');
    if (settled?.name) return t(`notifications:settled.${settled.kind}`, { name: settled.name });
    return row.title;
  }, [t]);
}

/** Grows and shrinks with its content when `open` changes; otherwise it just fits. */
function Grow({ open, still, children }: { open: boolean; still: boolean; children: React.ReactNode }): React.ReactElement {
  const height = useSharedValue(-1);
  const wasOpen = useRef(open);
  const moving = useRef(false);
  if (wasOpen.current !== open) {
    wasOpen.current = open;
    moving.current = true;
  }
  const measure = useCallback((event: LayoutChangeEvent) => {
    const next = event.nativeEvent.layout.height;
    if (moving.current && height.value >= 0) {
      moving.current = false;
      height.value = withTiming(next, { duration: GROW_MS, easing: GROW });
    } else {
      height.value = next;
    }
  }, [height]);
  const style = useAnimatedStyle(() => (height.value < 0 ? {} : { height: height.value }));
  if (still) return <View>{children}</View>;
  return (
    <Animated.View style={[styles.clip, style]}>
      <View onLayout={measure}>{children}</View>
    </Animated.View>
  );
}

function Picture({ item }: { item: BellItem }): React.ReactElement {
  const picture = pictureOf(item.row);
  const icon = kindIcon(item.row.type);
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [picture.url]);

  if (item.news) {
    return (
      <View style={styles.picture}>
        {item.news.length > 1 ? <View style={styles.stackBar} /> : null}
        <View style={[styles.pictureFill, styles.square]}>
          <Text style={styles.mingla} allowFontScaling={false}>M</Text>
        </View>
      </View>
    );
  }
  const shape = picture.round ? styles.round : styles.square;
  const badge = (
    <View style={styles.badge}>
      <Icon name={icon} size={10} color="#FFFFFF" />
    </View>
  );
  if (picture.url && !failed) {
    return (
      <View style={styles.picture}>
        <ImageWithFallback
          source={{ uri: picture.url }}
          style={[styles.pictureImage, shape]}
          resizeMode="cover"
          onError={() => setFailed(true)}
        />
        {badge}
      </View>
    );
  }
  if (picture.initials) {
    let sum = 0;
    for (const letter of picture.initials + (item.row.actor_id ?? '')) sum += letter.codePointAt(0) ?? 0;
    return (
      <View style={styles.picture}>
        <View style={[styles.pictureFill, shape, { backgroundColor: FACE_COLORS[sum % FACE_COLORS.length] }]}>
          <Text style={styles.initials} allowFontScaling={false}>{picture.initials}</Text>
        </View>
        {badge}
      </View>
    );
  }
  return (
    <View style={styles.picture}>
      <View style={[styles.pictureFill, styles.square]}>
        <Icon name={icon} size={19} color={SOFT_TEXT} />
      </View>
    </View>
  );
}

function RowButton({ label, primary, busy, disabled, wide, testID, onPress }: {
  label: string;
  primary?: boolean;
  busy?: boolean;
  disabled?: boolean;
  wide?: boolean;
  testID?: string;
  onPress: () => void;
}): React.ReactElement {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled || busy}
      hitSlop={{ top: 4, bottom: 4 }}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!(disabled || busy), busy: !!busy }}
      testID={testID}
      style={({ pressed }) => [
        styles.button,
        primary ? styles.buttonPrimary : styles.buttonQuiet,
        wide && styles.buttonWide,
        (pressed || (disabled && !busy)) && styles.dimmed,
      ]}
    >
      {/* The words keep the button's size while the answer is on its way. */}
      <Text {...WRAPS} style={[styles.buttonText, busy && styles.hidden]}>{label}</Text>
      {busy ? <ActivityIndicator style={StyleSheet.absoluteFill} size="small" color="#FFFFFF" /> : null}
    </Pressable>
  );
}

function NotificationRowView({
  item, now, open, divided, large, reduceMotion, offline, answering, failed, button, newsButton,
  onPress, onGo, onFold, onRemove, onAnswer,
}: NotificationRowProps): React.ReactElement {
  const { t, i18n } = useTranslation(['notifications']);
  const { row, news } = item;
  const title = useRowTitle()(item);
  // The team's own words first; otherwise the button is named after its screen.
  const goLabel = (of: ServerNotification, name: ButtonName): string => savedButton(of) ?? t(`notifications:buttons.${name}`);
  const request = requestOf(row);
  const text = useMemo(() => fullText(row), [row]);
  const short = news ? t('notifications:news.line') : shortLine(row);
  const line = open && !news ? text.body || null : short;
  const hero = open && !news && !pictureOf(row).round ? row.picture_url : null;
  const [heroFailed, setHeroFailed] = useState(false);

  // ── time ──
  const ago = timeAgo(row.created_at, now);
  const time = ago.unit === 'justNow'
    ? t('notifications:timeAgo.justNow')
    : t(`notifications:timeAgo.${{ minutes: 'm', hours: 'h', days: 'd', weeks: 'w' }[ago.unit]}`, { n: ago.count });
  const spokenTime = new Date(row.created_at).toLocaleString(i18n.language, { dateStyle: 'full', timeStyle: 'short' });

  // ── swipe to remove ──
  const away = useSharedValue(0);
  const canRemove = !offline && !answering;
  const towardStart = I18nManager.isRTL ? 1 : -1;
  const pan = useMemo(
    () => Gesture.Pan()
      .enabled(canRemove)
      .activeOffsetX(towardStart < 0 ? [-12, 10000] : [-10000, 12])
      .failOffsetY([-10, 10])
      .onUpdate((event) => {
        away.value = Math.max(0, event.translationX * towardStart);
      })
      .onEnd(() => {
        if (away.value > REMOVE_AT) runOnJS(onRemove)();
        away.value = reduceMotion ? 0 : withTiming(0, { duration: 180 });
      }),
    [away, canRemove, onRemove, reduceMotion, towardStart],
  );
  const faceStyle = useAnimatedStyle(() => ({ marginEnd: away.value }));
  const redStyle = useAnimatedStyle(() => ({ opacity: away.value > 0 ? 1 : 0, width: Math.max(REMOVE_WIDTH, away.value) }));

  // ── the words a screen reader says, and what it can do ──
  const label = [title, line, open ? text.reason : null, spokenTime, row.is_read ? null : t('notifications:actions.unread')]
    .filter((part): part is string => !!part)
    // A message that ends its own sentence needs no second full stop.
    .map((part) => (/[.!?。！？؟।]$/u.test(part) ? part : `${part}.`))
    .join(' ');
  const actions = [
    { name: 'activate' },
    ...(request && !offline && !answering
      ? [
          { name: 'accept', label: t(request.kind === 'plan' ? 'notifications:actions.join' : 'notifications:actions.accept') },
          { name: 'decline', label: t('notifications:actions.decline') },
        ]
      : []),
    ...(button && !request ? [{ name: 'go', label: goLabel(row, button) }] : []),
    ...(open ? [{ name: 'fold', label: t('notifications:actions.fold') }] : []),
    ...(canRemove ? [{ name: 'remove', label: t('notifications:actions.remove') }] : []),
  ];
  const onAction = (event: AccessibilityActionEvent): void => {
    switch (event.nativeEvent.actionName) {
      case 'activate': onPress(); break;
      case 'accept': onAnswer('accept'); break;
      case 'decline': onAnswer('decline'); break;
      case 'go': onGo(row); break;
      case 'fold': onFold(); break;
      case 'remove': onRemove(); break;
    }
  };

  const when = (
    <View style={[styles.when, large && styles.whenBelow]}>
      <Text style={styles.time}>{time}</Text>
      {row.is_read ? null : <View style={styles.unreadDot} testID={`notification-unread-${item.id}`} />}
    </View>
  );

  return (
    <View testID={`notification-row-${item.id}`}>
      {divided ? <View style={styles.hairline} /> : null}
      <Animated.View style={[styles.removeArea, redStyle]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <Icon name="trash-outline" size={20} color="#FFFFFF" />
      </Animated.View>
      <GestureDetector gesture={pan}>
        <Animated.View style={[styles.face, faceStyle]}>
          <Grow open={open} still={reduceMotion}>
            <View style={open ? styles.open : undefined}>
              <Pressable
                onPress={onPress}
                style={({ pressed }) => [styles.main, pressed && styles.pressed]}
                accessible
                accessibilityRole="button"
                accessibilityLabel={label}
                accessibilityState={request ? {} : { expanded: open }}
                accessibilityActions={actions}
                onAccessibilityAction={onAction}
                testID={`notification-main-${item.id}`}
              >
                <Picture item={item} />
                <View style={styles.words}>
                  <View style={large ? undefined : styles.titleLine}>
                    <Text {...WRAPS} style={[styles.title, row.is_read && styles.titleRead, !large && styles.titleBeside]}>{title}</Text>
                    {when}
                  </View>
                  {line ? <Text {...WRAPS} style={styles.line}>{line}</Text> : null}
                  {open && text.reason && !news ? (
                    <Text {...WRAPS} style={styles.reason} testID={`notification-reason-${row.id}`}>{text.reason}</Text>
                  ) : null}
                </View>
              </Pressable>

              {request ? (
                <View style={styles.block}>
                  {failed ? (
                    <Text {...WRAPS} style={styles.failed} accessibilityLiveRegion="polite">{t('notifications:actions.failed')}</Text>
                  ) : null}
                  <View style={[styles.buttons, large && styles.buttonsStacked]}>
                    {(['accept', 'decline'] as const).map((answer) => (
                      <RowButton
                        key={answer}
                        primary={answer === 'accept'}
                        wide={large}
                        label={failed?.again && failed.answer === answer
                          ? t('notifications:errorState.tryAgain')
                          : t(`notifications:actions.${answer === 'accept' && request.kind === 'plan' ? 'join' : answer}`)}
                        busy={answering === answer}
                        disabled={offline || answering !== null}
                        onPress={() => onAnswer(answer)}
                        testID={`notification-${answer}-${row.id}`}
                      />
                    ))}
                  </View>
                </View>
              ) : null}

              {open && !request ? (
                <View style={[styles.block, large && styles.blockLarge]} testID={`notification-opened-${item.id}`}>
                  {hero && !heroFailed ? (
                    <ImageWithFallback
                      source={{ uri: hero }}
                      style={styles.hero}
                      resizeMode="cover"
                      onError={() => setHeroFailed(true)}
                    />
                  ) : null}
                  {news ? (
                    <View style={styles.kids}>
                      {news.map((kid) => {
                        const kidButton = newsButton(kid);
                        const kidText = fullText(kid);
                        return (
                          <View key={kid.id} style={styles.kid}>
                            <Text {...WRAPS} style={styles.kidTitle}>{kid.title}</Text>
                            {kidText.body ? <Text {...WRAPS} style={styles.kidText}>{kidText.body}</Text> : null}
                            {kidText.reason ? (
                              <Text {...WRAPS} style={styles.reason} testID={`notification-reason-${kid.id}`}>{kidText.reason}</Text>
                            ) : null}
                            {kidButton ? (
                              <View style={styles.kidButton}>
                                <RowButton label={goLabel(kid, kidButton)} onPress={() => onGo(kid)} testID={`notification-go-${kid.id}`} />
                              </View>
                            ) : null}
                          </View>
                        );
                      })}
                    </View>
                  ) : null}
                  <View style={styles.foot}>
                    <View style={styles.footButton}>
                      {button && !news ? (
                        <RowButton
                          primary
                          label={goLabel(row, button)}
                          onPress={() => onGo(row)}
                          testID={`notification-go-${row.id}`}
                        />
                      ) : null}
                    </View>
                    <Pressable
                      onPress={onFold}
                      style={({ pressed }) => [styles.fold, pressed && styles.dimmed]}
                      accessibilityRole="button"
                      accessibilityLabel={t('notifications:actions.fold')}
                      testID={`notification-fold-${item.id}`}
                    >
                      <Icon name="chevron-up" size={20} color={SOFT_TEXT} />
                    </Pressable>
                  </View>
                </View>
              ) : null}
            </View>
          </Grow>
        </Animated.View>
      </GestureDetector>
    </View>
  );
}

export const NotificationRow = React.memo(NotificationRowView);

const styles = StyleSheet.create({
  clip: { overflow: 'hidden' },
  face: { backgroundColor: sheet.sheetBg },
  open: { backgroundColor: OPEN_BG },
  pressed: { backgroundColor: PRESSED_BG },
  hairline: {
    height: StyleSheet.hairlineWidth,
    marginStart: TEXT_START,
    marginEnd: SIDE,
    backgroundColor: sheet.hairline,
  },
  removeArea: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    end: 0,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: REMOVE_RED,
  },
  main: {
    minHeight: 60,
    flexDirection: 'row',
    gap: GAP,
    paddingVertical: 10,
    paddingHorizontal: SIDE,
  },
  picture: { width: PICTURE, height: PICTURE },
  pictureImage: { width: PICTURE, height: PICTURE },
  pictureFill: {
    width: PICTURE,
    height: PICTURE,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: sheet.ghostButtonBg,
  },
  round: { borderRadius: PICTURE / 2 },
  square: { borderRadius: 10 },
  stackBar: {
    position: 'absolute',
    top: -4,
    start: 5,
    end: 5,
    height: 10,
    borderRadius: 6,
    backgroundColor: 'rgba(255, 255, 255, 0.16)',
  },
  mingla: { fontSize: 20, lineHeight: 26, fontWeight: '700', color: MINGLA_ORANGE },
  initials: { fontSize: 14, lineHeight: 18, fontWeight: '600', color: '#FFFFFF' },
  badge: {
    position: 'absolute',
    end: -4,
    bottom: -4,
    width: 19,
    height: 19,
    borderRadius: 9.5,
    borderWidth: 2,
    borderColor: sheet.sheetBg,
    backgroundColor: '#33363E',
    alignItems: 'center',
    justifyContent: 'center',
  },
  words: { flex: 1, minWidth: 0, justifyContent: 'center' },
  titleLine: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  title: { fontSize: 15, lineHeight: 20, fontWeight: '600', color: '#FFFFFF' },
  titleRead: { color: SOFT_TEXT },
  titleBeside: { flex: 1, minWidth: 0 },
  when: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 20 },
  whenBelow: { marginTop: 2 },
  time: { fontSize: 13, lineHeight: 18, color: QUIET_TEXT },
  unreadDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.accent },
  line: { marginTop: 1, fontSize: 14, lineHeight: 19, color: SOFT_TEXT },
  reason: { marginTop: 6, fontSize: 13, lineHeight: 18, color: QUIET_TEXT },
  block: { paddingTop: 2, paddingBottom: 14, paddingStart: TEXT_START, paddingEnd: SIDE },
  hero: { width: '100%', height: 112, borderRadius: 14, marginBottom: 10 },
  kids: {
    borderStartWidth: 1,
    borderStartColor: sheet.hairline,
    paddingStart: 12,
    gap: 12,
    marginBottom: 8,
  },
  kid: { gap: 1 },
  kidTitle: { fontSize: 14, lineHeight: 19, fontWeight: '700', color: '#FFFFFF' },
  kidText: { fontSize: 13.5, lineHeight: 19, color: SOFT_TEXT },
  kidButton: { marginTop: 8, alignItems: 'flex-start' },
  // Large text: the whole width, so the button's words do not break.
  blockLarge: { paddingStart: SIDE },
  // The button keeps its own width; when the chevron does not fit beside it, it goes under it.
  foot: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 8 },
  // No flexShrink: the layout engine then counts it as 0 wide and never moves the chevron down.
  footButton: { flexGrow: 1, maxWidth: '100%', alignItems: 'flex-start' },
  fold: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', marginStart: 'auto', marginEnd: -12 },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  buttonsStacked: { flexDirection: 'column' },
  button: {
    minHeight: 40,
    maxWidth: '100%',
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  buttonWide: { alignSelf: 'stretch' },
  buttonPrimary: { backgroundColor: colors.accent },
  buttonQuiet: { backgroundColor: sheet.ghostButtonBg },
  buttonText: { fontSize: 14, lineHeight: 19, fontWeight: '600', color: '#FFFFFF', textAlign: 'center' },
  hidden: { opacity: 0 },
  dimmed: { opacity: 0.6 },
  failed: { marginBottom: 8, fontSize: 13.5, lineHeight: 19, color: FAILED_RED },
});
