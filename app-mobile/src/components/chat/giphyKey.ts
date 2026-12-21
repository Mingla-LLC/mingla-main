/**
 * #4969 (D1) — Explorer's public GIPHY key, read the way Host reads it
 * (mingla-business/src/services/giphyEventCoverService.ts, ORCH-1127):
 * Constants.expoConfig.extra first (baked into the manifest at build and
 * `eas update` time), then the static process.env read babel inlines for
 * Metro dev. Null when this build has no key: the GIF row is hidden.
 */
import Constants from 'expo-constants';

export function explorerGiphyKey(): string | null {
  const extra = Constants.expoConfig?.extra as Record<string, unknown> | undefined;
  const fromExtra = extra?.EXPO_PUBLIC_GIPHY_API_KEY;
  // Static member access so babel-preset-expo inlines it (never a computed env key).
  const value = typeof fromExtra === 'string' ? fromExtra : process.env.EXPO_PUBLIC_GIPHY_API_KEY;
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}
