/**
 * BrandPaymentsPermissionGate — the enforcement chokepoint for the payments
 * routes.
 *
 * #1863 [error-toast-covers-bank-field] §4.3.
 *
 * WHY AT THE ROUTE, NOT INSIDE THE VIEW. `BrandPaymentsView` returns early for
 * a Paystack brand, and `BrandOnboardView` returns early for its Paystack
 * branch, both BEFORE any Stripe state is consulted. A gate placed inside
 * either component after that fork would leave the whole Nigerian bank-connect
 * journey ungated. Wrapping the route puts one decision above everything, so
 * both rails are covered without a second gate — and every entry point in the
 * app (brand home, connect redirect, event/RSVP edit, paid-publish guards, the
 * bank-connect funnel, the search registry, deep links) funnels through one of
 * the three routes this wraps.
 *
 * VISIBLE-WITH-EXPLANATION, not hidden and not read-only:
 *   - hidden (redirect/404) would bounce a user who deliberately tapped
 *     Payments, usually from a to-do card, with no explanation, and would break
 *     `router.canGoBack()` expectations across three entry points;
 *   - read-only would render `—` balance tiles and empty payout lists, because
 *     the server returns NO data to these roles (both edge functions 403; the
 *     payouts/refunds RLS policies filter to zero rows). Fabricated emptiness
 *     on a money surface is Constitution rule 3, not a UX compromise.
 */

import React from "react";
import { StyleSheet, Text, View } from "react-native";


import { useCanManageBrandPayments } from "../../hooks/useCanManageBrandPayments";
import { useCanViewBrandPayments } from "../../hooks/useCanViewBrandPayments";
import { useBrandTeamMemberDirectory } from "../../hooks/useBrandTeamMemberDirectory";
import { brandOwnerDisplayName, ownerOnlyPayoutsLine } from "../../utils/brandOwnerName";
import {
  BRAND_PAYMENTS_DENIED_BODY,
  BRAND_PAYMENTS_DENIED_TITLE,
  BRAND_PAYMENTS_VIEW_DENIED_BODY,
} from "../../utils/brandPaymentsPermission";
import { Button } from "../ui/Button";
import { GlassCard } from "../ui/GlassCard";
import { Spinner } from "../ui/Spinner";
import { TopBar } from "../ui/TopBar";

import { color, space, type } from "../../constants/designSystem";
export interface BrandPaymentsPermissionGateProps {
  brandId: string | null;
  /** TopBar title for the non-allow branches; matches the wrapped surface. */
  title: string;
  onBack: () => void;
  children: React.ReactNode;
  /**
   * #3660 — `view` for index/reports (owner/admin/FM); `mutate` for onboard
   * (brand_owner only). Default mutate so a missing prop stays fail-closed.
   */
  mode?: "view" | "mutate";
}

export const BrandPaymentsPermissionGate: React.FC<
  BrandPaymentsPermissionGateProps
> = ({ brandId, title, onBack, children, mode = "mutate" }) => {
  const manage = useCanManageBrandPayments(brandId);
  const view = useCanViewBrandPayments(brandId);
  const { allowed, isLoading, isError, refetch } =
    mode === "view" ? view : manage;
  // #4736 D3 — a teammate is told WHO can do this (the owner's name), not a
  // dead "no permission". Read only once the answer is "not allowed".
  const deniedMutate = mode === "mutate" && brandId !== null && !allowed && !isLoading && !isError;
  const team = useBrandTeamMemberDirectory(deniedMutate ? brandId : null);
  const ownerName = brandOwnerDisplayName(team.data, "");
  const deniedBody =
    mode === "view"
      ? BRAND_PAYMENTS_VIEW_DENIED_BODY
      : ownerName.length > 0
        ? ownerOnlyPayoutsLine(ownerName)
        : BRAND_PAYMENTS_DENIED_BODY;

  // NOT-FOUND PRECEDENCE. With no brand id there is nothing to evaluate a
  // membership against, and the wrapped view already owns the correct
  // "Brand not found" state. Rendering the denial here would confirm that a
  // brand exists to someone who cannot see it.
  if (brandId === null) return <>{children}</>;

  // ALLOW — verbatim children, no wrapper chrome, so the allowed experience is
  // byte-identical to today (SC-3).
  if (allowed) return <>{children}</>;

  const chrome = (body: React.ReactNode): React.ReactElement => (
    <View style={styles.host}>
      <View style={styles.barWrap}>
        <TopBar
          leftKind="back"
          title={title}
          onBack={onBack}
          rightSlot={<View />}
        />
      </View>
      <View style={styles.body}>{body}</View>
    </View>
  );

  // CHECKING — prevents both flashes: the full payments surface flashing before
  // the role lands, and the denial flashing at a brand owner.
  if (isLoading) {
    return chrome(
      <View style={styles.centred}>
        <Spinner size={36} />
        <Text style={styles.checkingLabel}>Checking your access…</Text>
      </View>,
    );
  }

  // UNKNOWN — default-closed must not become dishonest. A network blip must
  // never tell a brand owner they lack permission, so the controls stay hidden
  // (closed) but the message names the REAL failure and offers a real retry.
  // Telling someone to check their connection when the problem is their role is
  // the exact sin this issue exists to fix; the gate must not repeat it in the
  // other direction.
  if (isError) {
    return chrome(
      <GlassCard variant="elevated" padding={space[6]}>
        <Text style={styles.title} accessibilityRole="header">
          Couldn{"’"}t check your access
        </Text>
        <Text style={styles.body_}>
          We couldn{"’"}t confirm what you can do on this brand. Check your
          connection and try again.
        </Text>
        <View style={styles.btnRow}>
          <Button
            label="Try again"
            onPress={() => {
              void refetch();
            }}
            variant="secondary"
            size="md"
            accessibilityLabel="Try again"
          />
        </View>
      </GlassCard>,
    );
  }

  // DENY — the explanation card and nothing else. No controls, no money data,
  // and (because §4.2 stops both hooks from firing) no requests.
  return chrome(
    <GlassCard variant="elevated" padding={space[6]}>
      <Text style={styles.title} accessibilityRole="header">
        {BRAND_PAYMENTS_DENIED_TITLE}
      </Text>
      <Text style={styles.body_}>{deniedBody}</Text>
      <View style={styles.btnRow}>
        <Button
          label="Back"
          onPress={onBack}
          variant="secondary"
          size="md"
          leadingIcon="arrowL"
          accessibilityLabel="Back"
        />
      </View>
    </GlassCard>,
  );
};

const styles = StyleSheet.create({
  host: {
    flex: 1,
  },
  barWrap: {
    paddingHorizontal: space[4],
    paddingTop: space[2],
    paddingBottom: space[2],
  },
  body: {
    paddingHorizontal: space[4],
    paddingTop: space[2],
  },
  centred: {
    alignItems: "center",
    paddingVertical: space[7],
    gap: space[4],
  },
  checkingLabel: {
    fontSize: type.small.fontSize,
    lineHeight: type.small.lineHeight,
    color: color.text2,
  },
  title: {
    fontSize: type.h1.fontSize,
    lineHeight: type.h1.lineHeight,
    fontWeight: type.h1.fontWeight,
    letterSpacing: type.h1.letterSpacing,
    color: color.text1,
    marginBottom: space[1],
  },
  body_: {
    fontSize: type.small.fontSize,
    lineHeight: type.small.lineHeight,
    color: color.text2,
    marginBottom: space[4],
  },
  btnRow: {
    flexDirection: "row",
    marginTop: space[2],
  },
});

export default BrandPaymentsPermissionGate;
