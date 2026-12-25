/**
 * Issue #1793 (#1767 Phase 4) — the consumer app's ordering surfaces.
 *
 * Four host components, each a thin bridge between
 * `useConsumerVenueOrdering` (state + network + the payment step) and the
 * shared renderers under `@mingla/brand-rendering/venueOrdering` (the pixels).
 * Nothing here draws anything itself; nothing here computes a price.
 *
 * WHY THE REVIEW STEP IS A SHEET ON THIS SURFACE, AND A PANE ON THE WEB.
 * The venue page's body is a plain ScrollView inside a parallax shell with no
 * keyboard-aware host. A name / email / phone form rendered inline in it would
 * sit under the keyboard on a phone the moment the guest tapped it — and
 * "keyboard never blocks input" is not a preference here, it is the difference
 * between an order and an abandoned one. `BaseBottomSheet` is the app's ONE
 * sheet primitive, it owns keyboard behaviour, and it re-exports the
 * keyboard-aware text input the fields need. Buyer web has neither problem and
 * renders the identical pane inline.
 *
 * The sheet is raised from the page frame (`overlays`), NOT from inside another
 * sheet — there is no parent sheet on this page — so the sub-sheet-inside-parent
 * rule is satisfied by there being no nesting at all.
 */

import React from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import {
  fontWeights,
  spacing,
  touchTargets,
  typography,
} from "../../constants/designSystem";
import type {
  offeringSurfaceStyles,
  ResolvedTheme,
  ThemePalette,
} from "@mingla/offering-rendering";

import { PublicMenuSections } from "@mingla/brand-rendering/PublicMenuSections";
import type { PublicMenuGroup } from "@mingla/brand-rendering";
import {
  isoDayFromMondayZero,
  venueOrderingCanOrder,
  venueOrderingIsCounterPickup,
  venueOrderingMenuGroups,
  venueOrderingNotice,
  venueOrderingOwnsBottomEdge,
  venueOrderingSheetView,
} from "@mingla/brand-rendering/venueOrdering";
import { venueLocalClock } from "@mingla/brand-rendering/venueOpenState";
import { VenueOrderingMenuList } from "@mingla/brand-rendering/venueOrdering/VenueOrderingMenuList";
import {
  VenueOrderingNoticeCard,
  VenueOrderingSpotChip,
} from "@mingla/brand-rendering/venueOrdering/VenueOrderingNoticeCard";
import { VenueOrderingStickyBar } from "@mingla/brand-rendering/venueOrdering/VenueOrderingStickyBar";
import { VenueOrderReviewPane } from "@mingla/brand-rendering/venueOrdering/VenueOrderReviewPane";
import { OrderMoneyReceipt } from "@mingla/brand-rendering/OrderMoneyReceipt";
import { VenueOrderStatusPane } from "@mingla/brand-rendering/venueOrdering/VenueOrderStatusPane";

import { BaseBottomSheet, BottomSheetTextInput } from "../ui/BaseBottomSheet";
import { KEYBOARD_SCROLL_BOTTOM_OFFSET } from "../../wrappers/keyboardConstants";
import { consumerVenueOrderDock } from "./consumerVenueOrderDock";
// issue #3380 — pure phone helpers only at module scope; the picker is required
// where the review sheet renders it (see renderPhoneField).
import {
  consumerOrderPhoneFailure,
  consumerOrderPhoneStartCountry,
} from "./consumerOrderPhone";
import { useConsumerVenueOrdering } from "./useConsumerVenueOrdering";
import type { ConsumerVenueOrdering } from "./useConsumerVenueOrdering";

type Surface = ReturnType<typeof offeringSurfaceStyles>;

export interface ConsumerVenueOrderingSlotProps {
  ordering: ConsumerVenueOrdering;
  palette: ThemePalette;
  surface: Surface;
  theme: ResolvedTheme;
  /** issue #3380 — the venue's country; the guest's phone picker starts here. */
  countryCode?: string | null;
}

/** The venue's OWN clock — never the visitor's — resolved for the menu windows. */
function localClock(timezone: string | null): {
  isoDayOfWeek: number;
  minutesSinceMidnight: number;
} | null {
  const clock = venueLocalClock(new Date(), timezone);
  if (clock === null) return null;
  return {
    isoDayOfWeek: isoDayFromMondayZero(clock.weekday),
    minutesSinceMidnight: clock.minutes,
  };
}

