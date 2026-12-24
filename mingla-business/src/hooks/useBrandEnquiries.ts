/**
 * #4111 — Customer enquiries for the signed-in team member.
 * #4677 D — scoped to one brand when `brandId` is given (Home's To-do and the
 * chat badge pass the selected brand; the brand is in the query key, so a
 * brand switch never shows the previous brand's rows or counts). `null`
 * reads all of the member's brands (the Messages list).
 *
 * One query per filter, keyed by the factory below. brand_enquiries is in the
 * realtime publication, so the list, the Messages badge and Home's To-do
 * converge without polling; a mutation in the thread also invalidates the
 * whole family.
 */

import { useEffect, useRef } from "react";
import { useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";

import { useAuth } from "../context/AuthContext";
import { supabase } from "../services/supabase";
// #4111 — brandEnquiryList.ts, not brandEnquiriesService.ts: TopBar and Home
// use this hook on every visit, so it must not pull the full service into the
// boot chunk.
import { listBrandEnquiries } from "../services/brandEnquiryList";
import type {
  BrandEnquiryList,
  BrandEnquiryListFilter,
} from "../services/brandEnquiriesService";

export const brandEnquiryKeys = {
  all: ["brandEnquiries"] as const,
  list: (userId: string, filter: BrandEnquiryListFilter, brandId: string | null) =>
    ["brandEnquiries", "list", userId, filter, brandId ?? "all-brands"] as const,
  thread: (userId: string, enquiryId: string) =>
    ["brandEnquiries", "thread", userId, enquiryId] as const,
  muted: (userId: string, enquiryId: string) =>
    ["brandEnquiries", "muted", userId, enquiryId] as const,
  byConversation: (userId: string, conversationId: string) =>
    ["brandEnquiries", "byConversation", userId, conversationId] as const,
};

export function useBrandEnquiries(
  filter: BrandEnquiryListFilter = "open",
  options: { enabled?: boolean; brandId?: string | null } = {},
): UseQueryResult<BrandEnquiryList> {
  const brandId = options.brandId ?? null;
  const { user, isAuthReady } = useAuth();
  const userId = user?.id ?? null;
  const queryClient = useQueryClient();
  // A pre-auth read is RLS-empty and would cache "no enquiries" (ORCH-1004).
  const enabled = isAuthReady === true && userId !== null && options.enabled !== false;
  const nonce = useRef(`${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`);

  const query = useQuery({
    queryKey: userId
      ? brandEnquiryKeys.list(userId, filter, brandId)
      : (["brandEnquiries", "list-disabled", filter, brandId ?? "all-brands"] as const),
    enabled,
    queryFn: () => listBrandEnquiries(filter, brandId),
    staleTime: 15_000,
  });

  // Live updates only after the first read succeeds (the useBrandGroups rule):
  // a failed read has nothing to keep fresh, and TopBar + Home mount this on
  // every screen.
  const loaded = query.isSuccess;
  useEffect(() => {
    if (!enabled || !userId || !loaded) return;
    const channel = supabase
      .channel(`brand-enquiries:${userId}:${filter}:${brandId ?? "all"}:${nonce.current}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "brand_enquiries" }, () => {
        void queryClient.invalidateQueries({ queryKey: brandEnquiryKeys.all });
      })
      .subscribe();
    return () => {
      // removeChannel is async and can reject while the socket tears down
      // (e.g. a runtime with no WebSocket). Unhandled, that rejection ends
      // the process, so it is caught here: a failed unsubscribe is harmless.
      void Promise.resolve(supabase.removeChannel(channel)).catch(() => undefined);
    };
  }, [brandId, enabled, filter, loaded, queryClient, userId]);

  return query;
}
