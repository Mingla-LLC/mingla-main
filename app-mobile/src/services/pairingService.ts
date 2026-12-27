import { supabase, trackedInvoke } from "./supabase";
import { getSessionUser } from "./sessionUser";
import { tellAsker } from "./tellAsker";
import { extractFunctionError } from "../utils/edgeFunctionError";
import { generateInitials } from "../utils/stringUtils";
import { getDisplayName } from "../utils/getDisplayName";

// ── Types ───────────────────────────────────────────────────────────────────

export interface PairingPill {
  id: string;
  type: "active" | "pending_request" | "pending_invite";
  displayName: string;
  firstName: string | null;
  avatarUrl: string | null;
  initials: string;
  pillState:
    | "active"
    | "pending_active"
    | "greyed_waiting_friend"
    | "greyed_waiting_pair"
    | "greyed_waiting_signup";
  statusMessage: string | null;
  pairedUserId: string | null;
  birthday: string | null;
  gender: string | null;
  pairingId: string | null;
  pairRequestId: string | null;
  pendingInviteId: string | null;
  createdAt: string;
  /** Issue #4114 QA: a Tier 3 invite whose text did not go out (pending_pair_invites.sms_status). */
  inviteSmsFailed?: boolean;
}

export interface PairRequest {
  id: string;
  senderId: string;
  receiverId: string;
  senderName: string;
  senderAvatar: string | null;
  receiverName: string;
  receiverAvatar: string | null;
  status: "pending" | "accepted" | "declined" | "cancelled" | "unpaired";
  visibility: "visible" | "hidden_until_friend";
  createdAt: string;
}

export interface SendPairRequestResponse {
  success?: boolean;
  tier: 1 | 2 | 3;
  requestId?: string | null;
  inviteId?: string;
  friendRequestId?: string | null;
  message?: string;
  pillState:
    | "pending_active"
    | "greyed_waiting_friend"
    | "greyed_waiting_signup"
    | null;
  /** Issue #4114 (D16): the friend request went without the pair (free limit). */
  friendOnly?: boolean;
  pairingLimitReached?: boolean;
  /** Issue #4114: Tier 3 only — did the invite text go out? */
  smsStatus?: "sent" | "failed";
  /** Issue #4114: Tier 3 only — the OneLink for the share-sheet fallback. */
  inviteLink?: string;
}

/**
 * Issue #4114: a hidden pair request that rides on an incoming friend request
 * (from "Add a friend"), so the Requests tab can show ONE combined row.
 */
export interface HiddenIncomingPairRequest {
  id: string;
  senderId: string;
  gatedByFriendRequestId: string | null;
  pendingPhoneE164: string | null;
}

/**
 * Issue #4114: the accept-path limit error, keeping WHO is at the limit so the
 * app opens the paywall only when it is the person tapping Accept. The message
 * stays the bare 'pairing_limit_reached' token every caller already checks.
 */
export class PairingLimitError extends Error {
  readonly limitedUserId: string | null;
  constructor(limitedUserId: string | null) {
    super("pairing_limit_reached");
    this.name = "PairingLimitError";
    this.limitedUserId = limitedUserId;
  }
}

const LIMIT_USER_RE = /^pairing_limit_reached:\s*([0-9a-f-]{36})/i;

/** The user id named in the accept-path limit error, if any (pure). */
export function parsePairingLimitUserId(message: string | null | undefined): string | null {
  const match = LIMIT_USER_RE.exec(message ?? "");
  return match ? match[1].toLowerCase() : null;
}

// ── Helpers ─────────────────────────────────────────────────────────────────

async function getCurrentUserId(): Promise<string> {
  const { data: { user } } = await getSessionUser();
  if (!user) throw new Error("Not authenticated");
  return user.id;
}

interface PairPartnerDetails {
  id: string;
  display_name: string | null;
  first_name: string | null;
  last_name: string | null;
  avatar_url: string | null;
  birthday: string | null;
  gender: string | null;
}

/**
 * Issue #3969 — names, avatars, and (only for people paired with the caller
 * or in a pending pair request with them) birthday and gender.
 */
async function fetchPairPartnerDetails(userIds: string[]): Promise<PairPartnerDetails[]> {
  if (userIds.length === 0) return [];
  const { data, error } = await supabase.rpc("issue_3969_pair_partner_details", {
    p_user_ids: userIds,
  });
  if (error) throw new Error(error.message);
  return (data ?? []) as PairPartnerDetails[];
}

