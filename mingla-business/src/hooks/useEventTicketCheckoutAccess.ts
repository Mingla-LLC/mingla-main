/**
 * useEventTicketCheckoutAccess — issue #2101 [named-buyer checkout].
 *
 * The ONE query-key and cache owner for the named-buyer checkout policy. Both
 * the owner-only Business card and the public buyer eligibility read key off
 * this factory (Constitution #4 — no inline key arrays anywhere else).
 *
 * AUTH SCOPING. Eligibility is a per-identity fact, so the public key carries an
 * `authScope` of the signed-in UUID or the literal `'anon'`. A sign-in,
 * sign-out or user change cancels and REMOVES the previous `eligibility(eventId)`
 * subtree before the new scoped key fetches, so one viewer can never read a
 * decision computed for another (Constitution #6). No token ever enters a key.
 *
 * `loading` BINDING (recorded gap in the Amendment 7 review, non-blocking
 * finding 2). `loading` means "no eligibility data yet FOR THE CURRENT AUTH
 * SCOPE" — never a background refetch over data already resolved for that
 * scope. Amendment 1 §A7 pins `staleTime: 0` + `refetchOnMount: 'always'`, so
 * reading `isFetching` here would re-disable the primary CTA on EVERY mount
 * even with resolved data — precisely the bug class registered at
 * `docs/INVARIANT_REGISTRY.md:6537` (a fetched list must not be downgraded to
 * loading because a background fetch is in flight). The binding below is
 * therefore `data === undefined` for the scoped key, which is still fail-closed
 * (no eligibility is ever fabricated before the first resolution) while a
 * refetch keeps serving the last resolved decision.
 */

import { useCallback, useEffect, useMemo, useRef } from "react";
import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
} from "@tanstack/react-query";

import { useAuth } from "../context/AuthContext";
import {
  addSelfToEventTicketCheckoutAccess,
  addUsernameToEventTicketCheckoutAccess,
  fetchEventTicketCheckoutAccess,
  fetchPublicTicketCheckoutAccess,
  eventTicketCheckoutAccessErrorCode,
  removeEventTicketCheckoutAccessMember,
  setEventTicketCheckoutAccessMode,
  type EventTicketCheckoutAccess,
  type EventTicketCheckoutAccessMutationResult,
  type PublicTicketCheckoutAccess,
} from "../services/eventTicketCheckoutAccessService";
import { hintedCheckoutAccess } from "../services/checkoutAccessHints";
import { isBusinessAuthScopeResolved } from "../utils/authReadiness";

export const eventTicketCheckoutAccessKeys = {
  all: ["eventTicketCheckoutAccess"] as const,
  event: (eventId: string) =>
    [...eventTicketCheckoutAccessKeys.all, eventId] as const,
  business: (eventId: string) =>
    [...eventTicketCheckoutAccessKeys.event(eventId), "business"] as const,
  eligibility: (eventId: string) =>
    [...eventTicketCheckoutAccessKeys.event(eventId), "eligibility"] as const,
  eligibilityFor: (eventId: string, authScope: string) =>
    [...eventTicketCheckoutAccessKeys.eligibility(eventId), authScope] as const,
};

export interface PublicTicketCheckoutEligibility {
  /** True ONLY until the first resolution for the current auth scope. */
  loading: boolean;
  error: boolean;
  data: PublicTicketCheckoutAccess | undefined;
  refetch: () => void;
}

/**
 * The anon-tolerant public eligibility read. It reads `useAuth` ONLY to learn
 * WHICH identity it is reading for — never to require one.
 *
 * issue #2181 [anon checkout gate]. This used to gate on `isAuthReady`, which
 * means "a usable bearer token is attached" and is permanently FALSE for a
 * signed-out visitor. The read therefore never fired for exactly the visitors
 * it was written to serve: the query stayed disabled, `loading` never cleared,
 * and the fail-closed consumers disabled every purchase entry forever. The
 * gate is now `isBusinessAuthScopeResolved`, which treats a resolved
 * signed-out visitor as a KNOWN identity ('anon') rather than an unresolved
 * one. `bootstrapping`, `refreshing` and `error` remain unresolved and remain
 * fail-closed — no eligibility is ever fabricated before the identity settles.
 */
