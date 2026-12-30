import React, { useRef, useCallback } from 'react';
import {
  Text,
  Animated,
  Pressable,
  StyleSheet,
} from 'react-native';
import { Icon } from './Icon';
import * as Haptics from 'expo-haptics';
import {
  colors,
  typography,
  fontWeights,
  spacing,
  radius,
  shadows,
} from '../../constants/designSystem';

interface CategoryTileProps {
  name: string;
  icon: string; // Ionicon name
  activeColor: string; // hex from category
  selected: boolean;
  onPress: () => void;
}

// Minimum readable height: still fits a 22px icon + two-line label.
// The tile has no size of its own beyond this; it fills its half of the row
// (see CategoryGrid, I-4764-CATEGORY-GRID-CANNOT-GROW).
export const CATEGORY_TILE_MIN_HEIGHT = 56;

export const CategoryTile: React.FC<CategoryTileProps> = ({
  name,
  icon,
  activeColor,
  selected,
  onPress,
}) => {
  const scaleAnim = useRef(new Animated.Value(1)).current;

  const handlePressIn = useCallback(() => {
    Animated.spring(scaleAnim, {
      toValue: 0.93,
      tension: 200,
      friction: 10,
      useNativeDriver: true,
    }).start();
  }, [scaleAnim]);

  const handlePressOut = useCallback(() => {
    Animated.spring(scaleAnim, {
      toValue: 1,
      tension: 200,
      friction: 10,
      useNativeDriver: true,
    }).start();
  }, [scaleAnim]);

  const handlePress = useCallback(() => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    onPress();
  }, [onPress]);

  return (
    <Pressable
      style={styles.press}
      onPress={handlePress}
      onPressIn={handlePressIn}
      onPressOut={handlePressOut}
      accessibilityRole="checkbox"
      accessibilityState={{ checked: selected }}
      accessibilityLabel={`${name} category`}
    >
      <Animated.View
        style={[
          styles.tile,
          selected
            ? [
                styles.tileSelected,
                { backgroundColor: activeColor, borderColor: activeColor },
                shadows.sm,
              ]
            : styles.tileDefault,
          { transform: [{ scale: scaleAnim }] },
        ]}
      >
        <Icon
          name={icon}
          size={22}
          color={selected ? colors.text.inverse : colors.gray[600]}
        />
        <Text
          style={[
            styles.label,
            selected ? styles.labelSelected : styles.labelDefault,
          ]}
          numberOfLines={2}
        >
          {name}
        </Text>
      </Animated.View>
    </Pressable>
  );
};

const styles = StyleSheet.create({
  press: {
    flex: 1,
  },
  tile: {
    flex: 1,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.xs,
  },
  tileDefault: {
    backgroundColor: colors.background.primary,
    borderWidth: 1.5,
    borderColor: colors.gray[200],
  },
  tileSelected: {
    borderWidth: 2,
  },
  label: {
    ...typography.xs,
    fontWeight: fontWeights.semibold,
    textAlign: 'center',
    marginTop: 4,
  },
  labelDefault: {
    color: colors.text.primary,
  },
  labelSelected: {
    color: colors.text.inverse,
  },
});
