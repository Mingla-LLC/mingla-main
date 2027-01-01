/**
 * Notification settings route — Cycle 14 J-A2 + META-ORCH-1074 Sub-C/Sub-D.
 *
 * Cycle 14 shipped 4 coarse master toggles (Zustand-backed). META-ORCH-1074
 * extends this to the 6-master layout (SUB-C_DESIGN §8 / SUB-D §5):
 *   - Order activity (existing master) → order_paid, event_sold_out,
 *     low_inventory, refund_processed
 *   - Payments & trust (NEW master) → dispute_opened, dispute_action_needed,
 *     payout_paid, account_status_changed
 *   - Audience & content (NEW master) → new_review
 *   - Brand team (existing master) → team_member_joined, claim_decision
 *   - Scanner activity (existing, no v1 child types) — unchanged
 *   - Marketing (existing, creator_accounts-backed) — unchanged
 *
 * Master-with-children rows expand to reveal per-type child rows, each with a
 * push toggle (#4931: the list itself has no switch) persisting to `business_notification_type_preferences` (so
 * notify-dispatch honors them — NOT only Zustand). Master OFF disables +
 * writes opt_in=false for every child (SUB-C_DESIGN §8.1). The two NEW masters
 * (Payments & trust, Audience & content) are derived ON when any child is on.
 *
 * #4255 W5: active Admin staff also get a "Mingla team" group first (team
 * mentions, decisions and messages; In app and Push), stored in
 * notification_channel_prefs, the same settings Admin shows. Hosts who are
 * not staff never see it (team_badge says staff:false).
 *
 * I-21: operator-side route. NEVER imported by anon-tolerant buyer routes.
 *
 * Per Cycle 14 SPEC §4.7.3 + SPEC_META-ORCH-1074_SUB-C_DESIGN.md §8.
 */

import React, { useCallback, useEffect, useState } from "react";
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useQuery } from "@tanstack/react-query";

import {
  color,
  space,
} from "../../src/constants/designSystem";
import {
  useCreatorAccount,
  useUpdateCreatorAccount,
} from "../../src/hooks/useCreatorAccount";
import {
  useNotificationPrefsStore,
  type NotificationPrefs,
} from "../../src/store/notificationPrefsStore";
import {
  useNotificationChannelPrefs,
  useNotificationTypePrefs,
} from "../../src/hooks/useNotificationTypePrefs";
import { HOST_CHANNEL_GROUPS, LOYALTY_ROW, NEWS_KINDS, STAFF_CHANNEL_GROUP } from "../../src/constants/hostChannelPrefKinds";
import { useAuth } from "../../src/context/AuthContext";
import { loyaltyHostKeys } from "../../src/hooks/loyaltyHostKeys";
import { useBrandList } from "../../src/hooks/useBrandListShim";
import { useCommunityEmailPref } from "../../src/hooks/useCommunityEmailPref";
import type { BusinessNotificationType } from "../../src/constants/businessNotificationTemplates";
// META-ORCH-1187 [Growth Analytics Hub] §4.F(b) — in-app analytics opt-out.
// This account/settings screen (reachable from the Settings hub) is the
// user-facing host for the Analytics toggle. (Resolves the spec's STOP-AND-AMEND
// premise: a real account-settings screen DOES exist beyond AriSettingsScreen.)
import { useAnalyticsPrefsStore } from "../../src/store/analyticsPrefsStore";
import { postHogService } from "../../src/services/postHogService";
import {
  getBrandGroupPushPrefEnabled,
  setBrandGroupPushPrefEnabled,
} from "../../src/services/brandGroupsService";

import { teamChatKey } from "../../src/hooks/useBusinessNotifications";
import { GlassCard } from "../../src/components/ui/GlassCard";
import { Switch } from "../../src/components/ui/Switch";
import { Icon } from "../../src/components/ui/Icon";
import { FitHeader } from "../../src/components/ui/FitHeader";
import { IconChrome } from "../../src/components/ui/IconChrome";
import { Toast } from "../../src/components/ui/Toast";

