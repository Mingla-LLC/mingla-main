/**
 * #4931 — the Accept and Decline buttons on a push. They call the same functions
 * the screens call, then say what happened. Import-free so it runs under
 * node:test.
 */
export type PushActionId = 'accept' | 'decline';

export interface PushActionServices {
  acceptFriend: (requestId: string) => Promise<void>;
  declineFriend: (requestId: string) => Promise<void>;
  acceptPair: (requestId: string) => Promise<void>;
  declinePair: (requestId: string) => Promise<void>;
  acceptPlanInvite: (inviteId: string) => Promise<void>;
  declinePlanInvite: (inviteId: string) => Promise<void>;
}

export type PushActionKind = 'friend' | 'pair' | 'plan';

const KINDS: Record<string, { kind: PushActionKind; idKey: 'requestId' | 'inviteId' }> = {
  friend_request_received: { kind: 'friend', idKey: 'requestId' },
  pair_request_received: { kind: 'pair', idKey: 'requestId' },
  collaboration_invite_received: { kind: 'plan', idKey: 'inviteId' },
};

export function isPushActionId(value: unknown): value is PushActionId {
  return value === 'accept' || value === 'decline';
}

export type PushActionResult =
  /** Done: say so. */
  | { status: 'done'; kind: PushActionKind; action: PushActionId }
  /** Not done: say so and open the request. */
  | { status: 'failed'; kind: PushActionKind; action: PushActionId; error?: unknown }
  /** Not a button we know: open the push like a normal tap. */
  | { status: 'unsupported' };

export async function runPushAction(
  action: PushActionId,
  data: Record<string, unknown>,
  services: PushActionServices,
): Promise<PushActionResult> {
  const entry = KINDS[typeof data.type === 'string' ? data.type : ''];
  if (!entry) return { status: 'unsupported' };
  const { kind, idKey } = entry;
  // `relatedId` is what today's sender fills for these kinds.
  const id = [data[idKey], data.relatedId].find((v): v is string => typeof v === 'string' && v.length > 0);
  if (!id) return { status: 'failed', kind, action };
  const call = {
    friend: { accept: services.acceptFriend, decline: services.declineFriend },
    pair: { accept: services.acceptPair, decline: services.declinePair },
    plan: { accept: services.acceptPlanInvite, decline: services.declinePlanInvite },
  }[kind][action];
  try {
    await call(id);
    return { status: 'done', kind, action };
  } catch (error) {
    console.warn('[push] button action failed:', error instanceof Error ? error.message : 'unknown');
    return { status: 'failed', kind, action, error };
  }
}
