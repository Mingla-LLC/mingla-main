/**
 * collaborationInviteService — Shared logic for accepting/declining collaboration invites.
 *
 * This service is the SINGLE source of truth for invite acceptance.
 * Both chat-row invite handling and the
 * notifications path (NotificationsModal → useNotifications) call
 * these functions. Keeping one implementation prevents the two paths
 * from drifting (the original bug: the notifications path only marked
 * the invite as 'accepted' but never added the user as a participant,
 * never activated the session, and never created a board).
 */
import { supabase } from './supabase';
import { getDisplayName } from '../utils/getDisplayName';
import { refreshChatListAfterConversationChange } from './chatListRefresh';
// ORCH-0446: seedCollabPrefsFromSolo deleted. Seeding is now inline via RPC.

// ── Types ─────────────────────────────────────────────────────────────────────

export interface AcceptInviteResult {
  success: boolean;
  sessionId: string;
  sessionName: string;
  boardId: string | null;
  /** Present on success so callers can clear matching in-app notification rows. */
  inviteId: string;
  error?: string;
}

/**
 * Params for acceptCollaborationInvite.
 *
 * Two entry points supply different identifiers:
 * - Chat-list path knows the sessionId.
 * - Notifications path knows the inviteId (notification.data.inviteId).
 *
 * Exactly one of { inviteId, sessionId } must be provided.
 */
export interface AcceptInviteParams {
  userId: string;
  inviteId?: string;
  sessionId?: string;
}

// ── Accept ────────────────────────────────────────────────────────────────────

/**
 * Full collaboration invite acceptance.
 *
 * Steps (all idempotent / concurrent-safe):
 *  1. Resolve the invite row (by inviteId OR sessionId+userId)
 *  2. Mark invite status = 'accepted'
 *  3. Upsert user into session_participants with has_accepted=true
 *  4. If ≥2 participants accepted → activate session + create board
 *  5. Add accepted participants as board collaborators
 *  6. (Historical — removed 2026-05-21 by ORCH-0908 hotfix) the prior step
 *     seeded board_session_preferences from solo prefs; that table never
 *     existed in production. Per-participant prefs now flow through
 *     collaboration_sessions.participant_prefs JSONB and are aggregated
 *     server-side by pg_aggregate_collab_prefs (ORCH-0902).
 */
