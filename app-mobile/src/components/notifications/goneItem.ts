/**
 * #4931 — is the thing this notification opens still there? Asked before the
 * list closes, so a chat or plan that is gone is said in the list itself. Only a
 * clear "no such row" counts: an error or a slow answer lets the tap go on, and
 * the screen it opens says so if it has to.
 */
import type { Destination } from '../../services/deepLinkService';
import { supabase } from '../../services/supabase';

const WAIT_MS = 2500;

export type GoneWord = 'chat_gone' | 'plan_gone' | 'visit_gone';

function lookup(dest: Destination): { table: string; id: string; word: GoneWord } | null {
  switch (dest.kind) {
    case 'conversation':
      return dest.conversationId ? { table: 'conversations', id: dest.conversationId, word: 'chat_gone' } : null;
    case 'session':
      return { table: 'collaboration_sessions', id: dest.sessionId, word: 'chat_gone' };
    case 'calendarEntry':
      return { table: 'calendar_entries', id: dest.entryId, word: 'plan_gone' };
    case 'review':
      return dest.calendarEntryId ? { table: 'calendar_entries', id: dest.calendarEntryId, word: 'visit_gone' } : null;
    default:
      return null;
  }
}

export async function goneItem(dest: Destination): Promise<GoneWord | null> {
  const item = lookup(dest);
  if (!item) return null;
  const asked = (async (): Promise<GoneWord | null> => {
    const { data, error } = await supabase.from(item.table).select('id').eq('id', item.id).limit(1);
    if (error) {
      console.warn('[notifications] could not check the item:', error.message);
      return null;
    }
    return (data ?? []).length === 0 ? item.word : null;
  })();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const slow = new Promise<null>((done) => { timer = setTimeout(() => done(null), WAIT_MS); });
  try {
    return await Promise.race([asked, slow]);
  } finally {
    clearTimeout(timer);
  }
}
