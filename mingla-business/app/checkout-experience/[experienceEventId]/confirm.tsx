/**
 * Experience confirmation screen. META-ORCH-1059 Sub-D — mirror of
 * `app/checkout-trip/[tripEventId]/confirm.tsx` for experiences.
 *
 * Route: /checkout-experience/{experienceEventId}/confirm
 *
 * Reached via paid /payment success (native + web), or free /buyer reserve.
 * Inherits the ORCH-0852 web sync-confirm + Realtime fallback verbatim. The
 * `confirmTicketCheckout` service + Realtime subscription are event_type-
 * agnostic (COMMS-0014/0016 — shared money path).
 */

import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Platform, StyleSheet, Text, View } from "react-native";
// #4514 — the after-purchase form hand-off renders fields here: the wrapper
// keeps a focused field clear of the keyboard (orch-0892).
import { ScrollView } from "../../../src/wrappers/SmartScrollView";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useLocalSearchParams, useNavigation, useRouter } from "expo-router";
// META-ORCH-1187 [Growth Analytics Hub] — purchase conversion (native; no-op on
// web — buyer-web capture is a separate leg).
import { postHogService } from "../../../src/services/postHogService";

import { radius as radiusTokens, space } from "../../../src/constants/designSystem";
import { CheckoutHero, youreInLine } from "../../../src/components/checkout/CheckoutHero";
import { checkoutStyles, color, materials } from "../../../src/components/checkout/checkoutTheme";
import { BUYER_CLAIM_COPY } from "../../../src/constants/buyerClaimCopy";
import { usePublicExperienceById } from "../../../src/hooks/usePublicExperience";

import { Icon } from "../../../src/components/ui/Icon";
import { useCart } from "../../../src/components/checkout/CartContext";
import { BuyerCheckoutReceipt } from "../../../src/components/checkout/BuyerCheckoutReceipt";
import { BusinessCheckoutSent } from "../../../src/components/checkout/BusinessCheckoutSent";
import {
  clearCheckoutResumePayload,
  readCheckoutResumePayload,
} from "../../../src/components/checkout/checkoutPersistence";
import { BuyerClaimCard } from "../../../src/components/offering/LazyPublicParts";
// issue #3281 3d/3e — the booked view of the stops (this route's chunk only).
import { ExperienceBookedStopsCard } from "../../../src/components/checkout/ExperienceBookedStopsCard";
import { resolveTheme } from "@mingla/offering-rendering/themeResolver";
import { LazyYoureInFollowCard as YoureInFollowCard } from "../../../src/components/checkout/LazyYoureInFollowCard";

// #5022 — the loyalty line waits until the page is idle; the page is whole without it.
const BuyerLoyaltyLine = React.lazy(() =>
  new Promise((idle) => (globalThis.requestIdleCallback ?? ((run) => setTimeout(run, 2000)))(idle))
    .then(() => import("../../../src/components/buyer/BuyerLoyaltyLine"))
    .catch(() => ({ default: (): null => null })),
);
// #4514 wave 5 — "After they purchase": the hand-off to the page's form loads
// through the ONE forms lazy owner, never in the eager bundle.
const PurchaseFormHandoff = React.lazy(() =>
  import("../../../src/components/checkout/intake/formRenderingPrimitives").then(
    (module) => ({ default: module.PurchaseFormHandoff }),
  ),
);
import {
  TicketConfirmVerdictHero,
  type TicketConfirmEnding,
} from "../../../src/components/checkout/TicketConfirmVerdictHero";
import {
  awaitTicketConfirmation,
  confirmTicketCheckout,
} from "../../../src/services/ticketCheckoutService";
import { mintClaimLinkHandoff } from "../../../src/services/claimLinkService";
import { useOrderRealtimeSubscription } from "../../../src/hooks/useOrderRealtimeSubscription";
// META-ORCH-1187 LEG 2 — buyer-web conversion capture (web-only; native no-op).
import {
  captureWeb,
  fireAdPurchase,
  gaEvent,
  postAttributionConversion,
} from "../../../src/analytics/webAnalytics";
export default function CheckoutExperienceConfirmScreen(): React.ReactElement | null {
  const [isClient, setIsClient] = useState<boolean>(false);
  useEffect(() => {
    const id = setTimeout(() => setIsClient(true), 0);
    return (): void => {
      clearTimeout(id);
    };
  }, []);

  const clientReady = Platform.OS !== "web" || isClient;
  if (!clientReady) return null;
  return <CheckoutExperienceConfirmScreenInner isClient={clientReady} />;
}

