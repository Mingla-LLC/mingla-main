/**
 * #4931 — whose plan is full when a pair could not be accepted. The server names
 * the person; when it does not, it is the one accepting, as on the Friends
 * screen. Import-free so it runs under node:test.
 */
export type PairLimit = 'mine' | 'theirs';

export function pairLimitOf(error: unknown, userId: string | null): PairLimit | null {
  if (!(error instanceof Error) || !error.message.startsWith('pairing_limit_reached')) return null;
  const limited = (error as { limitedUserId?: string | null }).limitedUserId ?? null;
  return limited && limited !== userId ? 'theirs' : 'mine';
}

/**
 * The database looked and said no (gone, answered, not allowed): sending the
 * same answer again gets the same no. Anything without such a code may work.
 */
export function isFinalRefusal(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^(P0001|P0002|42501|PGRST116)$/.test(code);
}