// ── Service Functions ───────────────────────────────────────────────────────

/**
 * Fetch all pairings + pending pair requests for pill rendering.
 * Returns a sorted list: active first, then pending by createdAt desc.
 */
export async function fetchPairingPills(userId: string): Promise<PairingPill[]> {
  const pills: PairingPill[] = [];

  // 1. Query active pairings (a row existing in pairings IS the active state — no status column)
  const { data: pairings, error: pairingsError } = await supabase
    .from("pairings")
    .select(`
      id,
      user_a_id,
      user_b_id,
      pair_request_id,
      created_at
    `)
    .or(`user_a_id.eq.${userId},user_b_id.eq.${userId}`);

  if (pairingsError) throw new Error(pairingsError.message);

  if (pairings && pairings.length > 0) {
    // Get the partner user IDs
    const partnerIds = pairings.map((p) =>
      p.user_a_id === userId ? p.user_b_id : p.user_a_id
    );

    // Batch-fetch partner profiles
    const partnerProfiles = await fetchPairPartnerDetails(partnerIds);

    const profileMap = new Map(
      partnerProfiles.map((p) => [p.id, p])
    );

    for (const pairing of pairings) {
      const partnerId =
        pairing.user_a_id === userId ? pairing.user_b_id : pairing.user_a_id;
      const profile = profileMap.get(partnerId);
      const displayName = getDisplayName(profile);

      pills.push({
        id: `pairing-${pairing.id}`,
        type: "active",
        displayName,
        firstName: profile?.first_name ?? null,
        avatarUrl: profile?.avatar_url ?? null,
        initials: generateInitials(displayName),
        pillState: "active",
        statusMessage: null,
        pairedUserId: partnerId,
        birthday: profile?.birthday ?? null,
        gender: profile?.gender ?? null,
        pairingId: pairing.id,
        pairRequestId: pairing.pair_request_id ?? null,
        pendingInviteId: null,
        createdAt: pairing.created_at,
      });
    }
  }

  // 2. Query outgoing pending pair_requests
  const { data: outgoingRequests, error: requestsError } = await supabase
    .from("pair_requests")
    .select(`
      id,
      sender_id,
      receiver_id,
      status,
      visibility,
      gated_by_friend_request_id,
      created_at
    `)
    .eq("sender_id", userId)
    .eq("status", "pending");

  if (requestsError) throw new Error(requestsError.message);

  if (outgoingRequests && outgoingRequests.length > 0) {
    // Batch-fetch receiver profiles
    const receiverIds = outgoingRequests.map((r) => r.receiver_id);
    const receiverProfiles = await fetchPairPartnerDetails(receiverIds);

    const recProfileMap = new Map(
      receiverProfiles.map((p) => [p.id, p])
    );

    // For hidden_until_friend requests, check gated friend_request status
    const gatedFrIds = outgoingRequests
      .filter((r) => r.visibility === "hidden_until_friend" && r.gated_by_friend_request_id)
      .map((r) => r.gated_by_friend_request_id!);

    let friendRequestMap = new Map<string, string>();
    if (gatedFrIds.length > 0) {
      const { data: friendRequests, error: frError } = await supabase
        .from("friend_requests")
        .select("id, status")
        .in("id", gatedFrIds);

      if (!frError && friendRequests) {
        friendRequestMap = new Map(
          friendRequests.map((fr) => [fr.id, fr.status])
        );
      }
    }

    for (const request of outgoingRequests) {
      const profile = recProfileMap.get(request.receiver_id);
      const displayName = getDisplayName(profile);

      let pillState: PairingPill["pillState"];
      if (request.visibility === "visible") {
        // Tier 1: friend exists, waiting for pair accept
        pillState = "pending_active";
      } else {
        // Tier 2: hidden_until_friend — check gated friend_request status
        const frStatus = request.gated_by_friend_request_id
          ? friendRequestMap.get(request.gated_by_friend_request_id)
          : undefined;
        if (frStatus === "accepted") {
          pillState = "greyed_waiting_pair";
        } else {
          pillState = "greyed_waiting_friend";
        }
      }

      pills.push({
        id: `request-${request.id}`,
        type: "pending_request",
        displayName,
        firstName: profile?.first_name ?? null,
        avatarUrl: profile?.avatar_url ?? null,
        initials: generateInitials(displayName),
        pillState,
        statusMessage: null,
        pairedUserId: request.receiver_id,
        birthday: profile?.birthday ?? null,
        gender: profile?.gender ?? null,
        pairingId: null,
        pairRequestId: request.id,
        pendingInviteId: null,
        createdAt: request.created_at,
      });
    }
  }

  // 3. Query pending_pair_invites (Tier 3 pre-signup)
  const { data: pendingInvites, error: invitesError } = await supabase
    .from("pending_pair_invites")
    // Issue #4114 QA: `*` so the row carries sms_status (20271230084114) and an
    // app that reaches a database without it yet still lists the invite.
    .select("*")
    .eq("inviter_id", userId)
    .eq("status", "pending");

  if (invitesError) throw new Error(invitesError.message);

  if (pendingInvites && pendingInvites.length > 0) {
    for (const invite of pendingInvites) {
      const displayName = invite.phone_e164;
      pills.push({
        id: `invite-${invite.id}`,
        type: "pending_invite",
        displayName,
        firstName: null,
        avatarUrl: null,
        initials: generateInitials(displayName),
        pillState: "greyed_waiting_signup",
        statusMessage: null,
        pairedUserId: null,
        birthday: null,
        gender: null,
        pairingId: null,
        pairRequestId: null,
        pendingInviteId: invite.id,
        createdAt: invite.created_at,
        inviteSmsFailed: (invite as { sms_status?: string | null }).sms_status === "failed",
      });
    }
  }

  // 4. Sort: active first, then pending by createdAt desc
  pills.sort((a, b) => {
    if (a.pillState === "active" && b.pillState !== "active") return -1;
    if (a.pillState !== "active" && b.pillState === "active") return 1;
    return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
  });

  return pills;
}