function CheckoutExperienceConfirmScreenInner({
  isClient,
}: {
  isClient: boolean;
}): React.ReactElement | null {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const navigation = useNavigation();
  const params = useLocalSearchParams<{ experienceEventId: string }>();
  const experienceEventId =
    typeof params.experienceEventId === "string"
      ? params.experienceEventId
      : null;

  const query = usePublicExperienceById(experienceEventId);
  const experience = query.data?.experience ?? null;
  const experienceBrand = query.data?.brand ?? null;
  const purchaseBrandId = experience?.brandId ?? experienceBrand?.id ?? null;
  const {
    lines,
    buyer,
    result,
    recordResult,
    setLineQuantity,
    setBuyer,
    setBookedStartAt,
  } = useCart();

  const [realtimePending, setRealtimePending] = useState<boolean>(false);
  // Surface parity with the event and trip screens. A verified terminal
  // payment outcome (#2198 copy), an expired checkout, a refused sale whose
  // payment is unsettled, or a spent 60 s confirmation budget — all decided by
  // `awaitTicketConfirmation` alone; this screen only renders them.
  const [terminalFailure, setTerminalFailure] = useState<string | null>(null);
  const [confirmEnding, setConfirmEnding] =
    useState<TicketConfirmEnding | null>(null);
  const [pendingSession, setPendingSession] = useState<{
    checkoutSessionId: string;
    buyerStatusToken: string;
  } | null>(null);
  const exitingViaCtaRef = useRef<boolean>(false);

  useEffect(() => {
    const sub = navigation.addListener(
      "beforeRemove" as never,
      ((e: { preventDefault: () => void }) => {
        if (exitingViaCtaRef.current) return;
        e.preventDefault();
      }) as never,
    );
    return (): void => sub();
  }, [navigation]);

  useEffect(() => {
    if (Platform.OS !== "web" || !isClient) return;
    const win = (
      globalThis as unknown as {
        window?: {
          addEventListener?: (
            type: string,
            listener: (e: BeforeUnloadEvent) => void,
          ) => void;
          removeEventListener?: (
            type: string,
            listener: (e: BeforeUnloadEvent) => void,
          ) => void;
          history?: {
            pushState?: (state: unknown, title: string, url?: string) => void;
          };
        };
      }
    ).window;
    if (win === undefined) return;
    win.history?.pushState?.(null, "", "");
    const handler = (): void => {
      if (exitingViaCtaRef.current) return;
      win.history?.pushState?.(null, "", "");
    };
    win.addEventListener?.(
      "popstate",
      handler as unknown as (e: BeforeUnloadEvent) => void,
    );
    return (): void => {
      win.removeEventListener?.(
        "popstate",
        handler as unknown as (e: BeforeUnloadEvent) => void,
      );
    };
  }, [isClient]);

  // ----- ORCH-0852 web sync-confirm + Realtime fallback -----
  useEffect(() => {
    if (Platform.OS !== "web") return;
    if (!isClient) return;
    if (experienceEventId === null) return;
    if (result !== null) return;
    const win = globalThis as unknown as {
      sessionStorage?: Storage;
      location?: { search?: string };
    };
    const search = win.location?.search ?? "";
    if (!/[?&]cs=/.test(search)) return;
    let payload = readCheckoutResumePayload(
      win.sessionStorage,
      experienceEventId,
    );
    if (payload === null) {
      const sp = new URLSearchParams(search);
      const csi = sp.get("csi");
      const bst = sp.get("bst");
      if (csi !== null && csi.length > 0 && bst !== null && bst.length > 0) {
        payload = {
          checkoutSessionId: csi,
          buyerStatusToken: bst,
          lines: [],
          buyer: { name: "", email: "", phone: "", marketingOptIn: true }, // #4273: buying opts in
        };
      }
    }
    if (payload === null) return;

    if (lines.length === 0) {
      for (const l of payload.lines) {
        setLineQuantity({
          ticketTypeId: l.ticketTypeId,
          ticketName: l.ticketName,
          unitPrice: l.unitPrice,
          unitPriceGbp: l.unitPriceGbp,
          currency: l.currency,
          isFree: l.isFree,
          quantity: l.quantity,
        });
      }
    }
    if (buyer.email.length === 0 && buyer.phone.length === 0) {
      setBuyer(payload.buyer);
    }
    if (
      payload.bookedStartAt !== undefined &&
      payload.bookedStartAt !== null &&
      payload.bookedStartAt.length > 0
    ) {
      setBookedStartAt(payload.bookedStartAt);
    }

    let cancelled = false;
    // Arms the Realtime safety net below, ALONGSIDE the confirm poll.
    const armRealtime = (): void => {
      setPendingSession({
        checkoutSessionId: payload.checkoutSessionId,
        buyerStatusToken: payload.buyerStatusToken,
      });
      setRealtimePending(true);
    };
    (async (): Promise<void> => {
      // ONE owner decides what each confirm answer means and how long to keep
      // asking (60 s, with backoff) — see the event-side screen.
      const verdict = await awaitTicketConfirmation({
        checkoutSessionId: payload.checkoutSessionId,
        buyerStatusToken: payload.buyerStatusToken,
        confirm: confirmTicketCheckout,
        isCancelled: () => cancelled,
        onWaiting: armRealtime,
      });
      if (cancelled || verdict.kind === "cancelled") return;
      if (verdict.kind === "paid") {
        const confirmResult = verdict.result;
        const order = verdict.order;
        const taxCents = Number(order.taxAmountCents ?? 0);
        // issue #3281 — after a successful return the resume payload is cleared;
        // confirm/status carry orders.booked_start_at so a reload still labels.
        const orderBooked =
          typeof order.bookedStartAt === "string" &&
          order.bookedStartAt.length > 0
            ? order.bookedStartAt
            : null;
        if (orderBooked !== null) {
          setBookedStartAt(orderBooked);
        }
        recordResult({
          orderId: order.orderId,
          ticketIds: order.tickets.map((t) => t.ticketId),
          checkoutSessionId: confirmResult.checkoutSessionId,
          // issue #2323 — carry the possession proof onto the order so
          // `useAttendanceClaimArm` can mint from the RESULT. Reading it back
          // out of sessionStorage here is not an option: the resume payload
          // is cleared a few lines below, before this render commits.
          buyerStatusToken: payload.buyerStatusToken,
          paidAt: new Date().toISOString(),
          paymentMethod: "card",
          total: order.totalCents / 100,
          totalCents: order.totalCents,
          currency: order.currency,
          tax: taxCents > 0 ? taxCents / 100 : 0,
          taxAmountCents: taxCents,
          paymentStatus: order.paymentStatus,
          notificationStatus: order.notificationStatus,
          buyerContact: order.buyerContact,
          receipt: order.receipt,
          claim: order.claim,
          // issue #3281 3d/3e — the booked view of the stops.
          experienceStops: order.experienceStops,
          experienceStopsUnavailable: order.experienceStopsUnavailable,
          attachedToAccount: order.attachedToAccount,
          boughtForSomeoneElse: order.boughtForSomeoneElse,
          tickets: order.tickets,
        });
        // META-ORCH-1187 — purchase conversion (SC-6). value in major units.
        postHogService.capture("purchase_completed", {
          event_id: experienceEventId,
          order_id: order.orderId,
          value: order.totalCents / 100,
          currency: order.currency,
          offering_type: "experience",
          surface: "business_app",
        });
        clearCheckoutResumePayload(win.sessionStorage, experienceEventId);
        return;
      }
      if (verdict.kind === "payment_failed") {
        setRealtimePending(false);
        setTerminalFailure(verdict.message);
        return;
      }
      // No order is coming, so the Realtime wait is released too. The two
      // refusals stay APART all the way to the screen: `expired` proves nothing
      // was charged, `not_issued` proves nothing about the money either way.
      if (verdict.kind === "expired" || verdict.kind === "not_issued") {
        setRealtimePending(false);
        setConfirmEnding(verdict.kind);
        return;
      }
      armRealtime();
      setConfirmEnding("still_confirming");
    })();
    return (): void => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [experienceEventId, result, isClient]);

  // ----- Realtime safety net -----
  useOrderRealtimeSubscription({
    checkoutSessionId: realtimePending
      ? (pendingSession?.checkoutSessionId ?? null)
      : null,
    buyerStatusToken: realtimePending
      ? (pendingSession?.buyerStatusToken ?? null)
      : null,
    onOrderReady: (order) => {
      const taxCents = Number(order.taxAmountCents ?? 0);
      const orderBooked =
        typeof order.bookedStartAt === "string" &&
        order.bookedStartAt.length > 0
          ? order.bookedStartAt
          : null;
      if (orderBooked !== null) {
        setBookedStartAt(orderBooked);
      }
      recordResult({
        orderId: order.orderId,
        ticketIds: order.tickets.map((t) => t.ticketId),
        checkoutSessionId: order.checkoutSessionId,
        // issue #2323 — the realtime webhook-backup leg carries the same
        // possession proof onto the order for `useAttendanceClaimArm`.
        ...(pendingSession !== null
          ? { buyerStatusToken: pendingSession.buyerStatusToken }
          : {}),
        paidAt: new Date().toISOString(),
        paymentMethod: "card",
        total: order.totalCents / 100,
        totalCents: order.totalCents,
        currency: order.currency,
        tax: taxCents > 0 ? taxCents / 100 : 0,
        taxAmountCents: taxCents,
        paymentStatus: order.paymentStatus,
        notificationStatus: order.notificationStatus,
        buyerContact: order.buyerContact,
        receipt: order.receipt,
        claim: order.claim,
        // issue #3281 3d/3e — the booked view of the stops.
        experienceStops: order.experienceStops,
        experienceStopsUnavailable: order.experienceStopsUnavailable,
        attachedToAccount: order.attachedToAccount,
        boughtForSomeoneElse: order.boughtForSomeoneElse,
        tickets: order.tickets,
      });
      if (Platform.OS === "web" && experienceEventId !== null) {
        const win = globalThis as unknown as { sessionStorage?: Storage };
        clearCheckoutResumePayload(win.sessionStorage, experienceEventId);
      }
      if (pendingSession !== null) {
      }
      setRealtimePending(false);
      setPendingSession(null);
      // A late order outranks "still confirming".
      setConfirmEnding(null);
    },
  });

  // ----- META-ORCH-1187 LEG 2 — web purchase conversion (experience) -----
  const purchaseFiredFor = useRef<string | null>(null);
  useEffect(() => {
    if (
      result === null ||
      experienceEventId === null ||
      purchaseBrandId === null
    )
      return;
    if (purchaseFiredFor.current === result.orderId) return;
    purchaseFiredFor.current = result.orderId;
    captureWeb("web_purchase_completed", {
      order_id: result.orderId,
      total: result.total,
      currency: result.currency,
      ticket_count: result.tickets.length,
      offering_type: "experience",
    });
    gaEvent("purchase", {
      transaction_id: result.orderId,
      value: result.total,
      currency: result.currency,
      items: result.tickets.length,
    });
    // ISSUE-865 WP-C — DEDUP fire (browser Purchase pixel + early conversion
    // record), keyed on the SHARED event_id (= result.orderId) so the server
    // CAPI (WP-B) dedups. No-op until consent; no PII egress; never blocks render.
    fireAdPurchase(result.orderId, {
      value: result.total,
      currency: result.currency,
      contentId: experienceEventId,
      brandId: purchaseBrandId,
    });
    postAttributionConversion({
      eventId: result.orderId,
      valueCents: Math.round(result.total * 100),
      currency: result.currency,
    });
  }, [experienceEventId, purchaseBrandId, result]);

  // ----- Defensive bounce -----
  useEffect(() => {
    if (experienceEventId === null) return;
    if (result !== null) return;
    if (Platform.OS === "web") {
      if (!isClient) return;
      const win = globalThis as unknown as {
        location?: { search?: string };
        sessionStorage?: Storage;
      };
      const search = win.location?.search ?? "";
      const hasQueryRecovery =
        /[?&]csi=[^&]+/.test(search) && /[?&]bst=[^&]+/.test(search);
      if (
        /[?&]cs=/.test(search) &&
        (readCheckoutResumePayload(win.sessionStorage, experienceEventId) !==
          null ||
          hasQueryRecovery)
      ) {
        return;
      }
      if (realtimePending) return;
      // Keep the guest here to read a terminal outcome.
      if (terminalFailure !== null) return;
      if (confirmEnding !== null) return;
    }
    router.replace(`/checkout-experience/${experienceEventId}` as never);
  }, [
    result,
    experienceEventId,
    router,
    realtimePending,
    isClient,
    terminalFailure,
    confirmEnding,
  ]);

  // ----- Handlers -----
  const handleBackToExperience = useCallback((): void => {
    exitingViaCtaRef.current = true;
    if (experience !== null) {
      router.replace(
        `/exp/${experience.brandSlug}/${experience.slug}` as never,
      );
      return;
    }
    router.replace("/(tabs)/home" as never);
  }, [router, experience]);

  const claimCode = result?.claim?.code ?? null;
  const claimHandoff = useMemo(
    () =>
      claimCode !== null && claimCode.trim().length > 0
        ? { mint: () => mintClaimLinkHandoff(claimCode) }
        : null,
    [claimCode],
  );

  // issue #3281 3d/3e — "Try again" on Your stops re-reads this confirmation
  // with the same possession proof; nothing else changes.
  const stopsSessionId = result?.checkoutSessionId ?? null;
  const stopsToken = result?.buyerStatusToken ?? null;
  const reloadExperienceStops = useCallback(async (): Promise<{
    experienceStops: unknown;
    unavailable: boolean;
  }> => {
    if (stopsSessionId === null || stopsToken === null) {
      throw new Error("confirmation_proof_missing");
    }
    const fresh = await confirmTicketCheckout(stopsSessionId, stopsToken);
    return {
      experienceStops: fresh.order?.experienceStops,
      unavailable: fresh.order?.experienceStopsUnavailable === true || fresh.order === null,
    };
  }, [stopsSessionId, stopsToken]);
  const stopsBrand = useMemo(
    () =>
      experienceBrand === null
        ? null
        : {
            id: experienceBrand.id,
            name: experienceBrand.name,
            slug: experienceBrand.slug,
            theme: resolveTheme(experienceBrand.theme, null),
          },
    [experienceBrand],
  );

  if (result === null) {
    // A verified terminal payment outcome outranks the calm spinner.
    if (terminalFailure !== null) {
      return (
        <View style={styles.host}>
          <View style={[styles.hero, { paddingTop: insets.top + space[7] }]}>
            <View style={styles.checkBadge}>
              <Icon name="flag" size={36} color={color.text1} />
            </View>
            <Text style={styles.heroTitle}>Payment not completed</Text>
            <Text style={styles.heroEmail} numberOfLines={6}>
              {terminalFailure}
            </Text>
          </View>
        </View>
      );
    }
    // So does a refused sale or a spent confirmation budget.
    if (confirmEnding !== null) {
      return (
        <TicketConfirmVerdictHero
          ending={confirmEnding}
          topInset={insets.top}
          backLabel="Back to experience"
          onBack={handleBackToExperience}
        />
      );
    }
    if (Platform.OS === "web") {
      const win = globalThis as unknown as { location?: { search?: string } };
      const hasCs = isClient && /[?&]cs=/.test(win.location?.search ?? "");
      if (hasCs) {
        return (
          <View style={styles.host}>
            <View
              style={[styles.hero, { paddingTop: insets.top + space[7] }]}
            >
              <View style={styles.checkBadge}>
                <Icon name="check" size={36} color={color.text1} />
              </View>
              <Text style={styles.heroTitle}>Confirming your reservation…</Text>
              <Text style={styles.heroEmail} numberOfLines={3}>
                Payment received. Your tickets will appear here in a moment.
              </Text>
            </View>
          </View>
        );
      }
    }
    return <View style={styles.host} />;
  }

  if (Platform.OS !== "web" && result.boughtForSomeoneElse === true) {
    return (
      <BusinessCheckoutSent
        buyerName={buyer.name}
        onDone={() => router.back()}
        surface="experience"
      />
    );
  }

  return (
    <View style={styles.host}>
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[
          styles.scrollContent,
          {
            paddingTop: insets.top + space[7],
            paddingBottom: insets.bottom + space[7],
          },
        ]}
        showsVerticalScrollIndicator={false}
      >
        {/* #4420 wave 2 (§4.2) — the shared hero: the host accent disc, the
            title in the host face, and what the guest now holds. */}
        <CheckoutHero
          tone="success"
          icon="check"
          title={BUYER_CLAIM_COPY.youreIn}
          body={youreInLine(result.receipt, experience !== null && experience.title.trim().length > 0 ? experience.title : "your experience", { one: "spot", many: "spots" })}
          testID="checkout-youre-in-hero"
        />
        {result.experienceStops !== undefined ||
        result.experienceStopsUnavailable === true ? (
          <ExperienceBookedStopsCard
            experienceStops={result.experienceStops}
            unavailable={result.experienceStopsUnavailable === true}
            onReload={reloadExperienceStops}
            brand={stopsBrand}
            experienceTitle={
              experience !== null && experience.title.trim().length > 0
                ? experience.title
                : "your experience"
            }
            timezone={experience?.timezone ?? null}
            orderRef={result.receipt?.orderRef ?? null}
          />
        ) : null}
        <React.Suspense fallback={null}>
          <PurchaseFormHandoff
            checkoutSessionId={result.checkoutSessionId ?? null}
            buyerStatusToken={result.buyerStatusToken ?? null}
          />
        </React.Suspense>

        <BuyerClaimCard
          kind="booking"
          email={result.buyerContact?.email ?? null}
          phoneLast4={result.buyerContact?.phoneLast4 ?? null}
          shortUrl={result.claim?.shortUrl ?? null}
          handoff={claimHandoff}
          textSent={
            result.buyerContact?.phoneLast4 !== null &&
            result.buyerContact?.phoneLast4 !== undefined &&
            result.notificationStatus !== "failed"
          }
          analyticsSurface="checkout_confirm_experience"
          fallbackEntity={{
            entityType: "experience",
            brandSlug: experience?.brandSlug ?? "",
            entitySlug: experience?.slug ?? "",
          }}
        />
        {/* #5022 — only when this counts toward the host's loyalty card. */}
        <React.Suspense fallback={null}>
          <BuyerLoyaltyLine
            brandId={purchaseBrandId}
            eventId={experienceEventId}
            colors={{
              card: color.card,
              border: color.lineStrong,
              text: color.textStrong,
              textSoft: color.text2,
            }}
            confirmed={{ receipt: result.receipt }}
          />
        </React.Suspense>
        <YoureInFollowCard
          brandId={experience?.brandId ?? experienceBrand?.id ?? null}
          brandName={experienceBrand?.name ?? "this brand"}
          brandSlug={experience?.brandSlug ?? experienceBrand?.slug ?? null}
        />
        <BuyerCheckoutReceipt
          eventName={
            experience !== null && experience.title.trim().length > 0
              ? experience.title
              : "Your experience"
          }
          brandName={experienceBrand?.name ?? null}
          orderId={result.orderId}
          receipt={result.receipt}
        />
      </ScrollView>
    </View>
  );
}

