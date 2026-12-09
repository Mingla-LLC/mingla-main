/**
 * Issue #4830 — the Host's "Buy X, get Y free" box on a saved, priced ticket.
 *
 * Sits under "Offer a sale price" (ItemDiscountControls) in the same inset
 * box. Writes a `buy_x_get_y` discount through brand-discount-upsert with one
 * `ticket_type` target and no listingKind; the server decides every free
 * ticket. Refusals show the writer's real reason (discountWriteHostCopy).
 * Turning the offer off on a live ticket asks once, inline, and ends the
 * offer: buyers who already got free tickets keep them.
 */

import {
  QueryClient,
  QueryClientContext,
  useMutation,
  useQuery,
} from "@tanstack/react-query";
import React, { useContext, useEffect, useMemo, useState } from "react";
import { Pressable, StyleSheet, Switch, Text, View } from "react-native";

import { discountWriteHostCopy } from "@mingla/offering-rendering/discountWriteRefusalCopy";
import { color, materials, radius, space, type } from "../../constants/designSystem";
import type { BrandDiscount, DiscountDraft } from "../../services/discountService";
import { formatCurrency, normalizeCurrency } from "../../utils/currency";
import { Button } from "../ui/Button";
import { HostDateTimeField } from "../ui/HostCalendarFields";
import { Icon } from "../ui/Icon";
import { featureFlagKeys } from "../../hooks/useFeatureFlag";
import { getFeatureFlag } from "../../services/featureFlagService";
import {
  capacitySummary,
  combineHelpCopy,
  combineSummary,
  OFFER_COPY,
  offerExampleCopy,
} from "./offerEditorCopy";

const loadDiscountService = () => import("../../services/discountService");
const loadFreeTicketsService = () => import("../../services/eventFreeTicketsService");
// Same key as useEventOfferUsage (eventFreeTicketsKeys.offerUsage): one cache entry.
const offerUsageKey = (eventId: string) => ["event-free-tickets", "offer-usage", eventId] as const;
const DISCOUNT_QUERY_ROOT = "brand-discounts";
const discountListKey = (brandId: string, state: "live" | "scheduled" | "ended") =>
  [DISCOUNT_QUERY_ROOT, "list", brandId, state] as const;

const isolatedFallbackClient = new QueryClient({
  defaultOptions: { queries: { enabled: false, retry: false } },
});

export const OFFER_FLAG_KEY = "buy_x_get_y_enabled";
const MIN_QTY = 1;
const MAX_QTY = 50;

export interface TicketOfferControlsProps {
  brandId: string;
  ticketTypeId: string;
  ticketName: string;
  currency?: string | null;
  /** #4830 F4 — the ticket's event, for the Ended record's free tickets given. */
  eventId?: string | null;
  testID?: string;
}

const isThisOffer = (row: BrandDiscount, ticketTypeId: string): boolean =>
  row.kind === "buy_x_get_y" &&
  row.targets.some(
    (target) => target.targetKind === "ticket_type" && target.targetId === ticketTypeId,
  );

/** Pure validation for the editor (exported for tests). */
export const offerValidationError = (input: {
  buy: number;
  get: number;
  limitOn: boolean;
  limit: number;
  totalCapOn: boolean;
  totalCap: number;
  startsAt: string;
  endsAt: string;
}): string | null => {
  const inRange = (n: number): boolean => Number.isInteger(n) && n >= MIN_QTY && n <= MAX_QTY;
  if (!inRange(input.buy) || !inRange(input.get)) return OFFER_COPY.rangeError;
  if (input.limitOn && input.limit < 1) return OFFER_COPY.limitError;
  if (input.totalCapOn && input.totalCap < 1) return OFFER_COPY.totalCapError;
  if (
    input.startsAt.length > 0 &&
    input.endsAt.length > 0 &&
    new Date(input.endsAt).getTime() <= new Date(input.startsAt).getTime()
  ) {
    return OFFER_COPY.endBeforeStart;
  }
  return null;
};