/**
 * Fetch incoming visible pair requests (for notifications).
 */
export async function fetchIncomingPairRequests(userId: string): Promise<PairRequest[]> {
  const { data: requests, error } = await supabase
    .from("pair_requests")
    .select(`
      id,
      sender_id,
      receiver_id,
      status,
      visibility,
      created_at
    `)
    .eq("receiver_id", userId)
    .eq("status", "pending")
    .eq("visibility", "visible");

  if (error) throw new Error(error.message);
  if (!requests || requests.length === 0) return [];

  // Batch-fetch sender and receiver profiles
  const allUserIds = [
    ...new Set(requests.flatMap((r) => [r.sender_id, r.receiver_id])),
  ];

  const { data: profiles, error: profilesError } = await supabase
    .from("profiles")
    .select("id, display_name, first_name, last_name, avatar_url")
    .in("id", allUserIds);

  if (profilesError) throw new Error(profilesError.message);

  const profileMap = new Map(
    (profiles || []).map((p) => [p.id, p])
  );

  return requests.map((r) => {
    const senderProfile = profileMap.get(r.sender_id);
    const receiverProfile = profileMap.get(r.receiver_id);

    return {
      id: r.id,
      senderId: r.sender_id,
      receiverId: r.receiver_id,
      senderName: getDisplayName(senderProfile),
      senderAvatar: senderProfile?.avatar_url ?? null,
      receiverName: getDisplayName(receiverProfile),
      receiverAvatar: receiverProfile?.avatar_url ?? null,
      status: r.status,
      visibility: r.visibility,
      createdAt: r.created_at,
    };
  });
}

/**
 * Issue #4114: pending pair requests to me that are still hidden behind a
 * friend request (RLS lets the receiver read them).
 */
export async function fetchIncomingHiddenPairRequests(userId: string): Promise<HiddenIncomingPairRequest[]> {
  const { data, error } = await supabase
    .from("pair_requests")
    .select("id, sender_id, gated_by_friend_request_id, pending_phone_e164")
    .eq("receiver_id", userId)
    .eq("status", "pending")
    .eq("visibility", "hidden_until_friend");

  if (error) throw new Error(error.message);
  return (data ?? []).map((row) => ({
    id: row.id,
    senderId: row.sender_id,
    gatedByFriendRequestId: row.gated_by_friend_request_id ?? null,
    pendingPhoneE164: row.pending_phone_e164 ?? null,
  }));
}

/**
 * Send pair request (calls edge function via trackedInvoke).
 */