// #4255 W5 — the staff-only group loads with the Mingla team screens (the
// Brand group route's lazy chunk), and only once team_badge says staff.
const LazyTeamNotificationPrefs = React.lazy(async () => ({
  default: (await import("../messages/[conversationId]")).TeamNotificationPrefs,
}));

/** Whether this person is Mingla staff; false until the server says so. */
function useMinglaStaff(userId: string | null): boolean {
  const badge = useQuery({
    queryKey: teamChatKey(userId ?? "signed-out", "badge"),
    // The staff check is the top bar's small lazy chunk (teamBadge.tsx).
    queryFn: async () => (await import("../../src/components/minglaTeam/teamBadge")).fetchTeamBadge(),
    enabled: userId !== null,
    staleTime: 30 * 1000,
  });
  return userId !== null && badge.data?.staff === true;
}

/** #5022: whether any brand of theirs, not only the one they are in, has a loyalty card; false until the server says so. */
function useHasLoyalty(): boolean {
  const { isAuthReady } = useAuth();
  const brandIds = useBrandList().map((brand) => brand.id).sort();
  const any = useQuery({
    queryKey: loyaltyHostKeys.any(brandIds),
    queryFn: async () => {
      // The loyalty screens' own service, loaded only here.
      const { fetchLoyaltyHostCard, LoyaltyRefusedError } = await import("../../src/services/loyaltyHostService");
      const answers = await Promise.all(brandIds.map((id) => fetchLoyaltyHostCard(id).then(() => true, (error: unknown) => (error instanceof LoyaltyRefusedError ? false : error))));
      if (answers.includes(true)) return true;
      // A brand nobody could answer for is not a no.
      const failed = answers.find((answer) => answer !== false);
      if (failed !== undefined) throw failed;
      return false;
    },
    enabled: isAuthReady && brandIds.length > 0,
    retry: false,
  });
  return any.data === true;
}

export function MinglaTeamPrefsGroup({ userId }: { userId: string | null }): React.ReactElement | null {
  const staff = useMinglaStaff(userId);
  if (userId === null || !staff) return null;
  return (
    <React.Suspense fallback={null}>
      <LazyTeamNotificationPrefs userId={userId} />
    </React.Suspense>
  );
}

// ── Master + child config (SUB-C_DESIGN §8.2) ────────────────────────────────

interface CardRow<T extends string> {
  readonly type: T;
  readonly label: string;
  readonly description?: string;
}
type ChildType = CardRow<BusinessNotificationType>;

const ORDER_CHILDREN: readonly ChildType[] = [
  { type: "business.order_paid", label: "New sale" },
  { type: "business.event_sold_out", label: "Sold out" },
  { type: "business.low_inventory", label: "Almost gone" },
  { type: "business.refund_processed", label: "Refunds" },
  { type: "business.discount_limit_80", label: "Discount nearly used up" },
  { type: "business.discount_ended", label: "Discount ended" },
  { type: "business.discount_needs_attention", label: "Discount needs attention" },
];

const PAYMENTS_CHILDREN: readonly ChildType[] = [
  // #4238 W6b — the stop date and the top-up that reaches the end date.
  { type: "business.ad_credit_low", label: "Ad credit low", description: "When an ad will stop before its end date" },
  { type: "business.dispute_opened", label: "Disputes opened" },
  { type: "business.dispute_action_needed", label: "Evidence due" },
  { type: "business.payout_paid", label: "Payouts" },
  { type: "business.payout_failed", label: "Payout failed" },
  { type: "business.payout_waiting_for_bank", label: "Payout waiting for your bank" },
  { type: "business.payouts_paused", label: "Payouts paused" },
  { type: "business.payouts_resumed", label: "Payouts resumed" },
  { type: "business.account_status_changed", label: "Account status", description: "When payments are paused or restored" },
];

