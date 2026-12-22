import React from 'react';
import { useBoardRealtimeSync } from '../hooks/useBoardQueries';
import { useSavesRealtimeSync } from '../hooks/useSaveQueries';
import { useSocialRealtime } from '../hooks/useSocialRealtime';
import { useNotificationsLive } from '../hooks/useNotificationsLive';

/**
 * Hosts the three global Realtime subscription hooks.
 *
 * Wrapped with `key={realtimeEpoch}` in the parent — when the epoch
 * increments after a long-background resume, React unmounts this component
 * (cleanup removes old channels via supabase.removeChannel), then remounts
 * it (hooks create fresh channels with fresh .on() bindings).
 *
 * This is the ONLY place these three hooks should be called.
 * Do not duplicate them in AppStateManager, index.tsx, or elsewhere.
 * See ORCH-0336 / ORCH-0337 for the Realtime binding-loss investigation.
 *
 * #4943 B13: also hosts the notifications live-update manager (the private
 * user:<uid> broadcast, side by side with postgres_changes), so the same remount
 * leaves and rejoins it and its rejoin runs a catch-up read.
 */
interface Props {
  userId: string;
}

const RealtimeSubscriptions: React.FC<Props> = ({ userId }) => {
  useBoardRealtimeSync();
  useSavesRealtimeSync();
  useSocialRealtime(userId);
  useNotificationsLive(userId);

  return null;
};

export default RealtimeSubscriptions;