const formatEnded = (iso: string): string => {
  const at = new Date(iso);
  if (!Number.isFinite(at.getTime())) return "";
  const day = at.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
  const time = at.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  return `Ended ${day}, ${time}.`;
};

interface StepperProps {
  value: number;
  min: number;
  max: number;
  onChange: (next: number) => void;
  lessLabel: string;
  moreLabel: string;
  testID: string;
}

const Stepper: React.FC<StepperProps> = ({
  value,
  min,
  max,
  onChange,
  lessLabel,
  moreLabel,
  testID,
}) => (
  <View style={styles.stepper}>
    <Pressable
      onPress={() => onChange(value - 1)}
      disabled={value <= min}
      accessibilityRole="button"
      accessibilityLabel={lessLabel}
      accessibilityState={{ disabled: value <= min }}
      style={[styles.stepBtn, value <= min && styles.stepBtnDisabled]}
      testID={`${testID}-less`}
    >
      <Text style={styles.stepGlyph}>−</Text>
    </Pressable>
    <Text style={styles.stepValue} testID={`${testID}-value`}>
      {value}
    </Text>
    <Pressable
      onPress={() => onChange(value + 1)}
      disabled={value >= max}
      accessibilityRole="button"
      accessibilityLabel={moreLabel}
      accessibilityState={{ disabled: value >= max }}
      style={[styles.stepBtn, styles.stepBtnPlus, value >= max && styles.stepBtnDisabled]}
      testID={`${testID}-more`}
    >
      <Text style={[styles.stepGlyph, styles.stepGlyphPlus]}>+</Text>
    </Pressable>
  </View>
);

const SwitchRow: React.FC<{
  label: string;
  value: boolean;
  onChange: (next: boolean) => void;
  help?: string | null;
  testID: string;
}> = ({ label, value, onChange, help = null, testID }) => (
  <View style={styles.toggleRow}>
    <View style={styles.copy}>
      <Text style={styles.subLabel}>{label}</Text>
      {help !== null ? <Text style={styles.help}>{help}</Text> : null}
    </View>
    <Switch value={value} onValueChange={onChange} accessibilityLabel={label} testID={testID} />
  </View>
);

const Disclosure: React.FC<{
  title: string;
  value: string;
  open: boolean;
  onToggle: () => void;
  testID: string;
  children: React.ReactNode;
}> = ({ title, value, open, onToggle, testID, children }) => (
  <View>
    <Pressable
      onPress={onToggle}
      accessibilityRole="button"
      accessibilityState={{ expanded: open }}
      accessibilityLabel={`${title}, ${value}`}
      style={styles.disclosure}
      testID={testID}
    >
      <View style={styles.copy}>
        <Text style={styles.subLabel}>{title}</Text>
        <Text style={styles.help} numberOfLines={1}>
          {value}
        </Text>
      </View>
      <View style={open ? styles.chevOpen : null}>
        <Icon name="chevR" size={18} color={color.text2} />
      </View>
    </Pressable>
    {open ? <View style={styles.disclosureBody}>{children}</View> : null}
  </View>
);