export async function acceptCollaborationInvite(
  params: AcceptInviteParams
): Promise<AcceptInviteResult> {
  const { userId } = params;

  // ── Step 1: Resolve invite ──────────────────────────────────────────────

  interface InviteRow {
    id: string;
    session_id: string;
    inviter_id: string;
    invited_user_id: string;
    collaboration_sessions: { name: string } | { name: string }[];
  }

  let invite: InviteRow | null = null;

  if (params.inviteId) {
    // Notifications path — look up by invite ID
    const { data, error } = await supabase
      .from('collaboration_invites')
      .select(`
        id,
        session_id,
        inviter_id,
        invited_user_id,
        collaboration_sessions!inner(name)
      `)
      .eq('id', params.inviteId)
      .eq('invited_user_id', userId)
      .eq('status', 'pending')
      .single();

    if (error || !data) {
      return {
        success: false,
        sessionId: '',
        sessionName: '',
        boardId: null,
        inviteId: '',
        error: 'Invite not found or already processed.',
      };
    }
    invite = data as unknown as InviteRow;
  } else if (params.sessionId) {
    // Pill-bar path — look up by session ID + user
    const { data, error } = await supabase
      .from('collaboration_invites')
      .select(`
        id,
        session_id,
        inviter_id,
        invited_user_id,
        collaboration_sessions!inner(name)
      `)
      .eq('session_id', params.sessionId)
      .eq('invited_user_id', userId)
      .eq('status', 'pending')
      .single();

    if (error || !data) {
      return {
        success: false,
        sessionId: params.sessionId,
        sessionName: '',
        boardId: null,
        inviteId: '',
        error: 'Invite not found.',
      };
    }
    invite = data as unknown as InviteRow;
  } else {
    return {
      success: false,
      sessionId: '',
      sessionName: '',
      boardId: null,
      inviteId: '',
      error: 'Either inviteId or sessionId must be provided.',
    };
  }

  // TypeScript can't narrow past the conditional assignments + early returns above,
  // but all paths that reach here have set invite to a non-null value.
  const resolvedInvite = invite!;
  const sessionId = resolvedInvite.session_id;
  const sessionData = resolvedInvite.collaboration_sessions;
  const sessionName = Array.isArray(sessionData)
    ? sessionData[0]?.name ?? 'Session'
    : sessionData?.name ?? 'Session';

  // ── Step 2: Atomic accept + participant cursor + prefs/GPS ─────────────
  const { data: soloPrefs } = await supabase
    .from('preferences')
    .select('*')
    .eq('profile_id', userId)
    .maybeSingle();

  const { data: acceptData, error: acceptError } = await supabase.rpc(
    'accept_session_with_prefs',
    {
      p_session_id: sessionId,
      p_invite_id: resolvedInvite.id,
      p_lat: soloPrefs?.custom_lat ?? null,
      p_lng: soloPrefs?.custom_lng ?? null,
      p_categories: soloPrefs?.categories?.length
        ? soloPrefs.categories
        : ['nature', 'drinks_and_music', 'icebreakers'],
      p_intents: soloPrefs?.intents ?? [],
      p_travel_mode: soloPrefs?.travel_mode ?? 'walking',
      p_travel_constraint_value: soloPrefs?.travel_constraint_value ?? 30,
      p_date_option: soloPrefs?.date_option ?? null,
      p_datetime_pref: soloPrefs?.datetime_pref ?? null,
      p_selected_dates: soloPrefs?.selected_dates ?? null,
      p_use_gps_location: soloPrefs?.use_gps_location ?? true,
      p_custom_location: soloPrefs?.custom_location ?? null,
      p_intent_toggle: soloPrefs?.intent_toggle ?? true,
      p_category_toggle: soloPrefs?.category_toggle ?? true,
    },
  );

  if (acceptError || acceptData?.success !== true) {
    return {
      success: false,
      sessionId,
      sessionName,
      boardId: null,
      inviteId: resolvedInvite.id,
      error: acceptError?.message ?? 'Failed to accept invite.',
    };
  }

  // Notify other participants that this user joined (fire-and-forget).
  // Uses dynamic import to avoid circular dependencies.
  import('./boardNotificationService')
    .then(({ notifyMemberJoined }) => {
      // Get the user's display name for the notification
      supabase
        .from('profiles')
        .select('display_name, first_name')
        .eq('id', userId)
        .maybeSingle()
        .then(({ data: profile }) => {
          notifyMemberJoined({
            sessionId,
            sessionName,
            userId,
            userName: getDisplayName(profile),
          });
        });
    })
    .catch((failure) => console.warn('[collaborationInviteService] the others were not told who joined:', failure));

  // ── Step 4: Activate session if ≥2 accepted ─────────────────────────────
  // #4943: Boards are removed, so accepting no longer creates a boards row or
  // board_collaborators seats. Activation is unchanged: the first accept that
  // brings the session to two accepted members flips it from pending to active
  // (guarded on status, so concurrent accepts are idempotent).

  const { data: allParticipants, error: participantsError } = await supabase
    .from('session_participants')
    .select('has_accepted, user_id')
    .eq('session_id', sessionId);

  if (!participantsError && allParticipants) {
    const acceptedMembers = allParticipants.filter(
      (p: { has_accepted: boolean }) => p.has_accepted === true
    );

    if (acceptedMembers.length >= 2) {
      const { error: activateError } = await supabase
        .from('collaboration_sessions')
        .update({ status: 'active', updated_at: new Date().toISOString() })
        .eq('id', sessionId)
        .eq('status', 'pending');
      if (activateError) {
        console.error('[collaborationInviteService] Error activating session:', activateError);
      }
    }
  }

  // Prefs written to JSONB in Step 3 (ORCH-0446)

  // #4265: joining the session joins its group chat — refresh the Chats list.
  refreshChatListAfterConversationChange();

  return {
    success: true,
    sessionId,
    sessionName,
    // [TRANSITIONAL] always null since #4943 removed Boards; the field goes in PR-B
    // (after the Explorer OTA floor), together with collaboration_sessions.board_id.
    boardId: null,
    inviteId: resolvedInvite.id,
  };
}

// ── Decline ───────────────────────────────────────────────────────────────────

export interface DeclineInviteParams {
  userId: string;
  inviteId?: string;
  sessionId?: string;
}

export interface DeclineInviteResult {
  success: boolean;
  inviteId?: string;
  sessionId?: string;
  error?: string;
}

/**
 * Decline a collaboration invite.
 *
 * Like accept, supports both inviteId (notifications path) and
 * sessionId (pill-bar path) entry points.
 */
export async function declineCollaborationInvite(
  params: DeclineInviteParams
): Promise<DeclineInviteResult> {
  const { userId } = params;

  // Resolve the invite row — need both inviteId and sessionId for full cleanup
  let inviteId: string | undefined;
  let sessionId: string | undefined;

  if (params.inviteId) {
    // Notifications/push path — resolve sessionId from the invite row
    const { data, error } = await supabase
      .from('collaboration_invites')
      .select('id, session_id')
      .eq('id', params.inviteId)
      .eq('invited_user_id', userId)
      .eq('status', 'pending')
      .single();

    if (error || !data) {
      return { success: false, error: 'Invite not found.' };
    }
    inviteId = data.id;
    sessionId = data.session_id;
  } else if (params.sessionId) {
    // Pill-bar path — resolve inviteId from session + user
    const { data, error } = await supabase
      .from('collaboration_invites')
      .select('id')
      .eq('session_id', params.sessionId)
      .eq('invited_user_id', userId)
      .eq('status', 'pending')
      .single();

    if (error || !data) {
      return { success: false, error: 'Invite not found.' };
    }
    inviteId = data.id;
    sessionId = params.sessionId;
  } else {
    return { success: false, error: 'Either inviteId or sessionId must be provided.' };
  }

  const { error } = await supabase
    .from('collaboration_invites')
    .update({ status: 'declined' })
    .eq('id', inviteId)
    .eq('invited_user_id', userId);

  if (error) {
    return { success: false, error: 'Failed to decline invite.' };
  }

  // Remove participant row if it exists (they may have been pre-added)
  if (sessionId) {
    await supabase
      .from('session_participants')
      .delete()
      .eq('session_id', sessionId)
      .eq('user_id', userId)
      .eq('has_accepted', false);
  }

  return { success: true, inviteId, sessionId };
}
