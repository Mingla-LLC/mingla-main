/**
 * #4931 — a tap closes whatever is on top before it opens its target. Open
 * sheets subscribe and close themselves the way a swipe-down would. Import-free.
 */
const closers = new Set<() => void>();

export function subscribeCloseOnTop(closer: () => void): () => void {
  closers.add(closer);
  return () => { closers.delete(closer); };
}

export function closeOnTop(): void {
  for (const closer of Array.from(closers)) {
    try {
      closer();
    } catch (error) {
      console.warn('[push] closing a sheet failed:', error instanceof Error ? error.message : 'unknown');
    }
  }
}