const AUDIENCE_CHILDREN: readonly ChildType[] = [
  { type: "business.new_review", label: "New reviews" },
  // #4238 W6b — Host ad notices (push; the server sends them in each person's language).
  { type: "business.ad_live", label: "Ad is live", description: "When an app approves your ad" },
  { type: "business.ad_rejected", label: "Ad not approved", description: "When an app turns down your ad" },
  { type: "business.ad_part_rejected", label: "Some videos not approved", description: "When an app turns down part of your ad" },
  { type: "business.ad_paused", label: "Ad paused", description: "When your ad stops, and why" },
  { type: "business.ad_ended", label: "Ad ended", description: "How your ad did, and credit that came back" },
  { type: "business.ad_slow_sales", label: "Slow sales", description: "When an ad sells fewer tickets than expected" },
  { type: "business.ad_creative_tired", label: "Tired video", description: "When people have seen your video a lot" },
  { type: "business.ad_last_tickets", label: "Last tickets", description: "When few tickets are left" },
];

const TEAM_CHILDREN: readonly ChildType[] = [
  { type: "business.team_member_joined", label: "Teammate joined" },
  { type: "business.claim_decision", label: "Claim decisions", description: "When a venue claim is approved or declined" },
];

export default function NotificationsRoute(): React.ReactElement {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const { data: account } = useCreatorAccount();
  const { mutateAsync: updateAccount } = useUpdateCreatorAccount();
  const prefs = useNotificationPrefsStore((s) => s.prefs);
  const setPref = useNotificationPrefsStore((s) => s.setPref);
  const hydrateMarketing = useNotificationPrefsStore(
    (s) => s.hydrateMarketingFromBackend,
  );
  const typePrefs = useNotificationTypePrefs(userId);
  const channelPrefs = useNotificationChannelPrefs(userId);
  const staff = useMinglaStaff(userId);
  const hasLoyalty = useHasLoyalty();

  // META-ORCH-1187 — analytics opt-out. Toggle ON = sharing usage data
  // (analyticsOptOut=false). Flipping OFF calls postHogService.optOut() so
  // subsequent events do NOT reach PostHog (T-19); ON resumes capture.
  const analyticsOptOut = useAnalyticsPrefsStore((s) => s.analyticsOptOut);
  const setAnalyticsOptOut = useAnalyticsPrefsStore((s) => s.setAnalyticsOptOut);
  const handleAnalyticsToggle = useCallback((shareEnabled: boolean): void => {
    const optOut = !shareEnabled;
    setAnalyticsOptOut(optOut);
    if (optOut) {
      postHogService.optOut();
    } else {
      postHogService.optIn();
    }
  }, [setAnalyticsOptOut]);

  const [toast, setToast] = useState<{ visible: boolean; message: string }>({
    visible: false,
    message: "",
  });
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [brandGroupPushEnabled, setBrandGroupPushEnabled] = useState(true);
  const [brandGroupPushLoading, setBrandGroupPushLoading] = useState(true);

  useEffect(() => {
    if (account !== null) {
      hydrateMarketing(account.marketing_opt_in);
    }
  }, [account, hydrateMarketing]);

  const showToast = useCallback((message: string): void => {
    setToast({ visible: true, message });
  }, []);

  useEffect(() => {
    let cancelled = false;
    if (userId === null) {
      setBrandGroupPushLoading(false);
      return () => { cancelled = true; };
    }
    setBrandGroupPushLoading(true);
    void getBrandGroupPushPrefEnabled(userId)
      .then((enabled) => {
        if (!cancelled) setBrandGroupPushEnabled(enabled);
      })
      .catch(() => {
        if (!cancelled) showToast("Couldn't load Brand group notifications. Reopen this screen to try again.");
      })
      .finally(() => {
        if (!cancelled) setBrandGroupPushLoading(false);
      });
    return () => { cancelled = true; };
  }, [showToast, userId]);

  const handleBrandGroupPushToggle = useCallback(async (
    enabled: boolean,
  ): Promise<void> => {
    if (userId === null) return;
    const previous = brandGroupPushEnabled;
    setBrandGroupPushEnabled(enabled);
    try {
      await setBrandGroupPushPrefEnabled(userId, enabled);
    } catch {
      setBrandGroupPushEnabled(previous);
      showToast("Couldn't save. Tap to try again.");
    }
  }, [brandGroupPushEnabled, showToast, userId]);

  useEffect(() => {
    if (typePrefs.query.isError) {
      showToast("Couldn't load notification settings. Reopen this screen to try again.");
    }
  }, [typePrefs.query.errorUpdatedAt, typePrefs.query.isError, showToast]);

  useEffect(() => {
    if (channelPrefs.isError) {
      showToast("Couldn't load notification settings. Reopen this screen to try again.");
    }
  }, [channelPrefs.isError, showToast]);

  const saveChannel = useCallback(
    async (kinds: readonly string[], value: boolean): Promise<void> => {
      try {
        await channelPrefs.set(kinds, value);
      } catch {
        showToast("Couldn't save. Tap to try again.");
      }
    },
    [channelPrefs, showToast],
  );

  const handleBack = useCallback((): void => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace("/(tabs)/account" as never);
    }
  }, [router]);

  const toggleExpand = useCallback((key: string): void => {
    setExpanded((prev) => ({ ...prev, [key]: !prev[key] }));
  }, []);

  // Zustand master toggle (Order / Brand team / Marketing).
  const handleZustandToggle = useCallback(
    async (key: keyof NotificationPrefs, value: boolean): Promise<void> => {
      setPref(key, value);
      if (key === "marketing") {
        try {
          await updateAccount({ marketing_opt_in: value });
        } catch {
          showToast("Couldn't save. Tap to try again.");
          setPref(key, !value);
        }
      }
    },
    [setPref, updateAccount, showToast],
  );

  // A master with children gates them: master OFF writes opt_in=false for
  // every child's push so the backend honors the master too.
  const handleMasterWithChildren = useCallback(
    async (
      zustandKey: keyof NotificationPrefs | null,
      children: readonly ChildType[],
      value: boolean,
    ): Promise<void> => {
      if (zustandKey !== null) {
        setPref(zustandKey, value);
      }
      try {
        await typePrefs.setMany(
          children.map((c) => c.type),
          value,
        );
      } catch {
        showToast("Couldn't save. Tap to try again.");
        if (zustandKey !== null) setPref(zustandKey, !value);
      }
    },
    [setPref, typePrefs, showToast],
  );

  const handleChildToggle = useCallback(
    async (
      type: BusinessNotificationType,
      value: boolean,
    ): Promise<void> => {
      try {
        await typePrefs.setPref(type, "push", value);
      } catch {
        showToast("Couldn't save. Tap to try again.");
      }
    },
    [typePrefs, showToast],
  );

  // Derived master-ON for the two NEW masters: ON when ANY child push is on.
  const pushOn = (type: BusinessNotificationType): boolean => typePrefs.isOn(type, "push");
  const anyChildOn = (children: readonly ChildType[]): boolean => children.some((c) => pushOn(c.type));

  // #4931 — "News from Mingla": on your phone, and by email.
  const newsEmail = useCommunityEmailPref();
  const handleNewsEmail = async (value: boolean): Promise<void> => {
    try {
      await newsEmail.setEnabled(value);
    } catch {
      showToast("Couldn't save. Tap to try again.");
    }
  };

  const paymentsMasterOn = anyChildOn(PAYMENTS_CHILDREN);
  const audienceMasterOn = anyChildOn(AUDIENCE_CHILDREN);
  const typePrefsUnavailable =
    typePrefs.query.data === undefined &&
    (typePrefs.query.isPending || typePrefs.query.isError);

  return (
    <View
      style={[
        styles.host,
        { paddingTop: insets.top, backgroundColor: color.canvas },
      ]}
    >
      <FitHeader
        title="Notifications"
        titleStyle={styles.chromeTitle}
        align="center"
        left={<IconChrome icon="close" size={36} onPress={handleBack} accessibilityLabel="Back" />}
        right={<View style={styles.chromeRightSlot} />}
      />

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[
          styles.scrollContent,
          { paddingBottom: insets.bottom + space[7] },
        ]}
        showsVerticalScrollIndicator={false}
      >
        {/* #4255 W5 — staff only; renders nothing for everyone else. */}
        <MinglaTeamPrefsGroup userId={userId} />

        {/* Order activity (master ON gates 4 children) */}
        <MasterCard
          label="Order activity"
          description="Sales, sold-out, low inventory, refunds and discounts"
          masterOn={prefs.orderActivity}
          expanded={!!expanded.order}
          onToggleExpand={() => toggleExpand("order")}
          onToggleMaster={(v) =>
            void handleMasterWithChildren("orderActivity", ORDER_CHILDREN, v)
          }
          children_={ORDER_CHILDREN}
          isOn={pushOn}
          onChild={handleChildToggle}
          preferencesDisabled={typePrefsUnavailable}
        />

        {/* Payments & trust (NEW master) */}
        <MasterCard
          label="Payments & trust"
          description="Disputes, payouts, and account status"
          masterOn={paymentsMasterOn}
          expanded={!!expanded.payments}
          onToggleExpand={() => toggleExpand("payments")}
          onToggleMaster={(v) =>
            void handleMasterWithChildren(null, PAYMENTS_CHILDREN, v)
          }
          children_={PAYMENTS_CHILDREN}
          isOn={pushOn}
          onChild={handleChildToggle}
          preferencesDisabled={typePrefsUnavailable}
        />

        {/* Audience & content (NEW master) */}
        <MasterCard
          label="Audience & content"
          description="Reviews and audience activity"
          masterOn={audienceMasterOn}
          expanded={!!expanded.audience}
          onToggleExpand={() => toggleExpand("audience")}
          onToggleMaster={(v) =>
            void handleMasterWithChildren(null, AUDIENCE_CHILDREN, v)
          }
          children_={AUDIENCE_CHILDREN}
          isOn={pushOn}
          onChild={handleChildToggle}
          preferencesDisabled={typePrefsUnavailable}
        />

        <GlassCard variant="elevated" radius="md" padding={space[4]}>
          <SimpleToggleRow
            label="Brand group messages"
            description="When anyone posts in your brand's group"
            value={brandGroupPushEnabled}
            disabled={brandGroupPushLoading || userId === null}
            onToggle={(value) => void handleBrandGroupPushToggle(value)}
          />
        </GlassCard>

        {/* Brand team (master ON gates 2 children) */}
        <MasterCard
          label="Brand team"
          description="Teammates joining and venue-claim decisions"
          masterOn={prefs.brandTeam}
          expanded={!!expanded.team}
          onToggleExpand={() => toggleExpand("team")}
          onToggleMaster={(v) =>
            void handleMasterWithChildren("brandTeam", TEAM_CHILDREN, v)
          }
          children_={TEAM_CHILDREN}
          isOn={pushOn}
          onChild={handleChildToggle}
          preferencesDisabled={typePrefsUnavailable}
        />

        {/* #4931 — a switch for every other kind the sender checks. */}
        {(staff ? [...HOST_CHANNEL_GROUPS, STAFF_CHANNEL_GROUP] : HOST_CHANNEL_GROUPS).map((all) => ({
          ...all,
          rows: all.rows.filter((row) => row !== LOYALTY_ROW || hasLoyalty),
        })).map((group) => (
          <MasterCard
            key={group.id}
            label={group.label}
            description={group.description}
            masterOn={group.rows.some((row) => channelPrefs.isOn(row.kinds))}
            expanded={!!expanded[group.id]}
            onToggleExpand={() => toggleExpand(group.id)}
            onToggleMaster={(value) => void saveChannel(group.rows.flatMap((row) => row.kinds), value)}
            children_={group.rows.map((row) => ({ type: row.id, label: row.label, description: row.description }))}
            isOn={(id) => channelPrefs.isOn(group.rows.find((row) => row.id === id)?.kinds ?? [])}
            onChild={(id, value) => void saveChannel(group.rows.find((row) => row.id === id)?.kinds ?? [], value)}
            preferencesDisabled={channelPrefs.unavailable}
          />
        ))}

        <GlassCard variant="elevated" radius="md" padding={space[4]}>
          <Text style={styles.toggleLabel} accessibilityRole="header">News from Mingla</Text>
          <SimpleToggleRow
            label="On your phone"
            description="A push when there's news"
            accessibilityLabel="News from Mingla on your phone"
            value={channelPrefs.isOn(NEWS_KINDS)}
            disabled={channelPrefs.unavailable}
            onToggle={(value) => void saveChannel(NEWS_KINDS, value)}
          />
          <SimpleToggleRow
            label="By email"
            description="The same news in your inbox"
            accessibilityLabel="News from Mingla by email"
            value={newsEmail.enabled}
            disabled={newsEmail.isLoading || newsEmail.isSaving}
            onToggle={(value) => void handleNewsEmail(value)}
          />
          <Text style={styles.toggleDescription}>
            Updates always stay in your notifications, so you can read them later.
          </Text>
        </GlassCard>

        {/* Marketing (existing, creator_accounts-backed) */}
        <GlassCard variant="elevated" radius="md" padding={space[4]}>
          <SimpleToggleRow
            label="Marketing"
            description="Newsletter and product updates from Mingla"
            value={prefs.marketing}
            onToggle={(v) => void handleZustandToggle("marketing", v)}
          />
        </GlassCard>

        {/* META-ORCH-1187 [Growth Analytics Hub] — Privacy: analytics opt-out.
            Toggle ON = sharing anonymous usage data (analyticsOptOut=false). */}
        <GlassCard variant="elevated" radius="md" padding={space[4]}>
          <SimpleToggleRow
            label="Analytics"
            description="Help improve Mingla by sharing anonymous usage data. You can turn this off any time."
            value={!analyticsOptOut}
            onToggle={handleAnalyticsToggle}
          />
        </GlassCard>
      </ScrollView>

      <View style={styles.toastWrap} pointerEvents="box-none">
        <Toast
          visible={toast.visible}
          kind="info"
          message={toast.message}
          onDismiss={() => setToast({ visible: false, message: "" })}
        />
      </View>
    </View>
  );
}