/**
 * THE ONE ENTRY POINT this app mounts, and the reason it is one.
 *
 * `useConsumerVenueOrdering` reaches `@mingla/payments-native` →
 * `@stripe/stripe-react-native` — a NATIVE-ONLY module. A hook cannot be lazily
 * imported, so a ROUTE that calls it drags that chain into its own module
 * scope, and the venue route is mounted by web render suites that resolve
 * modules through a web sandbox where the native package does not exist. The
 * whole route then fails to load and every assertion in those suites reports
 * zero calls — which is the exact web-render regression #1789 already paid for
 * once in this programme.
 *
 * So the hook lives HERE, behind the host's lazy boundary, and the route imports
 * nothing of ordering at module scope. Buyer web collapsed to one component for
 * a different reason (its boot payload is measured); the two surfaces ending up
 * the same shape is a good sign rather than a coincidence.
 */
export const ConsumerVenueOrderingSurface: React.FC<{
  palette: ThemePalette;
  surface: Surface;
  theme: ResolvedTheme;
  brandSlug: string;
  venueSlug: string;
  spotCode: string | null;
  entrySource: string | null;
  menu: PublicMenuGroup[];
  menuWindows: Record<
    string,
    { start: string | null; end: string | null; days: number[] | null }
  >;
  timezone: string | null;
  /** issue #3380 — the venue's country, for the guest's phone picker. */
  countryCode?: string | null;
  /**
   * #4490 W3 fix 4 (W3-N36) — the page's bottom-edge handshake: true while
   * ordering owns the Menu tab's edge (the guest can order, or an order sheet
   * is up), so the venue's lead bar ("Buy entry") is not drawn on the menu.
   */
  onBottomBarChange?: (owned: boolean) => void;
  /**
   * #4490 W3 fix 5 (W3-N37) — the page docks the order bar at the Menu tab's
   * bottom edge from this report (null: nothing to dock). When the host passes
   * it, the bar is not drawn inline at the top of the menu: one bar on screen.
   */
  onOrderBarChange?: (
    bar: {
      title: string;
      subtitle: string | null;
      ctaLabel: string;
      enabled: boolean;
      onPress: () => void;
    } | null,
  ) => void;
}> = ({
  palette,
  surface,
  theme,
  brandSlug,
  venueSlug,
  spotCode,
  entrySource,
  menu,
  menuWindows,
  timezone,
  countryCode = null,
  onBottomBarChange,
  onOrderBarChange,
}) => {
  const ordering = useConsumerVenueOrdering({
    brandSlug,
    venueSlug,
    spotCode,
    entrySource,
    menu,
    // Someone who scanned the card on their table is owed an explanation when
    // they cannot order. Someone reading the menu out of curiosity is not.
    scanned: spotCode !== null || entrySource === "qr",
  });
  const notesAllowedByItemId = React.useMemo<
    Record<string, boolean | undefined>
  >(() => {
    const map: Record<string, boolean | undefined> = {};
    for (const group of menu) {
      for (const item of group.items) map[item.id] = item.allowsNotes === true;
    }
    return map;
  }, [menu]);
  const slotProps = { ordering, palette, surface, theme, countryCode };

  const notice = venueOrderingNotice(ordering.config, {
    scanned: ordering.scanned,
  });
  const canOrder = venueOrderingCanOrder(ordering.config);
  const ownsBottomEdge = venueOrderingOwnsBottomEdge({
    canOrder,
    sheetView: venueOrderingSheetView({
      view: ordering.cart.state.view,
      lineCount: ordering.cart.state.lines.length,
    }),
  });
  React.useEffect(() => {
    if (onBottomBarChange === undefined) return undefined;
    onBottomBarChange(ownsBottomEdge);
    return () => onBottomBarChange(false);
  }, [ownsBottomEdge, onBottomBarChange]);
  // #4490 W3 fix 5 (W3-N37): the order bar docks at the Menu tab's bottom
  // edge (the page draws it), so a guest who adds an item far down a long
  // menu still has the way to the basket on screen. Same words as buyer web.
  const dock = consumerVenueOrderDock({
    canOrder,
    view: ordering.cart.state.view,
    count: ordering.cart.count,
    totalCents:
      ordering.previewStatus === "ready" && ordering.preview !== null
        ? ordering.preview.totalCents
        : null,
    currency: ordering.preview?.currency ?? null,
    spotLabel:
      ordering.config.spotState === "ok" &&
      !venueOrderingIsCounterPickup(ordering.config, ordering.pickup)
        ? ordering.config.spot?.label ?? null
        : null,
  });
  const setView = ordering.cart.setView;
  const openReview = React.useCallback(() => setView("review"), [setView]);
  const dockTitle = dock?.title ?? null;
  const dockSubtitle = dock?.subtitle ?? null;
  const dockCta = dock?.ctaLabel ?? null;
  React.useEffect(() => {
    if (onOrderBarChange === undefined) return undefined;
    onOrderBarChange(
      dockTitle === null || dockCta === null
        ? null
        : {
            title: dockTitle,
            subtitle: dockSubtitle,
            ctaLabel: dockCta,
            enabled: true,
            onPress: openReview,
          },
    );
    return undefined;
  }, [dockTitle, dockSubtitle, dockCta, openReview, onOrderBarChange]);
  React.useEffect(() => {
    if (onOrderBarChange === undefined) return undefined;
    return () => onOrderBarChange(null);
  }, [onOrderBarChange]);
  // #2735 — this lazy surface is a TOTAL menu renderer. Returning null here
  // cannot hand control back across the route's Suspense boundary: React would
  // remove the display-menu fallback and commit an empty body. An ordinary
  // ordering-off visit therefore settles to the same real display menu.
  if (notice === null && !canOrder) {
    return (
      <View style={styles.surface}>
        <PublicMenuSections
          groups={menu}
          palette={palette}
          surface={surface}
          theme={theme}
        />
      </View>
    );
  }

  return (
    <View style={styles.surface}>
      <ConsumerVenueOrderingNotice {...slotProps} />
      {onOrderBarChange === undefined ? (
        <ConsumerVenueOrderingBar {...slotProps} />
      ) : null}
      {canOrder ? (
        <ConsumerVenueOrderingMenu
          {...slotProps}
          menu={menu}
          menuWindows={menuWindows}
          timezone={timezone}
        />
      ) : (
        <PublicMenuSections
          groups={menu}
          palette={palette}
          surface={surface}
          theme={theme}
        />
      )}
      <ConsumerVenueOrderingSheet
        {...slotProps}
        notesAllowedByItemId={notesAllowedByItemId}
      />
    </View>
  );
};

