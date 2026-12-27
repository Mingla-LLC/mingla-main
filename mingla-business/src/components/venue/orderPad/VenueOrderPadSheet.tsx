/**
 * Issue #1792 (#1767 Phase 3b) — WAITER MODE: the order pad (DESIGN D-11).
 *
 * [TRANSITIONAL] #4490 spec 08 O1: used only where the Till is not running
 * (`venueOrderEntry` = "pad"); exits when every venue runs the Till, and this
 * file is then deleted with the pad and the tabs card.
 *
 * New order -> pick the spot -> build from the same menu with the same modifier
 * groups a guest would see -> send to kitchen. Then settle, or leave it on a tab.
 *
 * ONE SHEET, FOUR STEPS. Every step renders INSIDE this sheet's own body — the
 * modifier picker, the cart, the settlement choice. Nothing here opens a second
 * modal over the first: a sub-sheet that is not a child of its parent is the
 * shipped failure this codebase already paid for, and at a busy pass a stack of
 * overlays is also just slower than a page that changes.
 *
 * WHAT THIS SURFACE DELIBERATELY DOES NOT DO:
 *  1. It does not add anything up. Line prices are menu FACTS read off a column;
 *     the TOTAL is a server round-trip (`mode: "preview"`), and until one lands
 *     the pad shows a dash rather than a number it invented (P-20).
 *  2. It does not keep its own table list. The spots are the `qr_spots` rows the
 *     printed codes come from, so a waiter's "Table 12" and the laminate on
 *     table 12 are the same row and cannot drift.
 *  3. It does not tell the kitchen who took the order. The ticket enters the
 *     same queue, on the same card, in the same view as a scanned one.
 *  4. It does not half-build charge-to-room. It is listed, disabled, and says
 *     why.
 */

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { WordRow } from "@mingla/offering-rendering/WordRow";

// ORCH-0892-B v2 sheet-consumer contract: the Sheet primitive owns NO keyboard
// logic, so a consumer with TextInputs routes its OWN body scroll through this
// wrapper (KeyboardAwareScrollView on native, plain ScrollView on web). The pad
// has five of them — the spot search, the menu search, the kitchen note, and
// the three bill fields — and the control that SENDS the order sits under all
// of them. One outer scroll, never a nested same-axis one.
import { ScrollView } from "../../../wrappers/SmartScrollView";

import {
  radius,
  color,
  space,
  type,
} from "../../../constants/designSystem";
import { currencyCodeOrNull, formatCurrency } from "../../../utils/currency";
import {
  useCreateStaffOrder,
  useOrderPadMenu,
  usePreviewStaffOrder,
  useSettleStaffOrder,
} from "../../../hooks/useVenueOrderPad";
import { useCloseVenueTab, useOpenVenueTab } from "../../../hooks/useVenueOrderTabs";
import { useCurrentBrand } from "../../../hooks/useCurrentBrand";
import { useVenueListing } from "../../../hooks/useVenueListings";
import { Button } from "../../ui/Button";
import { HintInput } from "../../ui/HintInput";
import { PhoneField, usePhoneEntry } from "../../ui/PhoneField";
import { usePhoneHintBox } from "../../ui/usePhoneHintBox";
import { Words } from "../../ui/Words";
import { Sheet } from "../../ui/Sheet";
import { useOneClose } from "./useOneClose";
import { VenueTabPhoneBill } from "./VenueTabPhoneBill";
import {
  ORDER_PAD_MAX_NOTE_CHARS,
  ORDER_PAD_SETTLEMENT_OPTIONS,
  addLineToCart,
  billContactReadiness,
  cartItemCount,
  filterMenuSections,
  filterSpotGroups,
  orderableSpotGroups,
  nextModifierPrompt,
  orderPadReadiness,
  orderPadSubmitLines,
  orderableMenuSections,
  setLineQuantity,
  settlementMethodIsSendable,
  toggleModifier,
  type OrderPadLine,
  type OrderPadMenuItem,
  type OrderPadSettlementMethod,
  type OrderPadSpot,
  type OrderPadTab,
  tabPhoneBillOffReason,
  tabPhoneBillToShow,
  tabRoundsLabel,
  type OrderPadVenueRef,
} from "./venueOrderPad";
import { newUuid } from "../../../lib/secureId";
import { staffMoneyErrorWords } from "../../../utils/venueStaffRefusal";

type PadStep = "where" | "build" | "sent";

export interface VenueOrderPadSheetProps {
  visible: boolean;
  onClose: () => void;
  brandId: string | null;
  /** The venue the pad was opened from — its immutable serving scope. */
  venueId: string | null;
  spots: readonly OrderPadSpot[];
  venues: readonly OrderPadVenueRef[];
  /** Adding a round to an open tab: skips "where" and reuses its sitting. */
  resumeTab?: OrderPadTab | null;
  /**
   * Billing a whole tab to the guest's phone. The tab card sends it HERE rather
   * than collecting the contact triple on the card itself: the card lives in the
   * venue hub's plain ScrollView, which does not lift a focused field above the
   * keyboard, and the field a waiter is typing into must never be the one the
   * keyboard is covering.
   */
  billTab?: OrderPadTab | null;
  /** event_manager+ — a tab is credit, and credit is a manager's call. */
  canOpenTabs: boolean;
  testID?: string;
}