// ── Master card with expandable children ─────────────────────────────────────

interface MasterCardProps<T extends string> {
  label: string;
  description: string;
  masterOn: boolean;
  expanded: boolean;
  onToggleExpand: () => void;
  onToggleMaster: (value: boolean) => void;
  children_: readonly CardRow<T>[];
  isOn: (type: T) => boolean;
  onChild: (type: T, value: boolean) => void;
  preferencesDisabled: boolean;
}

function MasterCard<T extends string>({
  label,
  description,
  masterOn,
  expanded,
  onToggleExpand,
  onToggleMaster,
  children_,
  isOn,
  onChild,
  preferencesDisabled,
}: MasterCardProps<T>): React.ReactElement {
  return (
  <GlassCard variant="elevated" radius="md" padding={space[4]}>
    <View style={styles.masterRow}>
      <Pressable
        onPress={onToggleExpand}
        accessibilityRole="button"
        accessibilityLabel={`${label}, ${expanded ? "collapse" : "expand"} options`}
        style={styles.masterText}
      >
        <Text style={styles.toggleLabel}>{label}</Text>
        <Text style={styles.toggleDescription}>{description}</Text>
      </Pressable>
      <Pressable
        onPress={onToggleExpand}
        accessibilityRole="button"
        accessibilityLabel={expanded ? "Collapse" : "Expand"}
        hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
      >
        <Icon
          name={expanded ? "chevU" : "chevD"}
          size={16}
          color={color.text3}
        />
      </Pressable>
      <Switch
        value={masterOn}
        onValueChange={onToggleMaster}
        accessibilityLabel={`${label} master toggle`}
        disabled={preferencesDisabled}
      />
    </View>

    {expanded ? (
      <View>
        {!masterOn ? (
          <Text style={styles.masterOffNote}>
            Turn on {label} to choose which alerts you get.
          </Text>
        ) : null}
        {children_.map((child) => (
          <View
            key={child.type}
            style={[
              styles.childRow,
              !masterOn || preferencesDisabled ? styles.childDisabled : null,
            ]}
          >
            <View style={styles.childTextCol}>
              <Text style={styles.childLabel}>{child.label}</Text>
              {child.description !== undefined ? (
                <Text style={styles.childDescription}>{child.description}</Text>
              ) : null}
            </View>
            <View style={styles.childToggles}>
              <ChannelToggle
                label="PUSH"
                value={isOn(child.type)}
                disabled={!masterOn || preferencesDisabled}
                onToggle={(v) => onChild(child.type, v)}
                a11y={`${child.label} push`}
              />
            </View>
          </View>
        ))}
      </View>
    ) : null}
  </GlassCard>
  );
}

