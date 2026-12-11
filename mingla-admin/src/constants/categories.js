/**
 * Canonical category constants for the Mingla admin dashboard.
 * ORCH-0434: 10 categories (8 visible + flowers + groceries).
 *
 * These match the app-side slugs stored in the database.
 * The seeding pipeline (admin-seed-places) accepts these slugs
 * and maps them to seeding configs internally.
 */

export const CATEGORY_LABELS = {
  nature: "Nature & Views",
  icebreakers: "Icebreakers",
  drinks_and_music: "Drinks & Music",
  brunch_lunch_casual: "Brunch, Lunch & Casual",
  upscale_fine_dining: "Upscale & Fine Dining",
  movies_theatre: "Movies & Theatre",
  creative_arts: "Creative & Arts",
  play: "Play",
  flowers: "Flowers",
  groceries: "Groceries",
};

export const CATEGORY_COLORS = {
  nature: "var(--color-success-500)",
  icebreakers: "var(--color-brand-500)",
  drinks_and_music: "var(--color-info-500)",
  brunch_lunch_casual: "var(--color-error-500)",
  upscale_fine_dining: "var(--color-error-600)",
  movies_theatre: "var(--color-info-500)",
  creative_arts: "var(--color-error-500)",
  play: "var(--color-warning-500)",
  flowers: "var(--gray-300)",
  groceries: "var(--gray-500)",
};

export const ALL_CATEGORIES = Object.keys(CATEGORY_LABELS);