export function VenueOrderPadSheet({
  visible,
  onClose,
  brandId,
  venueId,
  spots,
  venues,
  resumeTab = null,
  billTab = null,
  canOpenTabs,
  testID,
}: VenueOrderPadSheetProps): React.ReactElement {
  const resumingTab = resumeTab !== null;
  const billingTab = billTab !== null;
  // Issue #5022 — a bill that failed is never sent again: no form, no button.
  const billOffReason = billTab === null ? null : tabPhoneBillOffReason(billTab);
  const [step, setStep] = useState<PadStep>(resumingTab ? "build" : "where");
  const [spotId, setSpotId] = useState<string | null>(resumeTab?.qrSpotId ?? null);
  const [counterPickup, setCounterPickup] = useState(false);
  const [buyerName, setBuyerName] = useState("");
  const [spotQuery, setSpotQuery] = useState("");
  const [menuQuery, setMenuQuery] = useState("");
  const [lines, setLines] = useState<OrderPadLine[]>([]);
  const [openItem, setOpenItem] = useState<OrderPadMenuItem | null>(null);
  const [openModifierIds, setOpenModifierIds] = useState<string[]>([]);
  const [openNote, setOpenNote] = useState("");
  const [sentOrderId, setSentOrderId] = useState<string | null>(null);
  const [sentPickupCode, setSentPickupCode] = useState<string | null>(null);
  const [sentSessionId, setSentSessionId] = useState<string | null>(null);
  const [payLink, setPayLink] = useState<string | null>(null);
  // Issue #5022 — no bill went out: every round was cancelled, so the tab closed.
  const [tabClosedUnbilled, setTabClosedUnbilled] = useState<boolean>(false);
  const [billContactOpen, setBillContactOpen] = useState(false);
  const [billName, setBillName] = useState("");
  const [billEmail, setBillEmail] = useState("");
  // issue #3380 — the guest's phone, with a country picker that starts on the
  // venue's country (then the brand's). The pad used to take free text and the
  // server guessed "+1" for ten digits: a Lagos guest's bill went to America.
  const venueForPhone = useVenueListing(venueId).data ?? null;
  const brandForPhone = useCurrentBrand();
  const phoneHintBox = usePhoneHintBox();
  const billPhone = usePhoneEntry({
    startCountries: [venueForPhone?.countryCode, brandForPhone?.countryCode],
  });
  const billPhoneProblem =
    billPhone.isEmpty || billPhone.result.ok ? null : billPhone.result.message;
  const billContactRules = billContactReadiness({
    name: billName,
    email: billEmail,
    phone: billPhone.e164 ?? billPhone.text,
  });
  const billContact =
    billContactRules.ready && billPhoneProblem !== null
      ? { ready: false, blocker: billPhoneProblem }
      : billContactRules;
  const resetBillPhone = billPhone.reset;
  const billBuyerPhone = useMemo(
    () => ({
      phone: billPhone.e164 ?? billPhone.text.trim(),
      phoneCountryIso: billPhone.countryIso,
    }),
    [billPhone.e164, billPhone.text, billPhone.countryIso],
  );
  // ONE key per SEND gesture. Re-minted only when the pad is reset, so a retry
  // after a dropped response resolves to the ticket that already exists.
  const [submitKey, setSubmitKey] = useState<string>(() => newSubmitKey());

  const eligibleSpots = useMemo(
    () =>
      venueId === null
        ? []
        : spots.filter(
          (spot) => spot.isActive && spot.servingVenueId === venueId,
        ),
    [spots, venueId],
  );
  const spotById = useMemo(
    () => new Map(eligibleSpots.map((s) => [s.id, s])),
    [eligibleSpots],
  );
  const selectedSpot = spotId === null ? null : (spotById.get(spotId) ?? null);
  // D-3b — the menu comes from the SERVING venue, which for Room 204 is the
  // Brasserie, not the hotel. With no spot (counter pickup) it is the venue the
  // pad was opened from.
  const servingVenueId = selectedSpot?.servingVenueId ?? venueId;

  const menuQueryResult = useOrderPadMenu(brandId, servingVenueId);
  const preview = usePreviewStaffOrder();
  const createOrder = useCreateStaffOrder(brandId);
  const settle = useSettleStaffOrder(brandId);
  const openTab = useOpenVenueTab(brandId);
  const closeTab = useCloseVenueTab(brandId);
  const closeOnce = useOneClose(closeTab.mutate);

  const spotGroups = useMemo(
    () =>
      filterSpotGroups(
        orderableSpotGroups(eligibleSpots, venues, venueId),
        spotQuery,
      ),
    [eligibleSpots, venues, venueId, spotQuery],
  );
  const venueNameById = useMemo(
    () => new Map(venues.map((venue) => [venue.id, venue.name])),
    [venues],
  );
  const sections = useMemo(
    () =>
      filterMenuSections(
        orderableMenuSections(menuQueryResult.data?.items ?? []),
        menuQuery,
      ),
    [menuQueryResult.data, menuQuery],
  );
  const groupsByItemId = useMemo(
    () => menuQueryResult.data?.groupsByItemId ?? {},
    [menuQueryResult.data],
  );
  const openGroups = useMemo(
    () => (openItem === null ? [] : (groupsByItemId[openItem.id] ?? [])),
    [openItem, groupsByItemId],
  );
  const openPrompt = nextModifierPrompt(openGroups, openModifierIds);

  const readiness = orderPadReadiness({
    spotId,
    counterPickup,
    buyerName,
    lines,
  });

  // THE RUNNING TOTAL. Asked for on every cart change, never computed here. A
  // failed preview leaves the last good number on screen rather than a guess.
  const previewMutate = preview.mutate;
  const submitLines = useMemo(() => orderPadSubmitLines(lines), [lines]);
  const spotCode = selectedSpot?.code ?? null;
  useEffect(() => {
    if (!visible || step !== "build" || submitLines.length === 0) return;
    if (spotCode === null && servingVenueId === null) return;
    previewMutate({
      spotCode,
      venueId: spotCode === null ? servingVenueId : null,
      lines: submitLines,
    });
  }, [visible, step, submitLines, spotCode, servingVenueId, previewMutate]);

  const reset = useCallback((): void => {
    setStep(resumingTab ? "build" : "where");
    setSpotId(resumeTab?.qrSpotId ?? null);
    setCounterPickup(false);
    setBuyerName("");
    setSpotQuery("");
    setMenuQuery("");
    setLines([]);
    setOpenItem(null);
    setOpenModifierIds([]);
    setOpenNote("");
    setSentOrderId(null);
    setSentPickupCode(null);
    setSentSessionId(null);
    setPayLink(null);
    setTabClosedUnbilled(false);
    setBillContactOpen(false);
    setBillName("");
    setBillEmail("");
    resetBillPhone();
    setSubmitKey(newSubmitKey());
  }, [resumeTab, resumingTab, resetBillPhone]);

  const handleClose = useCallback((): void => {
    reset();
    onClose();
  }, [reset, onClose]);

  const handleAddOpenItem = useCallback((): void => {
    if (openItem === null || openItem.priceCents === null) return;
    if (openPrompt !== null) return;
    const chosen = openGroups
      .flatMap((g) => g.modifiers)
      .filter((m) => openModifierIds.includes(m.id));
    setLines((current) =>
      addLineToCart(current, {
        menuItemId: openItem.id,
        name: openItem.name,
        unitPriceCents: openItem.priceCents ?? 0,
        currency: openItem.currency,
        quantity: 1,
        modifierIds: chosen.map((m) => m.id),
        modifierNames: chosen.map((m) => m.name),
        notes: openNote.trim().length > 0 ? openNote : null,
      })
    );
    setOpenItem(null);
    setOpenModifierIds([]);
    setOpenNote("");
  }, [openItem, openGroups, openModifierIds, openNote, openPrompt]);

  const handleTapItem = useCallback(
    (item: OrderPadMenuItem): void => {
      const groups = groupsByItemId[item.id] ?? [];
      const needsChoice = groups.some((g) => g.isActive && g.minSelect > 0) ||
        groups.some((g) => g.isActive && g.modifiers.length > 0) ||
        item.allowsNotes;
      if (!needsChoice) {
        setLines((current) =>
          addLineToCart(current, {
            menuItemId: item.id,
            name: item.name,
            unitPriceCents: item.priceCents ?? 0,
            currency: item.currency,
            quantity: 1,
            modifierIds: [],
            modifierNames: [],
            notes: null,
          })
        );
        return;
      }
      setOpenItem(item);
      setOpenModifierIds([]);
      setOpenNote("");
    },
    [groupsByItemId],
  );

  const handleSend = useCallback((): void => {
    if (!readiness.ready) return;
    createOrder.mutate(
      {
        spotCode,
        venueId: spotCode === null ? servingVenueId : null,
        sessionId: resumeTab?.sessionId ?? null,
        buyerName: counterPickup ? buyerName.trim() : null,
        lines: submitLines,
        idempotencyKey: submitKey,
      },
      {
        onSuccess: (created) => {
          setSentOrderId(created.orderId);
          setSentPickupCode(created.pickupCode);
          setSentSessionId(created.sessionId);
          setStep("sent");
        },
      },
    );
  }, [
    readiness.ready,
    createOrder,
    spotCode,
    servingVenueId,
    resumeTab,
    counterPickup,
    buyerName,
    submitLines,
    submitKey,
  ]);

  const handleSettle = useCallback(
    (method: OrderPadSettlementMethod): void => {
      if (sentOrderId === null) return;
      if (!settlementMethodIsSendable(method)) return;
      if (method === "bill_to_phone") {
        // The rail cannot mark a Mingla order paid without the contact triple
        // (`venue_orders_paid_needs_contact`), and the guest needs a receipt and
        // a status card anyway. So the pad asks, inline, rather than sending a
        // bill that would bounce at the database.
        setBillContactOpen(true);
        return;
      }
      settle.mutate(
        { orderId: sentOrderId, method },
        { onSuccess: () => handleClose() },
      );
    },
    [sentOrderId, settle, handleClose],
  );

  const handleSendBill = useCallback((): void => {
    if (sentOrderId === null || !billContact.ready) return;
    settle.mutate(
      {
        orderId: sentOrderId,
        method: "bill_to_phone",
        buyer: {
          name: billName.trim(),
          email: billEmail.trim(),
          ...billBuyerPhone,
        },
      },
      {
        onSuccess: (result) => {
          if (result.authorizationUrl !== null) {
            setPayLink(result.authorizationUrl);
            return;
          }
          // A Stripe PaymentIntent comes back without a URL: the guest completes
          // it on their own device from the status link, and the pad says the
          // bill has gone rather than pretending there is something to hand over.
          setPayLink("");
        },
      },
    );
  }, [sentOrderId, billContact.ready, billName, billEmail, billBuyerPhone, settle]);

  const handleSendTabBill = useCallback((): void => {
    if (billTab === null || billOffReason !== null || !billContact.ready) return;
    closeOnce(
      {
        sessionId: billTab.sessionId,
        method: "bill_to_phone",
        buyer: {
          name: billName.trim(),
          email: billEmail.trim(),
          ...billBuyerPhone,
        },
      },
      {
        onSuccess: (result) => {
          if (result.kind === "tab_closed") {
            setTabClosedUnbilled(true);
            return;
          }
          setPayLink(result.authorizationUrl ?? "");
        },
      },
    );
  }, [billTab, billOffReason, billContact.ready, billName, billEmail, billBuyerPhone, closeOnce]);

  const handleTabPaidHere = useCallback((): void => {
    if (billTab === null) return;
    closeOnce(
      { sessionId: billTab.sessionId, method: "venue_collected" },
      { onSuccess: handleClose },
    );
  }, [billTab, closeOnce, handleClose]);

  const handleStartTab = useCallback((): void => {
    if (sentSessionId === null) return;
    openTab.mutate({ sessionId: sentSessionId }, { onSuccess: handleClose });
  }, [sentSessionId, openTab, handleClose]);

  const totalCents = preview.data?.totalCents ?? null;
  const nothingToCharge = totalCents === 0;
  // #3645 — never invent £ when the preview and cart lines have no currency
  // (a brand that has not chosen a payout country). formatCurrency falls back
  // to GBP via normalizeCurrency; hide the amount instead.
  const previewCurrency =
    currencyCodeOrNull(preview.data?.currency) ??
    currencyCodeOrNull(lines[0]?.currency);

  return (
    <Sheet
      visible={visible}
      onClose={handleClose}
      snapPoint={0.92}
      testID={testID ?? "venue-order-pad-sheet"}
    >
      <ScrollView
        contentContainerStyle={styles.body}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        testID="venue-order-pad-scroll"
      >
        <Text style={styles.title}>
          {billingTab
            ? `The bill · ${billTab?.spotLabel ?? "this tab"}`
            : step === "sent"
            ? "Sent to the kitchen"
            : resumingTab
            ? `Another round · ${resumeTab?.spotLabel ?? "this tab"}`
            : "New order"}
        </Text>

        {/* ---------------- CLOSE A TAB, BILLED TO THE PHONE ---------------- */}
        {billingTab && billTab !== null ? (
          <View style={styles.stepWrap} testID="venue-order-pad-step-bill-tab">
            {tabClosedUnbilled ? (
              <View style={styles.payBlock} testID="venue-order-pad-tab-closed">
                <Words style={styles.payTitle}>
                  Nothing to pay. The tab is closed.
                </Words>
                <Button
                  wrapLabel
                  label="Done"
                  onPress={handleClose}
                  variant="secondary"
                  size="md"
                  fullWidth
                  testID="venue-order-pad-tab-closed-done"
                />
              </View>
            ) : payLink !== null ? (
              <View style={styles.payBlock} testID="venue-order-pad-tab-pay-link">
                <Words style={styles.payTitle}>The bill has gone</Words>
                <Words style={styles.payBody}>
                  {payLink.length > 0
                    ? "Hand them this link and they pay on their own phone. The tab closes when it lands."
                    : "They pay on their own phone. The tab closes when it lands."}
                </Words>
                {payLink.length > 0 ? (
                  <Text selectable style={styles.payLink}>
                    {payLink}
                  </Text>
                ) : null}
                <Button
                  wrapLabel
                  label="Done"
                  onPress={handleClose}
                  variant="secondary"
                  size="md"
                  fullWidth
                  testID="venue-order-pad-tab-pay-done"
                />
              </View>
            ) : (
              <>
                {tabPhoneBillToShow(billTab) !== null ? (
                  <VenueTabPhoneBill tab={billTab} />
                ) : billOffReason !== null ? null : (
                  <>
                    <WordRow style={styles.moneyRow}>
                      <Text style={styles.moneyLabel}>
                        {tabRoundsLabel(billTab)}
                      </Text>
                      <Text style={styles.moneyValue} testID="venue-order-pad-tab-total">
                        {formatCurrency(
                          billTab.outstandingTotalCents,
                          billTab.currency,
                          true,
                        )}
                      </Text>
                    </WordRow>
                    {billTab.outstandingTipCents > 0 ? (
                      <Words style={styles.helper}>
                        Includes{" "}
                        {formatCurrency(
                          billTab.outstandingTipCents,
                          billTab.currency,
                          true,
                        )}{" "}
                        tip — yours, untouched.
                      </Words>
                    ) : null}
                  </>
                )}
                {billOffReason !== null ? (
                  <>
                    <WordRow style={styles.moneyRow}>
                      <Text style={styles.moneyLabel}>Tab total</Text>
                      <Text style={styles.moneyValue} testID="venue-order-pad-tab-owed">
                        {formatCurrency(billTab.outstandingTotalCents, billTab.currency, true)}
                      </Text>
                    </WordRow>
                    <Words style={styles.helper} testID="venue-order-pad-tab-bill-off">
                      {billOffReason}
                    </Words>
                  </>
                ) : (
                  <>
                    <Words style={styles.helper}>
                      Where should it go? They&apos;ll get a receipt and a live
                      status too.
                    </Words>
                    <HintInput
                      value={billName}
                      onChangeText={setBillName}
                      placeholder="Name"
                      placeholderTextColor={color.text4}
                      style={styles.input}
                      accessibilityLabel="Guest's name"
                      testID="venue-order-pad-tab-bill-name"
                    />
                    <HintInput
                      value={billEmail}
                      onChangeText={setBillEmail}
                      placeholder="Email"
                      placeholderTextColor={color.text4}
                      style={styles.input}
                      autoCapitalize="none"
                      keyboardType="email-address"
                      accessibilityLabel="Guest's email"
                      testID="venue-order-pad-tab-bill-email"
                    />
                    <PhoneField
                      hintBox={phoneHintBox}
                      entry={billPhone}
                      required
                      placeholder="Guest's mobile"
                      accessibilityLabel="Guest's mobile number"
                      testID="venue-order-pad-tab-bill-phone"
                    />
                    {billContact.blocker !== null ? (
                      <Words style={styles.blocker}>{billContact.blocker}</Words>
                    ) : null}
                  </>
                )}
                {closeTab.isError ? (
                  <Words style={styles.blocker} testID="venue-order-pad-tab-bill-error">
                    {staffMoneyErrorWords(closeTab.error)}
                  </Words>
                ) : null}
                {billOffReason !== null ? (
                  <Button
                    wrapLabel
                    label={billTab.outstandingTotalCents > 0 ? "You took the money" : "Close the tab"}
                    onPress={handleTabPaidHere}
                    variant="primary"
                    size="lg"
                    fullWidth
                    loading={closeTab.isPending}
                    testID="venue-order-pad-tab-paid-here"
                  />
                ) : (
                  <Button
                    wrapLabel
                    label="Send the bill"
                    onPress={handleSendTabBill}
                    variant="primary"
                    size="lg"
                    fullWidth
                    leadingIcon="send"
                    disabled={!billContact.ready}
                    loading={closeTab.isPending}
                    testID="venue-order-pad-tab-bill-send"
                  />
                )}
              </>
            )}
          </View>
        ) : null}

        {/* ---------------- STEP 1 — WHERE IS IT GOING? ---------------- */}
        {!billingTab && step === "where" ? (
          <View style={styles.stepWrap} testID="venue-order-pad-step-where">
            <Words style={styles.helper}>
              The same codes you printed. Pick where the food is going.
            </Words>
            <HintInput
              value={spotQuery}
              onChangeText={setSpotQuery}
              placeholder="Find a table or room"
              placeholderTextColor={color.text4}
              style={styles.input}
              accessibilityLabel="Find a table or room"
              testID="venue-order-pad-spot-search"
            />
            <View style={styles.pane}>
              {spotGroups.length === 0 ? (
                <Words style={styles.helper}>
                  No spots yet. Add tables or rooms and we&apos;ll print their
                  codes.
                </Words>
              ) : null}
              {spotGroups.map((group) => (
                <View key={group.venueId} style={styles.group}>
                  <Text style={styles.groupTitle}>{group.venueName}</Text>
                  <View style={styles.chipWrap}>
                    {group.spots.map((spot) => (
                      <Pressable
                        key={spot.id}
                        onPress={() => {
                          setSpotId(spot.id);
                          setCounterPickup(false);
                          setStep("build");
                        }}
                        accessibilityRole="button"
                        accessibilityLabel={`Order for ${spot.label}`}
                        style={[
                          styles.chip,
                          spotId === spot.id ? styles.chipActive : null,
                        ]}
                        testID={`venue-order-pad-spot-${spot.id}`}
                      >
                        <Text style={styles.chipLabel}>{spot.label}</Text>
                        {spot.venueId !== venueId ? (
                          <Text style={styles.chipMeta}>
                            {venueNameById.get(spot.venueId) ?? "Another property"}
                          </Text>
                        ) : null}
                      </Pressable>
                    ))}
                  </View>
                </View>
              ))}
              {/* D-3a — no spot is a first-class honest state, never a guess. */}
              <Pressable
                onPress={() => {
                  setSpotId(null);
                  setCounterPickup(true);
                  setStep("build");
                }}
                accessibilityRole="button"
                accessibilityLabel="No table, collecting at the counter"
                style={[
                  styles.counterRow,
                  counterPickup ? styles.chipActive : null,
                ]}
                testID="venue-order-pad-counter-pickup"
              >
                <Words style={styles.counterTitle}>
                  No table — collecting at the counter
                </Words>
                <Words style={styles.counterBody}>
                  We&apos;ll give it a number and put the guest&apos;s name on the
                  ticket.
                </Words>
              </Pressable>
            </View>
          </View>
        ) : null}

        {/* ---------------- STEP 2 — BUILD IT ---------------- */}
        {!billingTab && step === "build" ? (
          <View style={styles.stepWrap} testID="venue-order-pad-step-build">
            <WordRow style={styles.destinationRow}>
              <Text style={styles.destination}>
                {counterPickup
                  ? "Counter pickup"
                  : (selectedSpot?.label ?? resumeTab?.spotLabel ?? "No table")}
              </Text>
              {!resumingTab ? (
                <Pressable
                  onPress={() => setStep("where")}
                  accessibilityRole="button"
                  accessibilityLabel="Change where this order is going"
                  style={styles.linkBtn}
                  testID="venue-order-pad-change-spot"
                >
                  <Text style={styles.linkLabel}>Change</Text>
                </Pressable>
              ) : null}
            </WordRow>

            {counterPickup ? (
              <HintInput
                value={buyerName}
                onChangeText={setBuyerName}
                placeholder="Guest's name"
                placeholderTextColor={color.text4}
                style={styles.input}
                accessibilityLabel="Guest's name for the collection"
                testID="venue-order-pad-buyer-name"
              />
            ) : null}

            {/* The modifier panel renders INSIDE this sheet, replacing the menu
                list — never as a second overlay. */}
            {openItem !== null ? (
              <View style={styles.optionPane} testID="venue-order-pad-options">
                <Text style={styles.optionTitle}>{openItem.name}</Text>
                <View style={styles.pane}>
                  {openGroups
                    .filter((g) => g.isActive)
                    .map((group) => (
                      <View key={group.id} style={styles.group}>
                        <Text style={styles.groupTitle}>
                          {group.name}
                          {group.minSelect > 0 ? " · required" : ""}
                        </Text>
                        <View style={styles.chipWrap}>
                          {group.modifiers.map((modifier) => {
                            const chosen = openModifierIds.includes(modifier.id);
                            return (
                              <Pressable
                                key={modifier.id}
                                onPress={() =>
                                  setOpenModifierIds((current) =>
                                    toggleModifier(group, current, modifier.id)
                                  )}
                                disabled={!modifier.isAvailable}
                                accessibilityRole="button"
                                accessibilityState={{ selected: chosen }}
                                accessibilityLabel={modifier.name}
                                style={[
                                  styles.chip,
                                  chosen ? styles.chipActive : null,
                                  !modifier.isAvailable ? styles.chipOff : null,
                                ]}
                                testID={`venue-order-pad-modifier-${modifier.id}`}
                              >
                                <Text style={styles.chipLabel}>
                                  {modifier.name}
                                  {modifier.priceDeltaCents !== 0
                                    ? ` · ${
                                      formatCurrency(
                                        modifier.priceDeltaCents,
                                        modifier.currency,
                                        true,
                                      )
                                    }`
                                    : ""}
                                </Text>
                              </Pressable>
                            );
                          })}
                        </View>
                      </View>
                    ))}
                  {openItem.allowsNotes ? (
                    <HintInput
                      value={openNote}
                      onChangeText={setOpenNote}
                      placeholder="Anything for the kitchen?"
                      placeholderTextColor={color.text4}
                      style={styles.input}
                      maxLength={ORDER_PAD_MAX_NOTE_CHARS}
                      accessibilityLabel="Note for the kitchen"
                      testID="venue-order-pad-note"
                    />
                  ) : null}
                </View>
                <View style={styles.optionActions}>
                  <Pressable
                    onPress={() => setOpenItem(null)}
                    accessibilityRole="button"
                    accessibilityLabel="Back to the menu"
                    style={styles.linkBtn}
                    testID="venue-order-pad-options-back"
                  >
                    <Text style={styles.linkLabel}>Back</Text>
                  </Pressable>
                  <Button
                    wrapLabel
                    label={openPrompt ?? "Add to the order"}
                    onPress={handleAddOpenItem}
                    variant="primary"
                    size="md"
                    disabled={openPrompt !== null}
                    testID="venue-order-pad-options-add"
                  />
                </View>
              </View>
            ) : (
              <>
                <HintInput
                  value={menuQuery}
                  onChangeText={setMenuQuery}
                  placeholder="Find something on the menu"
                  placeholderTextColor={color.text4}
                  style={styles.input}
                  accessibilityLabel="Find something on the menu"
                  testID="venue-order-pad-menu-search"
                />
                <View style={styles.pane}>
                  {menuQueryResult.isLoading ? (
                    <ActivityIndicator />
                  ) : sections.length === 0 ? (
                    <Words style={styles.helper}>
                      Nothing orderable on this menu right now.
                    </Words>
                  ) : null}
                  {sections.map((section) => (
                    <View key={section.menuId} style={styles.group}>
                      <Text style={styles.groupTitle}>{section.menuName}</Text>
                      {section.items.map((item) => (
                        <WordRow as={Pressable}
                          key={item.id}
                          onPress={() => handleTapItem(item)}
                          accessibilityRole="button"
                          accessibilityLabel={`Add ${item.name}`}
                          style={styles.itemRow}
                          testID={`venue-order-pad-item-${item.id}`}
                        >
                          <Text style={styles.itemName}>{item.name}</Text>
                          <Text style={styles.itemPrice}>
                            {formatCurrency(
                              item.priceCents ?? 0,
                              item.currency,
                              true,
                            )}
                          </Text>
                        </WordRow>
                      ))}
                    </View>
                  ))}
                </View>
              </>
            )}

            {/* The docket, and the ONE number that came from the server. */}
            <View style={styles.cart} testID="venue-order-pad-cart">
              {lines.map((line) => (
                <WordRow key={line.key} style={styles.cartLine} before={<Text style={styles.cartQty}>{line.quantity}×</Text>}>
                  <View style={styles.cartText}>
                    <Text style={styles.cartName}>{line.name}</Text>
                    {line.modifierNames.length > 0 ? (
                      <Text style={styles.cartMods}>
                        {line.modifierNames.join(" · ")}
                      </Text>
                    ) : null}
                    {line.notes !== null ? (
                      <Words style={styles.cartNote}>“{line.notes}”</Words>
                    ) : null}
                  </View>
                  <Pressable
                    onPress={() =>
                      setLines((current) =>
                        setLineQuantity(current, line.key, line.quantity - 1)
                      )}
                    accessibilityRole="button"
                    accessibilityLabel={`Remove one ${line.name}`}
                    style={styles.stepBtn}
                    testID={`venue-order-pad-line-minus-${line.menuItemId}`}
                  >
                    <Text style={styles.stepLabel}>−</Text>
                  </Pressable>
                  <Pressable
                    onPress={() =>
                      setLines((current) =>
                        setLineQuantity(current, line.key, line.quantity + 1)
                      )}
                    accessibilityRole="button"
                    accessibilityLabel={`Add one more ${line.name}`}
                    style={styles.stepBtn}
                    testID={`venue-order-pad-line-plus-${line.menuItemId}`}
                  >
                    <Text style={styles.stepLabel}>+</Text>
                  </Pressable>
                </WordRow>
              ))}
              {preview.data !== undefined && preview.data.serviceChargeCents > 0
                ? (
                  // D-9 — the venue's own charge is ALWAYS its own visible line,
                  // under the venue's own label. Never folded into a total.
                  <WordRow style={styles.moneyRow}>
                    <Text style={styles.moneyLabel}>
                      {preview.data.serviceChargeLabel}
                    </Text>
                    <Text style={styles.moneyValue}>
                      {previewCurrency === null
                        ? "—"
                        : formatCurrency(
                            preview.data.serviceChargeCents,
                            previewCurrency,
                            true,
                          )}
                    </Text>
                  </WordRow>
                )
                : null}
              {preview.data !== undefined && preview.data.discountCents > 0 ? (
                <>
                  <WordRow style={styles.moneyRow}>
                    <Text style={styles.moneyLabel}>Items</Text>
                    <WordRow style={styles.discountAmounts}>
                      <Text style={styles.listPrice}>
                        {previewCurrency === null
                          ? "—"
                          : formatCurrency(
                              preview.data.listSubtotalCents,
                              previewCurrency,
                              true,
                            )}
                      </Text>
                      <Text style={styles.moneyValue}>
                        {previewCurrency === null
                          ? "—"
                          : formatCurrency(
                              preview.data.subtotalCents,
                              previewCurrency,
                              true,
                            )}
                      </Text>
                    </WordRow>
                  </WordRow>
                  {preview.data.discounts.map((discount) => (
                    <WordRow
                      key={discount.id}
                      style={styles.moneyRow}
                      testID={`venue-order-pad-discount-${discount.id}`}
                    >
                      <Text style={styles.discountLabel}>{discount.name}</Text>
                      <Text style={styles.discountValue}>
                        {previewCurrency === null
                          ? "—"
                          : `−${formatCurrency(
                              discount.amountCents,
                              previewCurrency,
                              true,
                            )}`}
                      </Text>
                    </WordRow>
                  ))}
                </>
              ) : null}
              <WordRow style={styles.moneyRow}>
                <Text style={styles.moneyLabel}>
                  {cartItemCount(lines)} item{cartItemCount(lines) === 1 ? "" : "s"}
                </Text>
                <Text style={styles.moneyValue} testID="venue-order-pad-total">
                  {totalCents === null ||
                  preview.isPending ||
                  previewCurrency === null
                    ? "—"
                    : formatCurrency(totalCents, previewCurrency, true)}
                </Text>
              </WordRow>
              {nothingToCharge ? (
                <Words style={styles.freeOrder} testID="venue-order-pad-free-order">
                  Nothing to charge — mark as paid
                </Words>
              ) : null}
              {readiness.blocker !== null ? (
                <Words style={styles.blocker} testID="venue-order-pad-blocker">
                  {readiness.blocker}
                </Words>
              ) : null}
              {createOrder.isError ? (
                // The SERVER's words. "{Item} is 86'd", "Ordering is paused",
                // "That tab has been closed" — each names the one thing to do
                // next, which a generic retry line never can.
                <Words style={styles.blocker} testID="venue-order-pad-send-error">
                  {createOrder.error?.message ??
                    "That didn't send. Nothing has reached the kitchen — try it again."}
                </Words>
              ) : null}
              <Button
                wrapLabel
                label="Send to kitchen"
                onPress={handleSend}
                variant="primary"
                size="lg"
                fullWidth
                leadingIcon="send"
                disabled={!readiness.ready}
                loading={createOrder.isPending}
                testID="venue-order-pad-send"
              />
            </View>
          </View>
        ) : null}

        {/* ---------------- STEP 3 — SETTLE (D-11) ---------------- */}
        {!billingTab && step === "sent" ? (
          <View style={styles.stepWrap} testID="venue-order-pad-step-sent">
            <Words style={styles.helper}>
              {sentPickupCode !== null
                ? `It's on. Collection number ${sentPickupCode}.`
                : "It's on. How is this one being paid for?"}
            </Words>

            {payLink !== null ? (
              <View style={styles.payBlock} testID="venue-order-pad-pay-link">
                <Words style={styles.payTitle}>The bill has gone</Words>
                <Words style={styles.payBody}>
                  {payLink.length > 0
                    ? "Hand them this link and they pay on their own phone."
                    : "They pay on their own phone. You'll see it land on the order."}
                </Words>
                {payLink.length > 0 ? (
                  <Text selectable style={styles.payLink}>
                    {payLink}
                  </Text>
                ) : null}
                <Button
                  wrapLabel
                  label="Done"
                  onPress={handleClose}
                  variant="secondary"
                  size="md"
                  fullWidth
                  testID="venue-order-pad-pay-done"
                />
              </View>
            ) : billContactOpen ? (
              <View style={styles.stepWrap} testID="venue-order-pad-bill-contact">
                <Words style={styles.helper}>
                  Where should the bill go? They&apos;ll get a receipt and a live
                  status for the order too.
                </Words>
                <HintInput
                  value={billName}
                  onChangeText={setBillName}
                  placeholder="Name"
                  placeholderTextColor={color.text4}
                  style={styles.input}
                  accessibilityLabel="Guest's name"
                  testID="venue-order-pad-bill-name"
                />
                <HintInput
                  value={billEmail}
                  onChangeText={setBillEmail}
                  placeholder="Email"
                  placeholderTextColor={color.text4}
                  style={styles.input}
                  autoCapitalize="none"
                  keyboardType="email-address"
                  accessibilityLabel="Guest's email"
                  testID="venue-order-pad-bill-email"
                />
                <PhoneField
                  hintBox={phoneHintBox}
                  entry={billPhone}
                  required
                  placeholder="Guest's mobile"
                  accessibilityLabel="Guest's mobile number"
                  testID="venue-order-pad-bill-phone"
                />
                {billContact.blocker !== null ? (
                  <Words style={styles.blocker} testID="venue-order-pad-bill-blocker">
                    {billContact.blocker}
                  </Words>
                ) : null}
                {settle.isError ? (
                  <Words style={styles.blocker} testID="venue-order-pad-bill-error">
                    {settle.error?.message ??
                      "That didn't go through. Nothing has been charged — try it again."}
                  </Words>
                ) : null}
                <Button
                  wrapLabel
                  label="Send the bill"
                  onPress={handleSendBill}
                  variant="primary"
                  size="lg"
                  fullWidth
                  leadingIcon="send"
                  disabled={!billContact.ready}
                  loading={settle.isPending}
                  testID="venue-order-pad-bill-send"
                />
                <Pressable
                  onPress={() => setBillContactOpen(false)}
                  accessibilityRole="button"
                  accessibilityLabel="Back to the payment options"
                  style={styles.linkBtn}
                  testID="venue-order-pad-bill-back"
                >
                  <Text style={styles.linkLabel}>Back</Text>
                </Pressable>
              </View>
            ) : (
              <>
                {nothingToCharge ? (
                  <Words
                    style={styles.freeOrder}
                    testID="venue-order-pad-free-settlement"
                  >
                    Nothing to charge — mark as paid
                  </Words>
                ) : null}
                {ORDER_PAD_SETTLEMENT_OPTIONS.filter((option) =>
                  !nothingToCharge || option.method === "venue_collected"
                ).map((option) => (
                  <Pressable
                    key={option.method}
                    onPress={() => handleSettle(option.method)}
                    disabled={!option.available || settle.isPending}
                    accessibilityRole="button"
                    accessibilityState={{ disabled: !option.available }}
                    accessibilityLabel={option.label}
                    style={[
                      styles.settleRow,
                      !option.available ? styles.settleRowOff : null,
                    ]}
                    testID={`venue-order-pad-settle-${option.method}`}
                  >
                    <Words style={styles.settleTitle}>{option.label}</Words>
                    <Words style={styles.settleBody}>{option.body}</Words>
                    {option.unavailableReason !== null ? (
                      <Words style={styles.settleOffNote}>
                        {option.unavailableReason}
                      </Words>
                    ) : null}
                  </Pressable>
                ))}

                {/* D-2 AMENDED — a waiter may open a tab and keep serving,
                    when their rank allows it AND the venue has staff tabs
                    switched on (P-16). `staffTabsEnabled` comes back from the
                    same preview that priced the cart; `!== false` so a preview
                    that has not landed yet does not hide a control the venue
                    does have. The server refuses either way
                    (`staff_tabs_disabled`). */}
                {canOpenTabs && !resumingTab &&
                    preview.data?.staffTabsEnabled !== false ? (
                  <Pressable
                    onPress={handleStartTab}
                    disabled={openTab.isPending}
                    accessibilityRole="button"
                    accessibilityLabel="Start a tab on this table"
                    style={styles.settleRow}
                    testID="venue-order-pad-start-tab"
                  >
                    <Words style={styles.settleTitle}>Start a tab</Words>
                    <Words style={styles.settleBody}>
                      Keep adding rounds and settle the lot at the end. Same as
                      your paper docket — your call, your table.
                    </Words>
                  </Pressable>
                ) : null}

                {resumingTab ? (
                  <Pressable
                    onPress={handleClose}
                    accessibilityRole="button"
                    accessibilityLabel="Leave it on the tab"
                    style={styles.settleRow}
                    testID="venue-order-pad-keep-on-tab"
                  >
                    <Words style={styles.settleTitle}>Leave it on the tab</Words>
                    <Words style={styles.settleBody}>
                      This round joins the rest. Settle the whole tab when they
                      go.
                    </Words>
                  </Pressable>
                ) : null}

                {settle.isError ? (
                  <Words style={styles.blocker} testID="venue-order-pad-settle-error">
                    {settle.error?.message ??
                      "That didn't go through. Nothing has been charged — try it again."}
                  </Words>
                ) : null}
              </>
            )}
          </View>
        ) : null}
      </ScrollView>
    </Sheet>
  );
}