const styles = checkoutStyles(() => StyleSheet.create({
  host: { flex: 1, backgroundColor: color.canvas },
  scroll: { flex: 1 },
  scrollContent: { paddingHorizontal: space[6] },
  hero: { alignItems: "center", marginBottom: space[7], gap: space[2] },
  checkBadge: {
    width: 72,
    height: 72,
    borderRadius: radiusTokens.full,
    backgroundColor: color.success,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: space[2],
  },
  heroTitle: {
    fontSize: 28,
    fontWeight: "700",
    color: color.text1,
    letterSpacing: -0.6,
  },
  heroEmail: {
    fontSize: 14,
    color: color.text2,
    textAlign: "center",
    lineHeight: 20,
    maxWidth: 360,
  },
  summary: { marginBottom: space[4] },
  summaryHeader: { marginBottom: space[2] },
  summaryEventName: {
    fontSize: 17,
    fontWeight: "700",
    color: color.text1,
    letterSpacing: -0.2,
  },
  summaryEventSubline: {
    fontSize: 13,
    color: color.text3,
    marginTop: 2,
  },
  summaryLine: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 4,
    gap: space[2],
  },
  summaryQty: {
    fontSize: 14,
    color: color.text3,
    fontWeight: "500",
    minWidth: 28,
  },
  summaryName: {
    flex: 1,
    fontSize: 14,
    color: color.text1,
    fontWeight: "500",
  },
  summaryTotal: { fontSize: 14, color: color.text1, fontWeight: "600" },
  summaryDivider: {
    marginVertical: space[2],
    height: StyleSheet.hairlineWidth,
    backgroundColor: color.fill.pressed,
  },
  summaryTotalRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "baseline",
  },
  summaryTotalLabel: {
    fontSize: 13,
    color: color.text3,
    fontWeight: "500",
  },
  summaryTotalValue: {
    fontSize: 18,
    color: color.text1,
    fontWeight: "700",
    letterSpacing: -0.3,
  },
  orderId: {
    marginTop: space[2],
    fontSize: 11,
    color: color.text4,
    fontFamily: Platform.select({
      ios: "Menlo",
      android: "monospace",
      web: "ui-monospace, monospace",
      default: "monospace",
    }),
  },
  qrCard: { marginBottom: space[4] },
  bottomBar: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    paddingTop: space[4],
    paddingHorizontal: space[6],
    backgroundColor: materials.chrome.glassFill,
    borderTopWidth: 1,
    borderTopColor: color.line,
  },
}));