interface ChannelToggleProps {
  label: string;
  value: boolean;
  disabled: boolean;
  onToggle: (value: boolean) => void;
  a11y: string;
}

const ChannelToggle: React.FC<ChannelToggleProps> = ({
  label,
  value,
  disabled,
  onToggle,
  a11y,
}) => (
  <View style={styles.channelCol}>
    <Text style={styles.channelLabel}>{label}</Text>
    <Switch
      value={value}
      onValueChange={onToggle}
      disabled={disabled}
      accessibilityLabel={a11y}
    />
  </View>
);

// ── Simple single-toggle row (Brand group / Marketing) ───────────────────────────

interface SimpleToggleRowProps {
  label: string;
  description: string;
  /** Said by a screen reader when the label alone is not enough. */
  accessibilityLabel?: string;
  value: boolean;
  disabled?: boolean;
  onToggle: (value: boolean) => void;
}

const SimpleToggleRow: React.FC<SimpleToggleRowProps> = ({
  label,
  description,
  accessibilityLabel = label,
  value,
  disabled = false,
  onToggle,
}) => (
  <Pressable
    onPress={() => onToggle(!value)}
    // Web: the row is a switch too, so Space flips it as in Switch.tsx.
    // @ts-expect-error -- web only, so react-native's types leave it out.
    onKeyDown={(event: React.KeyboardEvent) => {
      if (event.key !== " ") return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat && !disabled) onToggle(!value);
    }}
    disabled={disabled}
    accessibilityRole="switch"
    accessibilityLabel={accessibilityLabel}
    accessibilityState={{ checked: value, disabled }}
    // react-native-web reads only the aria name of a switch's state.
    aria-checked={value}
    style={styles.toggleRow}
  >
    <View style={styles.toggleCol}>
      <Text style={styles.toggleLabel}>{label}</Text>
      <Text style={styles.toggleDescription}>{description}</Text>
    </View>
    <Switch
      value={value}
      onValueChange={onToggle}
      disabled={disabled}
      accessibilityLabel={accessibilityLabel}
    />
  </Pressable>
);