/** The honest state, or the spot chip. Null when there is nothing honest to say. */
export const ConsumerVenueOrderingNotice: React.FC<
  ConsumerVenueOrderingSlotProps
> = ({ ordering, palette, surface }) => {
  const notice = venueOrderingNotice(ordering.config, {
    scanned: ordering.scanned,
  });
  if (notice !== null) {
    return (
      <VenueOrderingNoticeCard
        notice={notice}
        palette={palette}
        surface={surface}
      />
    );
  }
  if (!venueOrderingCanOrder(ordering.config)) return null;
  const chip = (
    <VenueOrderingSpotChip
      label={
        ordering.config.spotState === "ok" &&
        // #4490 07-D — a counter order at a scanned spot names the counter.
        !venueOrderingIsCounterPickup(ordering.config, ordering.pickup) &&
        ordering.config.spot?.label !== null &&
        ordering.config.spot?.label !== undefined
          ? `Ordering for ${ordering.config.spot.label}`
          : "Order & collect from the counter"
      }
      palette={palette}
    />
  );
  if (!ordering.hasCounterOrder) return chip;
  // N145 (#4490): a pickup order placed from this table keeps its own status;
  // the table stays orderable and links to it (the same words as buyer web).
  return (
    <View style={counterStyles.row}>
      {chip}
      <Pressable
        accessibilityRole="link"
        accessibilityLabel="See your pickup order"
        onPress={ordering.openCounterOrder}
        style={counterStyles.target}
      >
        <Text style={[counterStyles.link, { color: palette.primaryText }]}>
          Your pickup order · See status
        </Text>
      </Pressable>
    </View>
  );
};

// N149 (#4490): design-system tokens, and a 44 pt tap target (the text line
// alone is 20 pt).
const counterStyles = StyleSheet.create({
  row: { gap: spacing.sm },
  target: {
    minHeight: touchTargets.minimum,
    justifyContent: "center",
    alignSelf: "flex-start",
  },
  link: {
    ...typography.sm,
    fontWeight: fontWeights.bold,
    textDecorationLine: "underline",
  },
});

