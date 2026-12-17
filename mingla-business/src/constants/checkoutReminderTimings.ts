/**
 * #4928 S2 — the reminder timings a host can pick (the server allows exactly these). Its own tiny
 * module so the settings screen can list them without loading the host service eagerly.
 */
export const FIRST_REMINDER_MINUTES = [60, 120, 240] as const;
export const SECOND_REMINDER_MINUTES = [720, 1440, 2880] as const;
export type FirstReminderMinutes = (typeof FIRST_REMINDER_MINUTES)[number];
export type SecondReminderMinutes = (typeof SECOND_REMINDER_MINUTES)[number];