/**
 * One key per SEND gesture, from the one secure ID owner (#4656). Every
 * supported binary installs the secure random source at app entry.
 */
function newSubmitKey(): string {
  return `pad:${newUuid()}`;
}

const styles = StyleSheet.create({
  body: {
    padding: space[4],
    gap: space[2],
  },
  title: {
    ...type.h1,
    color: color.text1,
  },
  stepWrap: {
    gap: space[2],
  },
  helper: {
    ...type.small,
    color: color.text2,
  },
  input: {
    ...type.body,
    color: color.text1,
    minHeight: 44,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.lineStrong,
    paddingHorizontal: space[2],
    paddingVertical: space[1],
  },
  // A plain View, deliberately: this used to be a second ScrollView, and two
  // same-axis scrollables inside one sheet compete for the gesture. The ONE
  // scroll is the SmartScrollView above, which is also what lifts a focused
  // field above the keyboard.
  pane: {
    gap: space[2],
    paddingBottom: space[1],
  },
  group: {
    gap: space[1],
  },
  groupTitle: {
    ...type.caption,
    color: color.text3,
    fontWeight: "700",
    textTransform: "uppercase",
  },
  chipWrap: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: space[1],
  },
  chip: {
    // A long choice in large text wraps inside its chip, never past the edge.
    maxWidth: "100%",
    paddingHorizontal: space[2],
    paddingVertical: space[1],
    minHeight: 44,
    justifyContent: "center",
    borderRadius: radius.full,
    borderWidth: 1,
    borderColor: color.lineStrong,
  },
  chipActive: {
    borderColor: color.accentLine,
    backgroundColor: color.accentLine,
  },
  chipOff: {
    opacity: 0.4,
  },
  chipLabel: {
    ...type.small,
    color: color.text1,
    fontWeight: "600",
  },
  chipMeta: {
    ...type.caption,
    color: color.text3,
  },
  counterRow: {
    gap: 2,
    padding: space[2],
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.lineStrong,
    minHeight: 44,
  },
  counterTitle: {
    ...type.body,
    color: color.text1,
    fontWeight: "700",
  },
  counterBody: {
    ...type.caption,
    color: color.text2,
  },
  destinationRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space[2],
  },
  destination: {
    ...type.h1,
    color: color.text1,
    flex: 1,
  },
  linkBtn: {
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: space[1],
  },
  linkLabel: {
    ...type.small,
    color: color.accent,
    fontWeight: "700",
  },
  optionPane: {
    gap: space[2],
  },
  optionTitle: {
    ...type.h1,
    color: color.text1,
  },
  optionActions: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space[2],
  },
  itemRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space[2],
    minHeight: 44,
    paddingVertical: space[1],
  },
  itemName: {
    ...type.body,
    color: color.text1,
    flex: 1,
  },
  itemPrice: {
    ...type.small,
    color: color.text2,
  },
  cart: {
    gap: space[1],
    paddingTop: space[2],
    borderTopWidth: 1,
    borderTopColor: color.lineStrong,
  },
  cartLine: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[1],
  },
  cartQty: {
    ...type.body,
    color: color.text1,
    fontWeight: "700",
    minWidth: 28,
  },
  cartText: {
    flex: 1,
    gap: 2,
  },
  cartName: {
    ...type.body,
    color: color.text1,
  },
  cartMods: {
    ...type.caption,
    color: color.text2,
  },
  cartNote: {
    ...type.caption,
    color: color.accent,
  },
  stepBtn: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.full,
    backgroundColor: color.fill.pressed,
  },
  stepLabel: {
    ...type.body,
    color: color.text1,
    fontWeight: "700",
  },
  // Wraps rather than cuts: with large text the amount drops under its label.
  moneyRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    columnGap: space[2],
    alignItems: "center",
    justifyContent: "space-between",
  },
  moneyLabel: {
    ...type.small,
    color: color.text2,
  },
  moneyValue: {
    marginLeft: "auto",
    ...type.body,
    color: color.text1,
    fontWeight: "700",
  },
  discountAmounts: {
    marginLeft: "auto",
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space[1],
  },
  listPrice: {
    ...type.small,
    color: color.text3,
    textDecorationLine: "line-through",
  },
  discountLabel: {
    ...type.small,
    color: color.success,
    fontWeight: "700",
  },
  discountValue: {
    ...type.small,
    color: color.success,
    fontWeight: "700",
  },
  freeOrder: {
    ...type.small,
    color: color.success,
    fontWeight: "700",
  },
  blocker: {
    ...type.small,
    color: color.warning,
  },
  settleRow: {
    gap: 2,
    padding: space[2],
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: color.lineStrong,
    minHeight: 44,
  },
  settleRowOff: {
    opacity: 0.45,
  },
  settleTitle: {
    ...type.body,
    color: color.text1,
    fontWeight: "700",
  },
  settleBody: {
    ...type.small,
    color: color.text2,
  },
  settleOffNote: {
    ...type.caption,
    color: color.text3,
  },
  payBlock: {
    gap: space[1],
    padding: space[2],
    borderRadius: radius.md,
    backgroundColor: color.successTint,
  },
  payTitle: {
    ...type.body,
    color: color.text1,
    fontWeight: "700",
  },
  payBody: {
    ...type.small,
    color: color.text2,
  },
  payLink: {
    ...type.caption,
    color: color.accent,
  },
});

export default VenueOrderPadSheet;