const styles = StyleSheet.create({
  host: {
    flex: 1,
  },
  chromeTitle: {
    fontSize: 17,
    fontWeight: "600",
    color: color.text1,
    letterSpacing: -0.2,
  },
  chromeRightSlot: {
    width: 36,
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    paddingHorizontal: space[4],
    paddingTop: space[2],
    gap: space[4],
  },

  // Master row
  masterRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[4],
    paddingVertical: space[2],
  },
  masterText: {
    flex: 1,
    minWidth: 0,
  },
  masterOffNote: {
    fontSize: 12,
    lineHeight: 16,
    color: color.text3,
    paddingTop: space[1],
    paddingBottom: space[2],
  },

  // Child rows
  childRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[4],
    paddingVertical: space[2],
    paddingLeft: space[6],
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: color.line,
  },
  childDisabled: {
    opacity: 0.4,
  },
  childTextCol: {
    flex: 1,
    minWidth: 0,
  },
  childLabel: {
    fontSize: 14,
    fontWeight: "600",
    color: color.text1,
    marginBottom: 2,
  },
  childDescription: {
    fontSize: 12,
    lineHeight: 16,
    color: color.text2,
  },
  childToggles: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: space[2],
  },
  channelCol: {
    alignItems: "center",
    gap: 2,
  },
  channelLabel: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: "600",
    letterSpacing: 1.4,
    color: color.text3,
  },

  // Simple toggle rows
  toggleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[4],
    paddingVertical: space[2],
  },
  toggleCol: {
    flex: 1,
    minWidth: 0,
  },
  toggleLabel: {
    fontSize: 15,
    fontWeight: "600",
    color: color.text1,
    marginBottom: 2,
  },
  toggleDescription: {
    fontSize: 12,
    lineHeight: 16,
    color: color.text2,
  },

  toastWrap: {
    position: "absolute",
    top: 80,
    left: 0,
    right: 0,
    zIndex: 100,
    elevation: 12,
  },
});