export const usePublicTicketCheckoutEligibility = (
  eventId: string,
): PublicTicketCheckoutEligibility => {
  const { user, authStatus, isAuthReady } = useAuth();
  const queryClient = useQueryClient();
  // Identity is settled for a ready signed-in session OR a resolved signed-out
  // visitor. This is the ONE gate for both `enabled` and `loading` below.
  const isAuthScopeResolved = isBusinessAuthScopeResolved(
    authStatus,
    isAuthReady,
  );
  // Unchanged by #2181, and still correct: the scope names the identity the
  // SERVER decides for, because the query now only runs in a resolved state.
  // `isAuthReady` means a token is attached and `user.id` is the scope, while
  // `signed_out` always carries a null `user` and so scopes to 'anon'. A
  // key/identity mismatch is therefore not reachable through the gate above.
  const authScope = user?.id ?? "anon";
  const previousScopeRef = useRef<string | null>(null);

  useEffect(() => {
    if (!isAuthScopeResolved) return;
    const previous = previousScopeRef.current;
    previousScopeRef.current = authScope;
    if (previous === null || previous === authScope) return;
    // Identity changed: drop every decision computed for the old scope before
    // the new scoped key fetches. Because a resolved sign-OUT is now an
    // identity transition too, signing out purges the signed-in decision
    // instead of leaving it cached (Constitution #6).
    const key = eventTicketCheckoutAccessKeys.eligibility(eventId);
    void queryClient.cancelQueries({ queryKey: key });
    queryClient.removeQueries({ queryKey: key });
  }, [authScope, eventId, isAuthScopeResolved, queryClient]);

  const query = useQuery({
    queryKey: eventTicketCheckoutAccessKeys.eligibilityFor(eventId, authScope),
    // Anon-tolerant, and fired as soon as the IDENTITY has settled — signed-in
    // or signed-out. Firing before that would key a decision under 'anon' for
    // a user who is in fact signed in, and then serve it from cache.
    enabled: eventId.length > 0 && isAuthScopeResolved,
    staleTime: 0,
    refetchOnMount: "always",
    queryFn: () => fetchPublicTicketCheckoutAccess(eventId),
    // #4518 N1 — when the same-origin page bundle already said "this sale is
    // open to everyone", start from that answer. `staleTime: 0` and
    // `refetchOnMount: "always"` still re-read it in the background, so a
    // sale that was restricted since is corrected, and the server decides
    // regardless. A restricted sale has no hint and loads exactly as before.
    initialData: () => hintedCheckoutAccess(eventId),
  });

  const refetch = useCallback((): void => {
    void query.refetch();
  }, [query]);

  return {
    // Initial resolution ONLY. `isFetching` is deliberately NOT read here.
    loading:
      !isAuthScopeResolved || (query.data === undefined && !query.isError),
    // #4518 — an error is "we have NO answer for this viewer". A background
    // re-read that fails on a weak connection must not throw away the answer
    // already held for the same viewer and lock an open sale.
    error: query.isError && query.data === undefined,
    data: query.data,
    refetch,
  };
};

export interface EventTicketCheckoutAccessAdmin {
  loading: boolean;
  error: unknown;
  data: EventTicketCheckoutAccess | undefined;
  refetch: () => void;
  addSelf: UseMutationResult<
    EventTicketCheckoutAccessMutationResult,
    unknown,
    { expectedConfigRevision: number; requestId: string }
  >;
  addUsername: UseMutationResult<
    EventTicketCheckoutAccessMutationResult,
    unknown,
    { username: string; expectedConfigRevision: number; requestId: string }
  >;
  removeMember: UseMutationResult<
    EventTicketCheckoutAccessMutationResult,
    unknown,
    { membershipId: string; expectedConfigRevision: number; requestId: string }
  >;
  setMode: UseMutationResult<
    EventTicketCheckoutAccessMutationResult,
    unknown,
    {
      mode: "unrestricted" | "named_buyers";
      expectedConfigRevision: number;
      requestId: string;
    }
  >;
}

/** Owner-only Business read + the four mutations. */
export const useEventTicketCheckoutAccess = (
  eventId: string,
): EventTicketCheckoutAccessAdmin => {
  const { isAuthReady } = useAuth();
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: eventTicketCheckoutAccessKeys.business(eventId),
    enabled: eventId.length > 0 && isAuthReady,
    staleTime: 0,
    queryFn: () => fetchEventTicketCheckoutAccess(eventId),
    // #3281 — FORBIDDEN means the caller is not the brand owner; asking again
    // cannot change that, so the card shows its owner-only line at once.
    retry: (failureCount, error) =>
      eventTicketCheckoutAccessErrorCode(error) !== "FORBIDDEN" && failureCount < 3,
  });

  // Every successful mutation invalidates the owner view AND the FULL public
  // eligibility subtree for this event, so a buyer preview can never keep a
  // decision the policy just superseded.
  const invalidate = useCallback((): void => {
    void queryClient.invalidateQueries({
      queryKey: eventTicketCheckoutAccessKeys.business(eventId),
    });
    void queryClient.invalidateQueries({
      queryKey: eventTicketCheckoutAccessKeys.eligibility(eventId),
    });
    void queryClient.refetchQueries({
      queryKey: eventTicketCheckoutAccessKeys.eligibility(eventId),
    });
  }, [eventId, queryClient]);

  const addSelf = useMutation({
    mutationFn: (input: {
      expectedConfigRevision: number;
      requestId: string;
    }) => addSelfToEventTicketCheckoutAccess({ eventId, ...input }),
    onSuccess: invalidate,
  });

  const addUsername = useMutation({
    mutationFn: (input: {
      username: string;
      expectedConfigRevision: number;
      requestId: string;
    }) => addUsernameToEventTicketCheckoutAccess({ eventId, ...input }),
    onSuccess: invalidate,
  });

  const removeMember = useMutation({
    mutationFn: (input: {
      membershipId: string;
      expectedConfigRevision: number;
      requestId: string;
    }) => removeEventTicketCheckoutAccessMember({ eventId, ...input }),
    onSuccess: invalidate,
  });

  const setMode = useMutation({
    mutationFn: (input: {
      mode: "unrestricted" | "named_buyers";
      expectedConfigRevision: number;
      requestId: string;
    }) => setEventTicketCheckoutAccessMode({ eventId, ...input }),
    onSuccess: invalidate,
  });

  const refetch = useCallback((): void => {
    void query.refetch();
  }, [query]);

  return useMemo(
    () => ({
      loading: !isAuthReady || (query.data === undefined && !query.isError),
      error: query.isError ? query.error : null,
      data: query.data,
      refetch,
      addSelf,
      addUsername,
      removeMember,
      setMode,
    }),
    [
      isAuthReady,
      query.data,
      query.isError,
      query.error,
      refetch,
      addSelf,
      addUsername,
      removeMember,
      setMode,
    ],
  );
};