export const TicketOfferControls: React.FC<TicketOfferControlsProps> = ({
  brandId,
  ticketTypeId,
  ticketName,
  currency,
  eventId = null,
  testID = "ticket-offer-controls",
}) => {
  const providedClient = useContext(QueryClientContext);
  const client = providedClient ?? isolatedFallbackClient;
  const hasQueryClient = providedClient !== undefined;
  const code = normalizeCurrency(currency);
  const listFor = (state: "live" | "scheduled" | "ended") => ({
    queryKey: discountListKey(brandId, state),
    queryFn: async () => (await loadDiscountService()).fetchBrandDiscounts(brandId, state),
    enabled: hasQueryClient,
  });
  const live = useQuery(listFor("live"), client);
  const scheduled = useQuery(listFor("scheduled"), client);
  const ended = useQuery(listFor("ended"), client);
  const existing = useMemo(
    () =>
      [...(live.data ?? []), ...(scheduled.data ?? [])].find((row) =>
        isThisOffer(row, ticketTypeId),
      ) ?? null,
    [live.data, scheduled.data, ticketTypeId],
  );
  const lastEnded = useMemo(
    () => (ended.data ?? []).find((row) => isThisOffer(row, ticketTypeId)) ?? null,
    [ended.data, ticketTypeId],
  );
  // #4830 F4 — the Ended record's "12 of 50 free tickets given" for that exact
  // offer, read from the server (issue_4830_event_offer_usage). Keyed under
  // the offer-usage root, so its invalidation refreshes this line too.
  const endedGiven = useQuery(
    {
      queryKey: [...offerUsageKey(eventId ?? "none"), "ended", lastEnded?.id ?? "none"] as const,
      queryFn: async (): Promise<string | null> => {
        const service = await loadFreeTicketsService();
        const byTicket = await service.fetchEventOfferUsage(eventId as string);
        return service.endedOfferGivenLine(byTicket.get(ticketTypeId), (lastEnded as BrandDiscount).id);
      },
      enabled: hasQueryClient && eventId !== null && lastEnded !== null,
      staleTime: 30_000,
    },
    client,
  );
  const endedGivenLine = endedGiven.data ?? null;

  const [on, setOn] = useState(false);
  const [buy, setBuy] = useState(2);
  const [get, setGet] = useState(1);
  const [limitOn, setLimitOn] = useState(false);
  const [limit, setLimit] = useState(1);
  const [startsAt, setStartsAt] = useState("");
  const [endsAt, setEndsAt] = useState("");
  const [combineSale, setCombineSale] = useState(true);
  const [combineCodes, setCombineCodes] = useState(false);
  const [combineAutomatic, setCombineAutomatic] = useState(false);
  const [counts, setCounts] = useState(true);
  const [totalCapOn, setTotalCapOn] = useState(false);
  const [totalCap, setTotalCap] = useState(50);
  const [nearFull, setNearFull] = useState<"allow_paid" | "block">("allow_paid");
  const [openCombine, setOpenCombine] = useState(false);
  const [openCapacity, setOpenCapacity] = useState(false);
  const [confirmingEnd, setConfirmingEnd] = useState(false);
  const [rerun, setRerun] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    const offer = existing?.offer ?? null;
    setOn(existing !== null);
    if (existing === null || offer === null) return;
    setBuy(offer.buyQty);
    setGet(offer.getQty);
    setLimitOn(offer.maxFreePerBuyer !== null);
    if (offer.maxFreePerBuyer !== null) setLimit(offer.maxFreePerBuyer);
    setStartsAt(existing.startsAt.slice(0, 16));
    setEndsAt(existing.endsAt?.slice(0, 16) ?? "");
    setCombineSale(offer.combineWithSalePrice);
    setCombineCodes(offer.combineWithCodes);
    setCombineAutomatic(offer.combineWithAutomatic);
    setCounts(offer.freeCountsTowardCapacity);
    setTotalCapOn(offer.freeTotalCap !== null);
    if (offer.freeTotalCap !== null) setTotalCap(offer.freeTotalCap);
    setNearFull(offer.nearFullBehaviour);
  }, [existing]);

  const edit =
    <T,>(set: (value: T) => void) =>
    (value: T): void => {
      setSaved(false);
      set(value);
    };

  const refresh = async (): Promise<void> => {
    await client.invalidateQueries({ queryKey: [DISCOUNT_QUERY_ROOT] });
  };

  const validation = offerValidationError({
    buy,
    get,
    limitOn,
    limit,
    totalCapOn,
    totalCap,
    startsAt,
    endsAt,
  });

  const saveMutation = useMutation(
    {
      mutationFn: async (): Promise<BrandDiscount> => {
        const { writeBrandDiscount } = await loadDiscountService();
        const draft: DiscountDraft = {
          id: existing?.id,
          brandId,
          kind: "buy_x_get_y",
          name: `Buy ${buy}, get ${get} free`,
          valueType: "free_units",
          scopeKind: "items",
          combinesWith: "any",
          startsAt:
            startsAt.length > 0
              ? new Date(startsAt).toISOString()
              : (existing?.startsAt ?? new Date().toISOString()),
          endsAt: endsAt.length > 0 ? new Date(endsAt).toISOString() : null,
          status: "active",
          source: "host",
          version: existing?.version,
          // #4830 D-4 / Bug A: a ticket target carries no listingKind.
          targets: [{ targetKind: "ticket_type", targetId: ticketTypeId }],
          buyQty: buy,
          getQty: get,
          maxFreePerBuyer: limitOn ? limit : null,
          combineWithSalePrice: combineSale,
          combineWithCodes: combineCodes,
          combineWithAutomatic: combineAutomatic,
          freeCountsTowardCapacity: counts,
          freeTotalCap: totalCapOn ? totalCap : null,
          nearFullBehaviour: nearFull,
        };
        return writeBrandDiscount(existing === null ? "create" : "update", draft);
      },
      onSuccess: async () => {
        await refresh();
        setSaved(true);
        setRerun(false);
      },
    },
    client,
  );

  const endMutation = useMutation(
    {
      mutationFn: async (): Promise<BrandDiscount | null> => {
        if (existing === null) return null;
        const { writeBrandDiscount } = await loadDiscountService();
        return writeBrandDiscount("end", {
          id: existing.id,
          brandId,
          version: existing.version,
        });
      },
      onSuccess: async () => {
        setConfirmingEnd(false);
        setOn(false);
        await refresh();
      },
    },
    client,
  );

  if (!hasQueryClient) return null;

  const failure = saveMutation.isError
    ? saveMutation.error
    : endMutation.isError
      ? endMutation.error
      : null;
  const refusal =
    failure === null
      ? null
      : discountWriteHostCopy(
          failure instanceof Error && "detail" in failure && typeof failure.detail === "string"
            ? failure.detail
            : null,
          OFFER_COPY.fallback,
        );

  const onSwitch = (next: boolean): void => {
    setSaved(false);
    if (!next && existing !== null) {
      setConfirmingEnd(true);
      return;
    }
    setOn(next);
  };

  const showEnded = existing === null && lastEnded !== null && !rerun && !on;
  if (showEnded && lastEnded !== null) {
    return (
      <View style={styles.wrap} testID={testID}>
        <Text style={styles.label}>{lastEnded.name}</Text>
        <Text style={styles.help} testID={`${testID}-ended`}>
          {lastEnded.endsAt !== null ? `${formatEnded(lastEnded.endsAt)} ` : ""}
          {OFFER_COPY.endedBody}
        </Text>
        {endedGivenLine !== null ? (
          <Text style={styles.help} testID={`${testID}-ended-given`}>
            {endedGivenLine}
          </Text>
        ) : null}
        <Button
          label={OFFER_COPY.runAgain}
          variant="secondary"
          size="sm"
          onPress={() => {
            setRerun(true);
            setOn(true);
            setStartsAt("");
            setEndsAt("");
          }}
          testID={`${testID}-run-again`}
        />
      </View>
    );
  }

  const nearFullCanHappen = counts || totalCapOn;

  return (
    <View style={styles.wrap} testID={testID}>
      <View style={styles.toggleRow}>
        <View style={styles.copy}>
          <Text style={styles.label}>{OFFER_COPY.title}</Text>
          <Text style={styles.help}>{OFFER_COPY.help}</Text>
        </View>
        <Switch
          value={on}
          onValueChange={onSwitch}
          disabled={saveMutation.isPending || endMutation.isPending}
          accessibilityLabel={OFFER_COPY.title}
          testID={`${testID}-switch`}
        />
      </View>

      {confirmingEnd ? (
        <View style={styles.confirm} accessibilityRole="alert" testID={`${testID}-confirm`}>
          <Text style={styles.label}>{OFFER_COPY.confirmTitle}</Text>
          <Text style={styles.help}>{OFFER_COPY.confirmBody}</Text>
          <View style={styles.confirmRow}>
            <Button
              label={OFFER_COPY.endOffer}
              variant="primary"
              size="sm"
              loading={endMutation.isPending}
              disabled={endMutation.isPending}
              onPress={() => endMutation.mutate()}
              testID={`${testID}-end`}
            />
            <Button
              label={OFFER_COPY.keepOffer}
              variant="secondary"
              size="sm"
              disabled={endMutation.isPending}
              onPress={() => setConfirmingEnd(false)}
              testID={`${testID}-keep`}
            />
          </View>
        </View>
      ) : null}

      {on && !confirmingEnd ? (
        <View style={styles.fields}>
          <View style={styles.pairRow}>
            <View style={styles.copy}>
              <Text style={styles.fieldLabel}>{OFFER_COPY.buy}</Text>
              <Stepper
                value={buy}
                min={MIN_QTY}
                max={MAX_QTY}
                onChange={edit(setBuy)}
                lessLabel="One fewer to buy"
                moreLabel="One more to buy"
                testID={`${testID}-buy`}
              />
            </View>
            <View style={styles.copy}>
              <Text style={styles.fieldLabel}>{OFFER_COPY.get}</Text>
              <Stepper
                value={get}
                min={MIN_QTY}
                max={MAX_QTY}
                onChange={edit(setGet)}
                lessLabel="One fewer free"
                moreLabel="One more free"
                testID={`${testID}-get`}
              />
            </View>
          </View>
          <Text style={styles.help} testID={`${testID}-example`}>
            {offerExampleCopy(buy, get)}
          </Text>

          <SwitchRow
            label={OFFER_COPY.limitSwitch}
            value={limitOn}
            onChange={edit(setLimitOn)}
            testID={`${testID}-limit`}
          />
          {limitOn ? (
            <>
              <Text style={styles.fieldLabel}>{OFFER_COPY.limitField}</Text>
              <Stepper
                value={limit}
                min={0}
                max={999}
                onChange={edit(setLimit)}
                lessLabel="Lower the per-buyer limit"
                moreLabel="Raise the per-buyer limit"
                testID={`${testID}-limit-n`}
              />
            </>
          ) : null}

          <HostDateTimeField
            label={OFFER_COPY.starts}
            accessibilityLabel="Offer start date and time"
            placeholder={OFFER_COPY.startsNow}
            value={{ date: startsAt.slice(0, 10), time: startsAt.slice(11, 16) }}
            onChangeValue={(next) => edit(setStartsAt)(`${next.date}T${next.time}`)}
            onClear={() => edit(setStartsAt)("")}
            testID={`${testID}-starts`}
          />
          <HostDateTimeField
            label={OFFER_COPY.ends}
            accessibilityLabel="Offer end date and time"
            placeholder={OFFER_COPY.noEnd}
            value={{ date: endsAt.slice(0, 10), time: endsAt.slice(11, 16) }}
            onChangeValue={(next) => edit(setEndsAt)(`${next.date}T${next.time}`)}
            onClear={() => edit(setEndsAt)("")}
            testID={`${testID}-ends`}
          />

          <Disclosure
            title={OFFER_COPY.combineTitle}
            value={combineSummary(combineSale, combineCodes, combineAutomatic)}
            open={openCombine}
            onToggle={() => setOpenCombine((v) => !v)}
            testID={`${testID}-combine`}
          >
            <SwitchRow
              label={OFFER_COPY.combineSale}
              value={combineSale}
              onChange={edit(setCombineSale)}
              testID={`${testID}-combine-sale`}
            />
            <SwitchRow
              label={OFFER_COPY.combineCodes}
              value={combineCodes}
              onChange={edit(setCombineCodes)}
              testID={`${testID}-combine-codes`}
            />
            <SwitchRow
              label={OFFER_COPY.combineAutomatic}
              value={combineAutomatic}
              onChange={edit(setCombineAutomatic)}
              testID={`${testID}-combine-automatic`}
            />
            <Text style={styles.help}>{combineHelpCopy(formatCurrency(0, code, true))}</Text>
          </Disclosure>

          <Disclosure
            title={OFFER_COPY.capacityTitle}
            value={capacitySummary(counts, totalCapOn ? totalCap : null)}
            open={openCapacity}
            onToggle={() => setOpenCapacity((v) => !v)}
            testID={`${testID}-capacity`}
          >
            <SwitchRow
              label={OFFER_COPY.countSwitch}
              value={counts}
              onChange={edit(setCounts)}
              help={counts ? null : OFFER_COPY.outsideHelp}
              testID={`${testID}-counts`}
            />
            <SwitchRow
              label={OFFER_COPY.totalCapSwitch}
              value={totalCapOn}
              onChange={edit(setTotalCapOn)}
              testID={`${testID}-total-cap`}
            />
            {totalCapOn ? (
              <View style={styles.toggleRow}>
                <Text style={[styles.fieldLabel, styles.copy]}>{OFFER_COPY.totalCapField}</Text>
                <Stepper
                  value={totalCap}
                  min={0}
                  max={100000}
                  onChange={edit(setTotalCap)}
                  lessLabel="Lower the total"
                  moreLabel="Raise the total"
                  testID={`${testID}-total-cap-n`}
                />
              </View>
            ) : null}
            {nearFullCanHappen ? (
              <View style={styles.fields}>
                <Text style={styles.fieldLabel}>{OFFER_COPY.nearFullTitle}</Text>
                <View accessibilityRole="radiogroup" style={styles.radioGroup}>
                  {(
                    [
                      ["allow_paid", OFFER_COPY.allowPaid],
                      ["block", OFFER_COPY.block],
                    ] as const
                  ).map(([value, label]) => {
                    const checked = nearFull === value;
                    return (
                      <Pressable
                        key={value}
                        onPress={() => edit(setNearFull)(value)}
                        accessibilityRole="radio"
                        accessibilityState={{ checked }}
                        accessibilityLabel={label}
                        style={[styles.radio, checked && styles.radioOn]}
                        testID={`${testID}-near-${value}`}
                      >
                        <View style={[styles.dot, checked && styles.dotOn]} />
                        <Text
                          style={[styles.radioText, checked && styles.radioTextOn]}
                          numberOfLines={1}
                        >
                          {label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
                <Text style={styles.help}>
                  {nearFull === "allow_paid" ? OFFER_COPY.allowPaidHelp : OFFER_COPY.blockHelp}
                </Text>
              </View>
            ) : null}
          </Disclosure>

          {validation !== null ? (
            <Text style={styles.error} accessibilityRole="alert" testID={`${testID}-invalid`}>
              {validation}
            </Text>
          ) : null}
        </View>
      ) : null}

      {refusal !== null ? (
        <Text style={styles.error} accessibilityRole="alert" testID={`${testID}-error`}>
          {refusal}
        </Text>
      ) : null}
      {saved ? (
        <Text style={styles.saved} testID={`${testID}-saved`}>
          {OFFER_COPY.saved}
        </Text>
      ) : null}
      {on && !confirmingEnd ? (
        <Button
          label={OFFER_COPY.save}
          variant="secondary"
          size="sm"
          disabled={validation !== null || saveMutation.isPending}
          loading={saveMutation.isPending}
          onPress={() => saveMutation.mutate()}
          accessibilityLabel={`${OFFER_COPY.save} for ${ticketName}`}
          testID={`${testID}-save`}
        />
      ) : null}
    </View>
  );
};

/** D-4: shown in place of the box until the ticket is saved. */
export const TicketOfferUnsavedNote: React.FC<{ testID?: string }> = ({
  testID = "ticket-offer-unsaved",
}) => (
  <View style={styles.wrap} testID={testID}>
    <Text style={styles.label}>{OFFER_COPY.title}</Text>
    <Text style={styles.help}>{OFFER_COPY.unsaved}</Text>
  </View>
);

const selectedSurface = {
  backgroundColor: materials.selected.solidFill,
  borderColor: materials.selected.rim.edge,
} as const;

const styles = StyleSheet.create({
  wrap: {
    gap: space[2],
    padding: space[4],
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
    backgroundColor: color.fill.inset,
  },
  toggleRow: { flexDirection: "row", alignItems: "center", gap: space[2] },
  pairRow: { flexDirection: "row", gap: space[4] },
  copy: { flex: 1 },
  label: { ...type.row, color: color.text1 },
  subLabel: { ...type.row, fontSize: 14, color: color.text1 },
  help: { ...type.caption, fontWeight: "400", color: color.text2 },
  fields: { gap: space[2] },
  fieldLabel: { ...type.caption, fontWeight: "600", color: color.text2 },
  stepper: { flexDirection: "row", alignItems: "center", gap: 10 },
  stepBtn: {
    width: 44,
    height: 44,
    borderRadius: radius.full,
    borderWidth: 1,
    borderColor: color.controlOutline,
    alignItems: "center",
    justifyContent: "center",
  },
  stepBtnPlus: { backgroundColor: color.text1, borderColor: color.text1 },
  stepBtnDisabled: { opacity: 0.35 },
  stepGlyph: { fontSize: 20, color: color.text1 },
  stepGlyphPlus: { color: color.canvas },
  stepValue: {
    minWidth: 22,
    textAlign: "center",
    fontSize: 17,
    fontWeight: "700",
    color: color.text1,
    fontVariant: ["tabular-nums"],
  },
  disclosure: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[2],
    minHeight: 52,
    paddingHorizontal: space[3],
    paddingVertical: space[2],
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
    backgroundColor: color.fill.tile,
  },
  chevOpen: { transform: [{ rotate: "90deg" }] },
  disclosureBody: { gap: 10, paddingHorizontal: space[1], paddingTop: space[1], paddingBottom: space[2] },
  radioGroup: { gap: 6 },
  radio: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: 44,
    paddingHorizontal: 14,
    borderRadius: radius.full,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
    backgroundColor: color.fill.tile,
  },
  radioOn: selectedSurface,
  dot: {
    width: 16,
    height: 16,
    borderRadius: 8,
    borderWidth: 1.5,
    borderColor: color.controlOutline,
  },
  dotOn: { borderWidth: 5, borderColor: color.textStrong },
  radioText: { ...type.caption, fontSize: 14, fontWeight: "600", color: color.text2 },
  radioTextOn: { color: color.textStrong },
  confirm: {
    gap: space[2],
    padding: space[3],
    borderRadius: radius.md,
    backgroundColor: color.errorTint,
  },
  confirmRow: { flexDirection: "row", gap: space[2] },
  error: { ...type.caption, fontWeight: "400", color: color.errorText },
  saved: { ...type.caption, fontWeight: "600", color: color.successText },
});

/**
 * #4830 — the sheet's single mount point: reads the buy_x_get_y_enabled flag
 * row (shared feature-flag query key) and renders nothing while it is off,
 * so the editor is identical to today (SC-2.11). `unsaved` renders the D-4
 * note on a never-saved ticket.
 */
export const TicketOfferSection: React.FC<
  | ({ unsaved?: false } & TicketOfferControlsProps)
  | { unsaved: true; testID?: string }
> = (props) => {
  const providedClient = useContext(QueryClientContext);
  const flag = useQuery(
    {
      queryKey: featureFlagKeys.detail(OFFER_FLAG_KEY),
      queryFn: () => getFeatureFlag(OFFER_FLAG_KEY),
      enabled: providedClient !== undefined,
      staleTime: 30_000,
    },
    providedClient ?? isolatedFallbackClient,
  );
  if (flag.data !== true) return null;
  if (props.unsaved === true) return <TicketOfferUnsavedNote testID={props.testID} />;
  return <TicketOfferControls {...props} />;
};