/**
 * The ORDERABLE menu — or the display-only one, unchanged, when this guest
 * cannot order here. Returning null hands the pane back to the shared screen's
 * own display-only renderer.
 */
export const ConsumerVenueOrderingMenu: React.FC<
  ConsumerVenueOrderingSlotProps & {
    menu: PublicMenuGroup[];
    menuWindows: Record<
      string,
      { start: string | null; end: string | null; days: number[] | null }
    >;
    timezone: string | null;
  }
> = ({ ordering, palette, surface, theme, menu, menuWindows, timezone }) => {
  if (!venueOrderingCanOrder(ordering.config)) return null;
  const groups = venueOrderingMenuGroups({
    groups: menu,
    windowsByMenuId: menuWindows,
    servingMenuId: ordering.config.spot?.servingMenuId ?? null,
    local: localClock(timezone),
    orderingOn: true,
  });
  if (groups.length === 0) {
    // A spot pinned to a menu that has no public items: render the venue's menu
    // read-only rather than an empty pane, and say nothing that is not true.
    return (
      <PublicMenuSections
        groups={menu}
        palette={palette}
        surface={surface}
        theme={theme}
      />
    );
  }
  return (
    <VenueOrderingMenuList
      groups={groups}
      modifiersByItemId={ordering.modifiersByItemId}
      cart={ordering.cart.state.lines}
      palette={palette}
      surface={surface}
      theme={theme}
      openItemId={ordering.cart.state.openItemId}
      onToggleItem={ordering.cart.openItem}
      onAdd={ordering.cart.add}
      onSetQuantity={ordering.cart.setQuantity}
    />
  );
};

/** The bottom bar. Null unless there is something in the basket to look at. */
export const ConsumerVenueOrderingBar: React.FC<
  ConsumerVenueOrderingSlotProps
> = ({ ordering, palette }) => {
  if (ordering.cart.count === 0) return null;
  if (ordering.cart.state.view !== "browse") return null;
  return (
    <VenueOrderingStickyBar
      count={ordering.cart.count}
      totalCents={
        ordering.previewStatus === "ready" && ordering.preview !== null
          ? ordering.preview.totalCents
          : null
      }
      currency={ordering.preview?.currency ?? null}
      palette={palette}
      onPress={() => ordering.cart.setView("review")}
    />
  );
};

/**
 * The review step and the live order card, in the app's one sheet primitive.
 *
 * `keyboardBehavior="interactive"` plus the sheet's own `BottomSheetTextInput`
 * are what keep the three contact fields above the keyboard. The sheet's
 * `onClose` is the SINGLE dismissal owner (pan-down, backdrop and the code path
 * all arrive there), so a guest can never end up with an invisible sheet still
 * believing itself open.
 */
export const ConsumerVenueOrderingSheet: React.FC<
  ConsumerVenueOrderingSlotProps & {
    notesAllowedByItemId: Record<string, boolean | undefined>;
  }
