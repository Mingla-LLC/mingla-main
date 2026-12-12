/**
 * How long an email sign-in code works: production's auth setting
 * `mailer_otp_exp` is 600 s (Seth's decision on #4854, 12 Dec: keep 10
 * minutes). The sign-in email and the expired note say the same number; change
 * all three together.
 *
 * Its own module (no imports) so the notice rules (welcomeNotices.ts) and the
 * words (welcomeCopy.ts) both read it without importing each other: that
 * import loop failed the require-cycle gate (I-PROPOSED-K) after #4865.
 */
export const EMAIL_CODE_LIFETIME_MS = 10 * 60 * 1000;

/** The lifetime in whole minutes, for the words that name it. */
export const EMAIL_CODE_LIFETIME_MINUTES = EMAIL_CODE_LIFETIME_MS / 60_000;
