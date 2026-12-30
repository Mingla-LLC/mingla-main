import React from 'react';
import { StyleSheet, View } from 'react-native';
import { CategoryTile, CATEGORY_TILE_MIN_HEIGHT } from '../ui/CategoryTile';
import { spacing } from '../../constants/designSystem';

/**
 * #4764 — the "pick your categories" grid in sign-up.
 *
 * I-4764-CATEGORY-GRID-CANNOT-GROW: rows of two that share the room there is.
 * No tile has a width or height worked out in code, nothing wraps, and nothing
 * measures itself. The old grid did all three: two exact widths filled a row, so
 * on some Android "Display size" settings a rounding error wrapped every tile
 * into one column, the measured height doubled, the tiles were made taller to
 * match, and so on until Android could not draw an icon and closed the app.
 * Pinned by issue_4764_category_grid.implementor.render.test.tsx.
 */
export const CATEGORY_COLUMNS = 2;
const GAP = 10;

export interface CategoryGridItem {
  slug: string;
  name: string;
  icon: string;
  activeColor: string;
  selected: boolean;
}

interface CategoryGridProps {
  items: readonly CategoryGridItem[];
  onToggle: (slug: string) => void;
}

export const CategoryGrid: React.FC<CategoryGridProps> = ({ items, onToggle }) => {
  const rows: CategoryGridItem[][] = [];
  for (let i = 0; i < items.length; i += CATEGORY_COLUMNS) {
    rows.push(items.slice(i, i + CATEGORY_COLUMNS));
  }
  return (
    <View style={styles.grid}>
      {rows.map((row) => (
        <View key={row[0].slug} style={styles.row}>
          {row.map((item) => (
            <CategoryTile
              key={item.slug}
              name={item.name}
              icon={item.icon}
              activeColor={item.activeColor}
              selected={item.selected}
              onPress={() => onToggle(item.slug)}
            />
          ))}
          {/* An odd last tile keeps its half of the row. */}
          {row.length < CATEGORY_COLUMNS ? <View style={styles.empty} /> : null}
        </View>
      ))}
    </View>
  );
};

const styles = StyleSheet.create({
  grid: {
    flex: 1,
    width: '100%',
    gap: GAP,
    marginTop: 4,
    paddingBottom: spacing.xs,
  },
  row: {
    flex: 1,
    minHeight: CATEGORY_TILE_MIN_HEIGHT,
    flexDirection: 'row',
    gap: GAP,
  },
  empty: {
    flex: 1,
  },
});