> = ({ ordering, palette, surface, notesAllowedByItemId, countryCode = null }) => {
  // #4490 W3 fix 4 (W3-N36): the sheet is up ONLY when the state says so: an
  // empty basket never shows the review. It lives in its own native window
  // (`wrapInRNModal`): mounted inline in the menu's scroll content, the shut
  // sheet sat just under the menu, a swipe dragged it up while the state still
  // said "browse" (so Close and ‹ Menu, which set "browse", did nothing), and
  // the venue's docked bar was drawn over it.
  const view = venueOrderingSheetView({
    view: ordering.cart.state.view,
    lineCount: ordering.cart.state.lines.length,
  });
  const visible = view !== null;
  return (
    <BaseBottomSheet
      visible={visible}
      onClose={() => ordering.cart.setView("browse")}
      snapPoints={["88%"]}
      theme="dark"
      scrollMode="scroll"
      wrapInRNModal
      hidesBottomNav
      keyboardBehavior="interactive"
      backgroundStyle={{ backgroundColor: palette.page }}
      accessibilityLabel={
        view === "status" ? "Your order" : "Review your order"
      }
      scrollProps={{ contentContainerStyle: styles.sheetBody }}
    >
      {view === "status" && ordering.live !== null ? (
        <VenueOrderStatusPane
          palette={palette}
          surface={surface}
          live={ordering.live}
          MoneyReceipt={OrderMoneyReceipt}
          buyerName={ordering.cart.state.buyer.name}
          actionPending={ordering.actionPending}
          actionError={ordering.actionError}
          onCancel={ordering.cancelOrder}
          onRequestRefund={ordering.requestRefund}
          onOrderMore={ordering.orderMore}
          onRetryPayment={ordering.retryPayment}
          retryPaymentPending={ordering.actionPending}
        />
      ) : view === "status" ? (
        <View style={styles.pending}>
          <ActivityIndicator />
          <Text style={[styles.pendingText, { color: palette.secondaryText }]}>
            Confirming your order…
          </Text>
        </View>
      ) : (
        <VenueOrderReviewPane
          palette={palette}
          surface={surface}
          config={ordering.config}
          cart={ordering.cart.state.lines}
          notesAllowedByItemId={notesAllowedByItemId}
          preview={ordering.preview}
          previewStatus={ordering.previewStatus}
          previewError={ordering.previewError}
          discountCode={ordering.discountCode ?? ""}
          onDiscountCodeChange={ordering.setDiscountCode ?? (() => undefined)}
          tip={ordering.cart.state.tip}
          tipRemembered={ordering.tipRemembered}
          onTipChange={ordering.cart.setTip}
          partySize={ordering.cart.state.partySize}
          askPartySize={ordering.askPartySize}
          onPartySizeChange={ordering.cart.setPartySize}
          buyer={ordering.cart.state.buyer}
          onBuyerChange={ordering.cart.patchBuyer}
          pickup={ordering.pickup}
          onPickupChange={ordering.setPickup}
          onSetQuantity={ordering.cart.setQuantity}
          onSetNotes={ordering.cart.setNotes}
          // issue #3380 — the country picker instead of a free-text box.
          renderPhoneField={(args) => {
            // Required here, not at module scope: only the review step needs
            // the picker, and the menu (and the suites that mount it) must not
            // load its keyboard stack.
            // eslint-disable-next-line @typescript-eslint/no-require-imports
            const { ConsumerVenueOrderPhoneField } = require("./ConsumerVenueOrderPhoneField") as typeof import("./ConsumerVenueOrderPhoneField");
            return (
              <ConsumerVenueOrderPhoneField
                args={args}
                palette={palette}
                countryCode={countryCode}
              />
            );
          }}
          phoneFailure={
            consumerOrderPhoneFailure(
              ordering.cart.state.buyer.phone,
              ordering.cart.state.buyer.phoneCountryIso ??
                consumerOrderPhoneStartCountry(countryCode),
            )?.message ?? null
          }
          submitting={ordering.submitting}
          submitError={ordering.submitError}
          onSubmit={ordering.submit}
          onBack={() => ordering.cart.setView("browse")}
          TextInputComponent={BottomSheetTextInput}
        />
      )}
      {view === "review" ? <OrderSheetKeyboardSpacer /> : null}
    </BaseBottomSheet>
  );
};

/**
 * #4490 W3 fix 5 (W3-N38): while the keyboard is up, its Done bar sits on top
 * of it, over the sheet's bottom edge, and hid the lower third of "Pay ₦…".
 * This spacer (the PlanFormSheet pattern, #4435) lets the review scroll the
 * Pay button clear of the Done bar. It renders inside the sheet's own window,
 * so it reads that window's keyboard state.
 */
export function OrderSheetKeyboardSpacer(): React.ReactElement | null {
  // Required here, not at module scope (like the phone field): the menu, and
  // the suites that mount it, must not load the keyboard library.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { useKeyboardIsVisible } = require("../../wrappers/useKeyboardIsVisible") as typeof import("../../wrappers/useKeyboardIsVisible");
  const keyboardUp = useKeyboardIsVisible();
  return keyboardUp ? (
    <View style={styles.keyboardSpacer} testID="venue-order-keyboard-spacer" />
  ) : null;
}

const styles = StyleSheet.create({
  surface: { gap: 16 },
  keyboardSpacer: { height: KEYBOARD_SCROLL_BOTTOM_OFFSET },
  sheetBody: { paddingHorizontal: 16, paddingBottom: 40, paddingTop: 8 },
  pending: { alignItems: "center", gap: 12, paddingVertical: 48 },
  pendingText: { fontSize: 15 },
});
