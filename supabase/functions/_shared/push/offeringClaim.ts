// #4931: the invitation claim for our own sender. The provider path in push-utils.ts keeps its own
// inline check, because a gate requires it to sit right before that provider's request.
import type { OfferingPushClaimReceipt, OfferingPushPayload } from "../push-utils.ts";

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Takes the durable claim just before sending. False when it is not for this exact push. */
export async function claimOffering(payload: OfferingPushPayload): Promise<boolean> {
  let claim: OfferingPushClaimReceipt;
  try {
    claim = await payload.beforeProviderIo();
  } catch (error) {
    // A rejected claim never crossed the point of no return; caller returns
    // a retryable 503 and the database remains queued.
    if (
      error instanceof Error &&
      error.message === "offering_push_claim_ineligible"
    ) throw error;
    throw new Error("offering_push_claim_unavailable");
  }
  return claim.attemptId === payload.offeringAttemptId &&
    claim.recipientUserId === payload.targetUserId &&
    claim.internalProviderClaimKey === payload.internalProviderClaimKey &&
    sameJson(claim.pushPayload, payload.persistedPushPayload) &&
    claim.pushPayload.title === payload.title &&
    claim.pushPayload.body === payload.body &&
    sameJson(payload.data ?? {}, {
      event_id: payload.persistedPushPayload.eventId,
      category_key: "offering_invitation",
      offering_attempt_id: payload.offeringAttemptId,
    });
}