export async function sendPairRequest(params: {
  friendUserId?: string;
  phoneE164?: string;
}): Promise<SendPairRequestResponse> {
  const { data, error } = await trackedInvoke<SendPairRequestResponse>(
    "send-pair-request",
    { body: params }
  );

  if (error) {
    const msg = await extractFunctionError(
      error,
      "Failed to send pair request"
    );
    throw new Error(msg);
  }

  if (!data) {
    throw new Error("No response from server");
  }

  return data;
}

/**
 * Accept pair request (calls RPC).
 */
export async function acceptPairRequest(
  requestId: string
): Promise<{ pairingId: string; pairedWithUserId: string }> {
  const { data, error } = await supabase.rpc("accept_pair_request_atomic", {
    p_request_id: requestId,
  });

  if (error) {
    // ORCH-1239: the accept-path limit guard raises
    // 'pairing_limit_reached: <uuid> has reached the pairing limit'. Normalize to
    // the bare 'pairing_limit_reached' token so callers key on the SAME string
    // the send path uses (uniform paywall handling).
    if (error.message?.startsWith("pairing_limit_reached")) {
      throw new PairingLimitError(parsePairingLimitUserId(error.message));
    }
    // #4931: the code says whether trying again can work.
    throw Object.assign(new Error(error.message), { code: error.code });
  }

  // The RPC returns a JSON result — parse if it's a string
  const result = typeof data === "string" ? JSON.parse(data) : data;

  // #4931: every accept (friends sheet, bell, push) tells the asker here. The server refuses a
  // second accept above, and nobody waits for the push.
  void getCurrentUserId()
    .then((accepterId) => tellAsker("send-pair-accepted-notification", {
      accepterId,
      senderId: result.paired_with_user_id,
      requestId,
    }))
    .catch((failure) => console.warn("[pairingService] the asker was not told of the pair:", failure));

  return {
    pairingId: result.pairing_id,
    pairedWithUserId: result.paired_with_user_id,
  };
}

/**
 * Decline pair request.
 */
export async function declinePairRequest(requestId: string): Promise<void> {
  const userId = await getCurrentUserId();

  const { error } = await supabase
    .from("pair_requests")
    .update({ status: "declined" })
    .eq("id", requestId)
    .eq("receiver_id", userId);

  if (error) throw new Error(error.message);
}

/**
 * Cancel outgoing pair request.
 * Also cancels the gated friend_request if it was created by this pairing flow.
 */
export async function cancelPairRequest(requestId: string): Promise<void> {
  const userId = await getCurrentUserId();

  // 1. Fetch the pair_request to get gated_by_friend_request_id
  const { data: request, error: fetchError } = await supabase
    .from("pair_requests")
    .select("id, sender_id, gated_by_friend_request_id")
    .eq("id", requestId)
    .single();

  if (fetchError) throw new Error(fetchError.message);

  // 2. Update pair_requests set status = 'cancelled'
  const { error: updateError } = await supabase
    .from("pair_requests")
    .update({ status: "cancelled" })
    .eq("id", requestId)
    .eq("sender_id", userId);

  if (updateError) throw new Error(updateError.message);

  // 3. If gated_by_friend_request_id exists, also cancel that friend_request
  //    ONLY if the friend_request sender matches the pair_request sender
  if (request.gated_by_friend_request_id) {
    const { error: frError } = await supabase
      .from("friend_requests")
      .update({ status: "declined" })
      .eq("id", request.gated_by_friend_request_id)
      .eq("sender_id", request.sender_id);

    if (frError) {
      console.warn(
        "[pairingService] Failed to cancel gated friend_request:",
        frError.message
      );
    }
  }
}

/**
 * Cancel pending invite (Tier 3 pre-conversion).
 */
export async function cancelPairInvite(inviteId: string): Promise<void> {
  const { error } = await supabase
    .from("pending_pair_invites")
    .update({ status: "cancelled" })
    .eq("id", inviteId);

  if (error) throw new Error(error.message);
}

/**
 * Unpair — atomic RPC that deletes the pairing, marks pair_request as 'unpaired',
 * and cascades to custom_holidays. SECURITY DEFINER bypasses RLS.
 */
export async function unpair(pairingId: string): Promise<void> {
  const { error } = await supabase.rpc('unpair_atomic', {
    p_pairing_id: pairingId,
  });

  if (error) {
    console.error("[pairingService] unpair_atomic failed:", error.message);
    throw new Error(error.message);
  }
}
