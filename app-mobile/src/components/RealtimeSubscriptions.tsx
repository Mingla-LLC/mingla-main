import React from 'react';
import { useSavesRealtimeSync } from '../hooks/useSaveQueries';
import { useSocialRealtime } from '../hooks/useSocialRealtime';

/**
 * Hosts the global Realtime subscription hooks (#4943: the Boards one is gone).
 *
 * Wrapped with `key={realtimeEpoch}` in the parent — when the epoch
 * increments after a long-background resume, React unmounts this component
 * (cleanup removes old channels via supabase.removeChannel), then remounts
 * it (hooks create fresh channels with fresh .on() bindings).
 *
 * This is the ONLY place these hooks should be called.
 * Do not duplicate them in AppStateManager, index.tsx, or elsewhere.
 * See ORCH-0336 / ORCH-0337 for the Realtime binding-loss investigation.
 */
interface Props {
  userId: string;
}

const RealtimeSubscriptions: React.FC<Props> = ({ userId }) => {
  useSavesRealtimeSync();
  useSocialRealtime(userId);

  return null;
};

export default RealtimeSubscriptions;
