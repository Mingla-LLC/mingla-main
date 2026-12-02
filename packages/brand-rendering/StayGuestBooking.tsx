import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import type {
  offeringSurfaceStyles,
  ResolvedTheme,
  ThemePalette,
} from "@mingla/offering-rendering";

import {
  buildStayRoomCartAllocations,
  isValidStayDateRange,
  stayCheckoutMode,
  validateStayGuestCart,
  type PublicStayDetail,
  type PublicStayOffering,
  type StayGuestCartLineInput,
  type StayGuestCheckoutInput,
  type StayQuote,
} from "./stayGuest";
import { formatStayMoney } from "./stayGuestMoney";
// Issue #1563 [room-price-filter] — Seth: "No way to filter by price." The
// bands, the ordering and the empty answer are all derived in one pure module
// that CALLS #1562's `resolveVenueStayRate` rather than re-deriving min/max, so
// the band list and the answer bar's from-rate can never disagree.
import {
  filterStayRoomsByBand,
  resolveStayRoomPriceControl,
  sortStayRoomsByPrice,
  stayPriceEmptyStateLine,
  stayRoomCountLine,
  STAY_PRICE_BAND_ANY,
  type StayPriceSort,
  type StayRoomPriceControl,
} from "./stayRoomPriceFilter";
// #4691 — one room search rule for the guest's room types (4 or more, D5)
// and the staff "Add reservation" sheet (room types and named rooms).
import {
  filterGuestRooms,
  guestRoomSuggestions,
  normalizeRoomSearch,
  rankRoomMatches,
  roomSearchTokens,
  showGuestRoomSearch,
  splitRoomsByParty,
  stayRoomBusyLine,
  stayRoomDisplayName,
  type StayRoomSearchUnit,
} from "./stayRoomSearch";
// Issue #1503 [stay-date-pickers] — dates are PICKED, never typed, and every
// bound is venue-local. #4523: picked from the Mingla range calendar the host
// app renders (`renderStayCalendar`).
import { StayDateRangeField, type RenderStayRangeCalendar } from "./StayDateRangeField";
// issue #4420 — the quick-pick check-in / check-out strip above the field.
import { StayDateStrip } from "./StayDateStrip";
import { GlassTabs } from "./GlassTabs";
import {
  stayDateBounds,
  stayDateErrorMessage,
  stayDefaultRange,
  type StayDate,
  type StayDateRange,
} from "./stayDateRules";
import {
  BrandRenderingReact as React,
  useBrandRenderingMemo as useMemo,
  useBrandRenderingState as useState,
  type BrandRenderingReactElement,
} from "./PublicVenueTabs";
import { accentEdgeOnFill, accentFill, accentOutline, themeBoldFace } from "@mingla/offering-rendering/themeAccentStyle";
import { opaqueAccentWashColor } from "@mingla/offering-rendering/themePalette";
// issue #4518 — stay pictures take the picture road (one fallback).
import { OfferingRoutedImage } from "@mingla/offering-rendering/useOfferingImageUri";

type Surface = ReturnType<typeof offeringSurfaceStyles>;

export interface StayGuestBookingProps {
  /**
   * #4453 milestone 5 — a Mingla website's pre-fill (re-validated by the
   * route; bad values never arrive): the dates, adults and room the guest
   * chose on the site. Mingla's own quote still decides what is bookable.
   */
  initialRange?: { checkIn: string; checkOut: string } | null;
  initialAdults?: number | null;
  initialRoomId?: string | null;
  detail: PublicStayDetail | null;
  state: "loading" | "ready" | "unavailable" | "error";
  palette: ThemePalette;
  surface: Surface;
  theme: ResolvedTheme;
  submitting?: boolean;
  errorMessage?: string | null;
  quote?: StayQuote | null;
  checkoutContext?: "guest" | "staff";
  staffPaymentMethod?: "link" | "property";
  onRetry?: () => void;
  onSubmit: (input: StayGuestCheckoutInput) => void | Promise<void>;
  renderPhoneField?: (args: {
    label: string;
    testID: string;
    rawValue: string;
    countryCode: string | null;
    onChangeRawValue: (raw: string, resolvedE164: string | null) => void;
    onChangeCountry: (iso: string, resolvedE164: string | null) => void;
    invalid: boolean;
    disabled: boolean;
    /** #4420 — the host calls this from the field's blur to reveal an error. */
    onBlur?: () => void;
  }) => BrandRenderingReactElement;
  /**
   * #4523 — the host app's Mingla range calendar for the stay dates (Host: its
   * lazily loaded calendar body; Explorer: @mingla/calendar). Required: the
   * date rows open nothing without it.
   */
  renderStayCalendar: RenderStayRangeCalendar;
  onConfirmQuote?: () => void | Promise<void>;
  onEditQuote?: () => void;
  /**
   * #4691 (staff only) — the venue's named rooms for the chosen dates, so
   * staff can find "104" and hold that room for the guest. Guests never see
   * room names: this is ignored unless `checkoutContext` is "staff".
   */
  staffRoomSearch?: {
    units: StayRoomSearchUnit[] | null;
    loading?: boolean;
    pickedUnitId: string | null;
    onPickUnit: (unit: StayRoomSearchUnit | null) => void;
  };
  /** #4691 — the stay dates as they change (the staff sheet reads free rooms for them). */
  onRangeChange?: (range: { checkIn: string; checkOut: string }) => void;
  onAnalytics?: (
    event:
      | "stay_search_changed"
      | "stay_offering_viewed"
      | "stay_cart_changed"
      | "stay_checkout_started",
    properties?: Record<string, string | number | boolean | null>,
  ) => void;
}

const labelForPricingUnit = (unit: PublicStayOffering["price"]["pricingUnit"]): string =>
  ({
    room_night: "per night",
    place_booking: "per booking",
    place_unit: "per unit",
    place_guest: "per guest",
  })[unit];

export function StayGuestBooking({
  initialRange = null,
  initialAdults = null,
  initialRoomId = null,
  detail,
  state,
  palette,
  surface,
  theme,
  submitting = false,
  errorMessage = null,
  quote = null,
  checkoutContext = "guest",
  staffPaymentMethod = "property",
  onRetry,
  onSubmit,
  renderPhoneField,
  renderStayCalendar,
  onConfirmQuote,
  onEditQuote,
  onAnalytics,
  staffRoomSearch,
  onRangeChange,
}: StayGuestBookingProps): BrandRenderingReactElement {
  const [activeKind, setActiveKind] = useState<"room" | "place">("room");
  // Issue #1503: dates start UNSEEDED and are seeded VENUE-LOCALLY the first
  // time `detail` is available. The old `isoDateFromOffset` seeded from UTC, so
  // a guest in Los Angeles at 18:00 opened the form already two days past their
  // own tomorrow. `editedRange === null` means "the guest has not touched the
  // dates yet", so the seed can never overwrite a real edit.
  const [editedRange, setEditedRange] = useState<StayDateRange | null>(
    initialRange ? { checkIn: initialRange.checkIn as StayDate, checkOut: initialRange.checkOut as StayDate } : null,
  );
  const [adults, setAdults] = useState(initialAdults ?? 2);
  const [children, setChildren] = useState(0);
  const [roomQuantities, setRoomQuantities] = useState<Record<string, number>>(initialRoomId ? { [initialRoomId]: 1 } : {});
  const [placeSelections, setPlaceSelections] = useState<
    Record<string, string[]>
  >({});
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [phoneRawValue, setPhoneRawValue] = useState("");
  const [phoneCountryIso, setPhoneCountryIso] = useState<string | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);
  // #4420 — Constitution 12: the phone error shows after blur or "Confirm",
  // never while the guest is still typing, and clears as soon as it is valid.
  const [phoneErrorRevealed, setPhoneErrorRevealed] = useState<boolean>(false);
  // Issue #1563 — the band the guest is standing in, held as the band's own
  // VALUE (`"lt:30000"`), never its index. A refetch can drop a room that has
  // sold out, and an index-based selection would silently snap back to "show
  // everything" and hide that; a value keeps filtering and lets the surface give
  // a real empty answer instead.
  const [priceBandId, setPriceBandId] = useState<string>(STAY_PRICE_BAND_ANY);
  // #1550's approved decision: "Defaults to price, low to high." Today rooms
  // arrive in an internal order the guest can neither see nor change.
  const [priceSort, setPriceSort] = useState<StayPriceSort>("low_high");
  // #4691 — the room search (guest: 4 or more room types; staff: always).
  const [roomQuery, setRoomQuery] = useState<string>("");

  const offerings = detail?.offerings ?? [];
  const rooms = offerings.filter((item) => item.kind === "room");
  const places = offerings.filter((item) => item.kind === "place");

  // Issue #1563 — derived per render, exactly like `rooms` and `places` above,
  // and deliberately NOT wrapped in `useMemo`. `useBrandRenderingMemo` is typed
  // `any` in this package's compilation (which is why every existing memo in
  // this file annotates its own callback parameters), so wrapping these would
  // erase `PublicStayOffering` from `rooms` and silently push nine TS7006
  // "implicitly any" diagnostics onto lines that pre-date this issue. The work
  // is one pass over a handful of rooms; the type safety is worth more.
  //
  // `priceControl` is null whenever there is no honest scale — mixed
  // currencies, a room not priced per night, one room, or every room at the
  // same price. The surface then renders exactly what it renders today.
  // See stayRoomPriceFilter.ts for why each of those is a refusal, not a guess.
  const priceControl: StayRoomPriceControl | null =
    resolveStayRoomPriceControl(rooms);
  const shownRooms: PublicStayOffering[] =
    priceControl === null
      ? rooms
      : sortStayRoomsByPrice(
          filterStayRoomsByBand(rooms, priceBandId, priceControl),
          priceSort,
          priceControl,
        );

  // SPEC §4.4.2 — the default range, derived rather than stored so it can be
  // seeded from `detail.timezone` the moment the read resolves without an
  // effect and without ever clobbering a guest edit. Venue-local tomorrow for
  // one night, matching what the server would call "tomorrow".
  // issue #4420 wave 2 (D-S5) — open on the first check-in the offerings'
  // own notice rules allow, never a night they already rule out.
  const seededRange = useMemo<StayDateRange>(() => {
    if (detail === null) return { checkIn: "", checkOut: "" };
    return stayDefaultRange({
      timezone: detail.timezone,
      checkInTime: detail.checkInTime,
      bookingHorizonDays: detail.bookingHorizonDays,
      offerings: detail.offerings,
    });
  }, [detail]);
  const range = editedRange ?? seededRange;
  const checkIn = range.checkIn;
  const checkOut = range.checkOut;
  React.useEffect(() => {
    if (checkIn.length > 0 && checkOut.length > 0) onRangeChange?.({ checkIn, checkOut });
    // Only the dates matter; the callback's identity may change every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [checkIn, checkOut]);

  const roomAllocationPlan = useMemo(
    () =>
      buildStayRoomCartAllocations({
        rooms: rooms
          .filter((room) => (roomQuantities[room.id] ?? 0) > 0)
          .map((room) => ({
            offeringId: room.id,
            quantity: roomQuantities[room.id] ?? 0,
            minGuests: room.minGuests,
            maxGuests: room.maxGuests,
            maxAdults: room.maxAdults ?? room.maxGuests,
            maxChildren: room.maxChildren ?? room.maxGuests,
          })),
        adults,
        children,
      }),
    [adults, children, roomQuantities, rooms],
  );

  const lines = useMemo<StayGuestCartLineInput[]>(() => {
    if (detail === null) return [];
    const next: StayGuestCartLineInput[] = [];
    for (const room of rooms) {
      const quantity = roomQuantities[room.id] ?? 0;
      if (quantity < 1) continue;
      const allocations = roomAllocationPlan?.[room.id] ?? null;
      if (allocations !== null && allocations.length === quantity) {
        next.push({
          kind: "room",
          offeringId: room.id,
          checkIn,
          checkOut,
          quantity,
          allocations,
        });
      }
    }
    for (const place of places) {
      for (const placeWindowId of placeSelections[place.id] ?? []) {
        next.push({
          kind: "place",
          offeringId: place.id,
          placeWindowId,
          ...(place.inventoryBasis === "exclusive_units" ? { units: 1 } : {}),
          guests: adults + children,
          adults,
          children,
        });
      }
    }
    return next;
  }, [
    adults,
    checkIn,
    checkOut,
    children,
    detail,
    placeSelections,
    places,
    roomAllocationPlan,
    roomQuantities,
    rooms,
  ]);

  const selectionCount = lines.reduce(
    (sum: number, line: StayGuestCartLineInput) =>
      sum + (line.kind === "room" ? line.quantity : 1),
    0,
  );
  const mode = detail === null ? "instant" : stayCheckoutMode(detail, lines);

  if (state === "loading") {
    return (
      <View style={[styles.state, surface.card]}>
        <ActivityIndicator color={palette.accent} />
        <Text style={[styles.body, { color: palette.secondaryText }]}>
          Loading Rooms and Places…
        </Text>
      </View>
    );
  }
  if (state === "error") {
    return (
      <View style={[styles.state, surface.card]}>
        <Text style={[styles.heading, { color: palette.primaryText }]}>
          This Stay could not load
        </Text>
        <Text style={[styles.body, { color: palette.secondaryText }]}>
          Try again in a moment.
        </Text>
        {onRetry ? (
          <ActionButton label="Try again" palette={palette} onPress={onRetry} />
        ) : null}
      </View>
    );
  }
  if (state === "unavailable" || detail === null) {
    return (
      <View style={[styles.state, surface.card]}>
        <Text style={[styles.heading, { color: palette.primaryText }]}>
          Reservations are not open yet
        </Text>
        <Text style={[styles.body, { color: palette.secondaryText }]}>
          This Stay is not taking Room or Place reservations right now.
        </Text>
      </View>
    );
  }

  if (quote !== null) {
    return (
      <View style={[styles.checkout, surface.card]}>
        <Text style={[styles.label, { color: palette.tertiaryText }]}>
          EXACT TOTAL · {quote.currencyCode}
        </Text>
        <Text style={[styles.total, { color: palette.primaryText }]}>
          {formatStayMoney(quote.totalMinor, quote.currencyCode)}
        </Text>
        <MoneyRow
          label="Rooms and Places"
          amount={quote.sourceSubtotalMinor}
          currency={quote.currencyCode}
          palette={palette}
        />
        <MoneyRow
          label="Fees"
          amount={quote.feeTotalMinor}
          currency={quote.currencyCode}
          palette={palette}
        />
        <MoneyRow
          label="Taxes"
          amount={quote.taxTotalMinor}
          currency={quote.currencyCode}
          palette={palette}
        />
        <Text style={[styles.body, { color: palette.secondaryText }]}>
          {checkoutContext === "staff"
            ? staffPaymentMethod === "link"
              ? "This reservation will hold inventory for 24 hours while the guest pays through the secure Mingla link."
              : "This reservation will be confirmed now. Payment is handled by the property, outside Mingla."
            : quote.mode === "request"
            ? "This is a Request reservation. You will not be charged unless the Stay approves it."
            : `This price is held until ${new Date(quote.expiresAt).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}.`}
        </Text>
        {errorMessage ? (
          <Text accessibilityRole="alert" style={styles.errorText}>
            {errorMessage}
          </Text>
        ) : null}
        <ActionButton
          label={
            submitting
              ? "Confirming…"
              : checkoutContext === "staff"
                ? "Confirm reservation"
              : quote.mode === "request"
                ? "Send request"
                : "Confirm and pay"
          }
          palette={palette}
          disabled={submitting || onConfirmQuote === undefined}
          onPress={() => {
            void onConfirmQuote?.();
          }}
        />
        {onEditQuote ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Edit Stay selections"
            disabled={submitting}
            onPress={onEditQuote}
            style={styles.editButton}
          >
            <Text style={[styles.editText, { color: palette.accent }]}>
              Edit selections
            </Text>
          </Pressable>
        ) : null}
      </View>
    );
  }

  const visibleOfferings = activeKind === "room" ? shownRooms : places;
  // #4691 — the room search. Guests: only with 4 or more room types (D5), and
  // they never see room names. Staff: always, over room types AND named rooms.
  const isStaff = checkoutContext === "staff";
  const party = adults + children;
  const roomSearchOn =
    activeKind === "room" && rooms.length > 0 && (isStaff || showGuestRoomSearch(rooms.length));
  const searching = roomSearchOn && roomSearchTokens(roomQuery).length > 0;
  const searchedRooms: PublicStayOffering[] = searching
    ? filterGuestRooms(shownRooms, roomQuery)
    : shownRooms;
  const staffUnits: StayRoomSearchUnit[] | null = isStaff
    ? (staffRoomSearch?.units ?? null)
    : null;
  const roomIds = new Set(rooms.map((room) => room.id));
  const unitHits: StayRoomSearchUnit[] =
    searching && staffUnits !== null
      ? rankRoomMatches(
          staffUnits.filter((unit) => roomIds.has(unit.offeringId)),
          roomQuery,
          (unit: StayRoomSearchUnit) => stayRoomDisplayName(unit.name),
        ).slice(0, 12)
      : [];
  // Guests: rooms that hold fewer guests than the party go under a divider.
  const partySplit: { fit: PublicStayOffering[]; tooSmall: PublicStayOffering[] } =
    !isStaff && roomSearchOn
      ? splitRoomsByParty(searchedRooms, party)
      : { fit: searchedRooms, tooSmall: [] };
  const searchHidEverything =
    searching && searchedRooms.length === 0 && unitHits.length === 0 && shownRooms.length > 0;
  const pickedUnitId = isStaff ? (staffRoomSearch?.pickedUnitId ?? null) : null;
  const pickedUnit: StayRoomSearchUnit | null =
    pickedUnitId === null || staffUnits === null
      ? null
      : (staffUnits.find((unit) => unit.unitId === pickedUnitId) ?? null);
  const suggestions: string[] =
    roomSearchOn && !isStaff ? guestRoomSuggestions(rooms) : [];
  // Issue #1563 — rooms EXIST but the chosen band holds none of them. This is a
  // distinct state from "this Stay has no Rooms", and it must never be allowed
  // to borrow that copy: telling a guest no Rooms are available when eleven are
  // sitting one tap away is a lie the filter told.
  const priceFilterHidEverything =
    activeKind === "room" &&
    priceControl !== null &&
    priceBandId !== STAY_PRICE_BAND_ANY &&
    shownRooms.length === 0 &&
    rooms.length > 0;

  // SPEC §4.4.6 — the server applies
  //   LEAST(booking_horizon_days, COALESCE(offering.max_advance_days, …))
  // and its min-notice check PER OFFERING, while `stay_room_dates_must_match`
  // forces every room line in one cart onto the SAME dates. So the control has
  // to clamp to the TIGHTEST constraint across the selection — the MIN advance
  // window and the MAX notice — or it would offer a date the server rejects.
  const selectedRooms = rooms.filter(
    (room) => (roomQuantities[room.id] ?? 0) > 0,
  );
  const selectedMaxAdvanceDays = selectedRooms.reduce<number | null>(
    (tightest, room) =>
      room.maxAdvanceDays === null
        ? tightest
        : tightest === null
          ? room.maxAdvanceDays
          : Math.min(tightest, room.maxAdvanceDays),
    null,
  );
  const selectedMinNoticeMinutes = selectedRooms.reduce(
    (widest, room) => Math.max(widest, room.minNoticeMinutes),
    0,
  );
  const bounds = stayDateBounds({
    timezone: detail.timezone,
    checkInTime: detail.checkInTime,
    bookingHorizonDays: detail.bookingHorizonDays,
    maxAdvanceDays: selectedMaxAdvanceDays,
    minNoticeMinutes: selectedMinNoticeMinutes,
    checkIn,
    checkOut,
  });

  // `isValidStayDateRange` stays as the last-resort ordering guard (it is also
  // called by validateStayGuestCart); the richer bounds message sits alongside
  // it, never in place of it.
  const dateError =
    !isValidStayDateRange(checkIn, checkOut)
      ? (stayDateErrorMessage(bounds.error, bounds) ??
        "Check-out must be after check-in.")
      : stayDateErrorMessage(bounds.error, bounds);
  const hasSelectedRoom = rooms.some(
    (room) => (roomQuantities[room.id] ?? 0) > 0,
  );
  const roomAllocationError = hasSelectedRoom && roomAllocationPlan === null
    ? "Guest counts must fit each selected Room."
    : null;

  const submit = (): void => {
    const cartError =
      dateError ??
      roomAllocationError ??
      validateStayGuestCart({ detail, lines });
    const cleanName = name.trim();
    const cleanEmail = email.trim();
    const cleanPhone = phone.trim();
    if (cartError !== null) {
      setValidationError(cartError);
      return;
    }
    if (phoneRawValue.trim().length > 0 && cleanPhone.length === 0) {
      setPhoneErrorRevealed(true);
      setValidationError("Select a country and enter a valid phone number.");
      return;
    }
    if (
      renderPhoneField === undefined &&
      cleanPhone.length > 0 &&
      !/^\+[1-9][0-9]{7,14}$/.test(cleanPhone)
    ) {
      setValidationError(
        "Enter the phone in international format, including + and country code.",
      );
      return;
    }
    if (cleanName.length < 1 || (cleanEmail.length < 3 && cleanPhone.length < 3)) {
      setValidationError("Add your name and an email address or phone number.");
      return;
    }
    setValidationError(null);
    onAnalytics?.("stay_checkout_started", {
      venue_id: detail.venueId,
      line_count: lines.length,
      selection_count: selectionCount,
      mode,
    });
    void onSubmit({
      lines,
      guest: {
        name: cleanName,
        ...(cleanEmail ? { email: cleanEmail } : {}),
        ...(cleanPhone ? { phone: cleanPhone } : {}),
        ...(cleanPhone && phoneCountryIso ? { phoneCountryIso } : {}),
      },
    });
  };

  const renderOffering = (offering: PublicStayOffering): BrandRenderingReactElement => (
    <OfferingCard
      key={offering.id}
      offering={offering}
      palette={palette}
      surface={surface}
      quantity={roomQuantities[offering.id] ?? 0}
      selectedWindowIds={placeSelections[offering.id] ?? []}
      onQuantityChange={(quantity) => {
        setRoomQuantities((current: Record<string, number>) => ({
          ...current,
          [offering.id]: quantity,
        }));
        // #4691 — no room of this type left in the cart: let the held room go.
        if (quantity === 0 && pickedUnit !== null && pickedUnit.offeringId === offering.id) {
          staffRoomSearch?.onPickUnit(null);
        }
        onAnalytics?.("stay_cart_changed", {
          offering_id: offering.id,
          kind: "room",
          quantity,
        });
      }}
      onWindowSelect={(windowId) => {
        const selected =
          (placeSelections[offering.id] ?? []).includes(windowId);
        setPlaceSelections((current: Record<string, string[]>) => ({
          ...current,
          [offering.id]: selected
            ? (current[offering.id] ?? []).filter(
                (id: string) => id !== windowId,
              )
            : [...(current[offering.id] ?? []), windowId],
        }));
        onAnalytics?.("stay_cart_changed", {
          offering_id: offering.id,
          kind: "place",
          selected: !selected,
        });
      }}
      onViewed={() =>
        onAnalytics?.("stay_offering_viewed", {
          offering_id: offering.id,
          kind: offering.kind,
        })}
    />
  );

  return (
    <View style={styles.host}>
      <View style={styles.searchCard}>
        <Text style={[styles.label, { color: palette.tertiaryText }]}>
          YOUR STAY
        </Text>
        <Text style={[styles.body, { color: palette.secondaryText }]}>
          Check-in {detail.checkInTime.slice(0, 5)} · Check-out{" "}
          {detail.checkOutTime.slice(0, 5)}
        </Text>
        {detail.houseRules ? (
          <Text style={[styles.meta, { color: palette.tertiaryText }]}>
            House rules: {detail.houseRules}
          </Text>
        ) : null}
        <StayDateStrip
          value={range}
          bounds={bounds}
          palette={palette}
          disabled={submitting}
          onChange={(next, field) => {
            setEditedRange(next);
            onAnalytics?.("stay_search_changed", { field });
          }}
        />
        <StayDateRangeField
          value={range}
          bounds={bounds}
          palette={palette}
          disabled={submitting}
          errorText={dateError}
          renderCalendar={renderStayCalendar}
          timeZone={detail.timezone}
          onChange={(next, field) => {
            setEditedRange(next);
            onAnalytics?.("stay_search_changed", { field });
          }}
        />
        <View style={styles.inputRow}>
          <Counter
            label="Adults"
            value={adults}
            minimum={1}
            maximum={20}
            palette={palette}
            onChange={setAdults}
          />
          <Counter
            label="Children"
            value={children}
            minimum={0}
            maximum={20}
            palette={palette}
            onChange={setChildren}
          />
        </View>
        <Text style={[styles.meta, { color: palette.tertiaryText }]}>
          Guest totals are distributed once across all selected Rooms and
          applied to each selected Place.
        </Text>
        {/* The range error now renders inside StayDateRangeField, directly under
            the control that caused it — one message, not two. */}
      </View>

      {/* issue #4420 wave 2 (§3.1.6) — Rooms / Places is the shared glass
          pill at the small size; the chosen kind is ink. */}
      <GlassTabs
        items={[
          { key: "room" as const, label: "Rooms" },
          { key: "place" as const, label: "Places" },
        ]}
        activeKey={activeKind}
        onSelect={setActiveKind}
        palette={palette}
        theme={theme}
        size="sm"
        listLabel="Rooms and Places"
        style={styles.kindTabs}
      />

      {roomSearchOn ? (
        <RoomSearchBox
          value={roomQuery}
          onChange={setRoomQuery}
          placeholder={isStaff ? "Room type or room number" : "Search rooms: lagoon view, king bed…"}
          label={isStaff ? "Find a room type or room" : "Search rooms"}
          palette={palette}
          suggestions={suggestions}
          onSuggestion={(word) => {
            const next = normalizeRoomSearch(roomQuery) === word ? "" : word;
            setRoomQuery(next);
            onAnalytics?.("stay_search_changed", { field: "room_search" });
          }}
          countLine={
            isStaff
              ? searching
                ? `${searchedRooms.length + unitHits.length} ${searchedRooms.length + unitHits.length === 1 ? "match" : "matches"}`
                : staffUnits !== null && staffUnits.length > 0
                  ? `${rooms.length} ${rooms.length === 1 ? "room type" : "room types"} · ${staffUnits.length} ${staffUnits.length === 1 ? "room" : "rooms"}`
                  : `${rooms.length} ${rooms.length === 1 ? "room type" : "room types"}`
              : searching
                ? `${searchedRooms.length} of ${rooms.length} room types match`
                : `${rooms.length} room types for your dates`
          }
        />
      ) : null}

      {isStaff && pickedUnit !== null ? (
        <View style={[styles.okBox, { borderColor: palette.panelBorder }]}>
          <Text style={[styles.body, { color: palette.primaryText }]}>
            {stayRoomDisplayName(pickedUnit.name)} will be held for this guest for{" "}
            {shortStayDate(checkIn)} to {shortStayDate(checkOut)}.
          </Text>
        </View>
      ) : null}

      {activeKind === "room" && priceControl !== null ? (
        <RoomPriceFilter
          control={priceControl}
          selectedBandId={priceBandId}
          sort={priceSort}
          shownCount={shownRooms.length}
          palette={palette}
          theme={theme}
          onSelectBand={(bandId) => {
            setPriceBandId(bandId);
            onAnalytics?.("stay_search_changed", {
              field: "price_band",
              band: bandId,
            });
          }}
          onToggleSort={() => {
            const next: StayPriceSort =
              priceSort === "low_high" ? "high_low" : "low_high";
            setPriceSort(next);
            onAnalytics?.("stay_search_changed", {
              field: "price_sort",
              sort: next,
            });
          }}
        />
      ) : null}

      {priceFilterHidEverything && priceControl !== null ? (
        <View style={[styles.state, surface.card]}>
          <Text style={[styles.heading, { color: palette.primaryText }]}>
            No Rooms in that price range
          </Text>
          <Text style={[styles.body, { color: palette.secondaryText }]}>
            {stayPriceEmptyStateLine(priceControl)}
          </Text>
          <ActionButton
            label={`Show all ${stayRoomCountLine(rooms.length, rooms.length)}`}
            palette={palette}
            onPress={() => {
              setPriceBandId(STAY_PRICE_BAND_ANY);
              onAnalytics?.("stay_search_changed", {
                field: "price_band",
                band: STAY_PRICE_BAND_ANY,
              });
            }}
          />
        </View>
      ) : searchHidEverything ? (
        <View style={[styles.state, surface.card]}>
          <Text style={[styles.heading, { color: palette.primaryText }]}>
            {isStaff
              ? `No room type or room matches "${roomQuery.trim()}"`
              : `No room here mentions "${roomQuery.trim()}"`}
          </Text>
          <Text style={[styles.body, { color: palette.secondaryText }]}>
            {isStaff
              ? "Clear the search to see every room type."
              : `${rooms.length} room types are open for your dates.`}
          </Text>
          <ActionButton
            label="See all rooms"
            palette={palette}
            onPress={() => setRoomQuery("")}
          />
        </View>
      ) : visibleOfferings.length === 0 ? (
        <View style={[styles.state, surface.card]}>
          <Text style={[styles.body, { color: palette.secondaryText }]}>
            No {activeKind === "room" ? "Rooms" : "Places"} are available yet.
          </Text>
        </View>
      ) : (
        <>
          {unitHits.length > 0 ? (
            <StaffRoomHits
              units={unitHits}
              pickedUnitId={pickedUnitId}
              palette={palette}
              onPick={(unit) => {
                if (!unit.free) return;
                staffRoomSearch?.onPickUnit(unit);
                setRoomQuantities((current: Record<string, number>) => ({
                  ...current,
                  [unit.offeringId]: Math.max(1, current[unit.offeringId] ?? 0),
                }));
              }}
            />
          ) : null}
          {isStaff && searching && unitHits.length > 0 && searchedRooms.length > 0 ? (
            <Text style={[styles.label, { color: palette.tertiaryText }]}>ROOM TYPES</Text>
          ) : null}
          {(activeKind === "room" ? partySplit.fit : visibleOfferings).map((offering: PublicStayOffering) => renderOffering(offering))}
          {activeKind === "room" && partySplit.tooSmall.length > 0 ? (
            <>
              <Text style={[styles.label, { color: palette.tertiaryText }]}>
                TOO SMALL FOR {party} GUESTS
              </Text>
              {partySplit.tooSmall.map((offering: PublicStayOffering) => renderOffering(offering))}
            </>
          ) : null}
        </>
      )}

      {selectionCount > 0 ? (
        <View style={[styles.checkout, surface.card]}>
          <Text style={[styles.heading, { color: palette.primaryText }]}>
            {selectionCount} {selectionCount === 1 ? "selection" : "selections"}
          </Text>
          <Text style={[styles.body, { color: palette.secondaryText }]}>
            {checkoutContext === "staff"
              ? staffPaymentMethod === "link"
                ? "Mingla will confirm current inventory and show the exact total before creating a secure guest payment link."
                : "Mingla will confirm current inventory and show the exact reservation total. The property handles payment."
              : mode === "request"
              ? "This cart includes a Request item. Nothing is charged until the Stay approves it."
              : "Mingla will confirm current inventory and show the exact all-in total before payment."}
          </Text>
          <Field
            label="Guest name"
            value={name}
            onChange={setName}
            palette={palette}
            placeholder="Your name"
          />
          <Field
            label="Email"
            value={email}
            onChange={setEmail}
            palette={palette}
            placeholder="you@example.com"
          />
          {renderPhoneField ? renderPhoneField({
            label: "Phone (optional if email is provided)",
            testID: "issue-1857-stay-phone",
            rawValue: phoneRawValue,
            countryCode: phoneCountryIso,
            onChangeRawValue: (raw, resolvedE164) => {
              setPhoneRawValue(raw);
              setPhone(resolvedE164 ?? "");
              const nowValid = raw.trim().length === 0 || resolvedE164 !== null;
              if (nowValid) setPhoneErrorRevealed(false);
              if (nowValid && validationError === "Select a country and enter a valid phone number.") {
                setValidationError(null);
              }
            },
            onChangeCountry: (iso, resolvedE164) => {
              setPhoneCountryIso(iso);
              setPhone(resolvedE164 ?? "");
              if (phoneRawValue.trim().length === 0 || resolvedE164 !== null) {
                setPhoneErrorRevealed(false);
              }
            },
            onBlur: () => {
              setPhoneErrorRevealed(
                phoneRawValue.trim().length > 0 && phone.trim().length === 0,
              );
            },
            invalid:
              phoneErrorRevealed &&
              phoneRawValue.trim().length > 0 &&
              phone.trim().length === 0,
            disabled: submitting,
          }) : (
            <Field
              label="Phone (optional if email is provided)"
              value={phone}
              onChange={setPhone}
              palette={palette}
              placeholder="+15550000000"
            />
          )}
          {validationError ?? roomAllocationError ?? errorMessage ? (
            <Text accessibilityRole="alert" style={styles.errorText}>
              {validationError ?? roomAllocationError ?? errorMessage}
            </Text>
          ) : null}
          <ActionButton
            label={
              submitting
                ? "Checking availability…"
                : checkoutContext === "staff"
                  ? "Review reservation"
                : mode === "request"
                  ? "Review request"
                  : "Review and reserve"
            }
            palette={palette}
            onPress={submit}
            disabled={submitting}
          />
        </View>
      ) : null}
    </View>
  );
}

/**
 * Issue #1563 — the price control. Bands, a live count, and an order.
 *
 * The QUALIFIER is not decoration and not a footnote: `control.qualifier` is
 * the SAME sentence `venueStayRateQualifier` gives the answer bar, and it sits
 * in this block because a band boundary is a price claim. Without it "Under
 * $300" reads as a promise about what the guest will pay, and the base rate is
 * not all-in — fees and taxes only resolve at quote. It also reads itself from
 * the data, so a Stay that has marked its fees `included` says so here too.
 *
 * No icons. The sort affordance is a text chevron rather than a lucide import,
 * because this module is reached from the eager `__common` web chunk and every
 * eager icon is measured against the ORCH-1083 budget.
 */
function RoomPriceFilter({
  control,
  selectedBandId,
  sort,
  shownCount,
  palette,
  theme,
  onSelectBand,
  onToggleSort,
}: {
  control: StayRoomPriceControl;
  selectedBandId: string;
  sort: StayPriceSort;
  shownCount: number;
  palette: ThemePalette;
  theme: ResolvedTheme;
  onSelectBand: (bandId: string) => void;
  onToggleSort: () => void;
}): BrandRenderingReactElement {
  const sortLabel =
    sort === "low_high" ? "Price: low to high" : "Price: high to low";
  return (
    <View style={styles.priceFilter}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.bandRow}
      >
        {control.bands.map((band) => {
          const selected = band.id === selectedBandId;
          return (
            <Pressable
              key={band.id}
              accessibilityRole="button"
              accessibilityLabel={`${band.label}, ${stayRoomCountLine(band.count, control.offeringCount)}`}
              accessibilityState={{ selected }}
              onPress={() => onSelectBand(band.id)}
              style={[
                styles.band,
                {
                  borderColor: selected ? accentEdgeOnFill(palette) : palette.panelBorder,
                  ...(selected ? accentFill(palette) : { backgroundColor: palette.card }),
                },
              ]}
            >
              <Text
                style={[
                  styles.bandText,
                  {
                    color: selected ? palette.accentText : palette.primaryText,
                    ...themeBoldFace(theme),
                  },
                ]}
              >
                {band.label}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>
      <View style={styles.bandMeta}>
        <Text style={[styles.meta, { color: palette.secondaryText }]}>
          {stayRoomCountLine(shownCount, control.offeringCount)}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Sort rooms. Currently ${sortLabel}. Tap to reverse.`}
          onPress={onToggleSort}
          style={styles.sortButton}
        >
          <Text style={[styles.sortText, { color: palette.accent }]}>
            {sortLabel} {sort === "low_high" ? "↓" : "↑"}
          </Text>
        </Pressable>
      </View>
      <Text style={[styles.meta, { color: palette.tertiaryText }]}>
        Bands use each Room's rate {control.qualifier}.
      </Text>
    </View>
  );
}

/** "12 Dec" from a venue-local "YYYY-MM-DD" (noon, so no timezone can shift the day). */
function shortStayDate(date: string): string {
  const parsed = new Date(`${date}T12:00:00`);
  if (Number.isNaN(parsed.getTime())) return date;
  return parsed.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

/**
 * #4691 — the room search box (no icon: this module's icon budget, see
 * RoomPriceFilter), its suggestion chips (guests) and the live count.
 */
function RoomSearchBox({
  value,
  onChange,
  placeholder,
  label,
  palette,
  suggestions,
  onSuggestion,
  countLine,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  label: string;
  palette: ThemePalette;
  suggestions: string[];
  onSuggestion: (word: string) => void;
  countLine: string;
}): BrandRenderingReactElement {
  const current = normalizeRoomSearch(value);
  return (
    <View style={styles.roomSearch}>
      <View
        style={[
          styles.roomSearchField,
          { borderColor: palette.panelBorder, backgroundColor: palette.card },
        ]}
      >
        <TextInput
          value={value}
          onChangeText={onChange}
          placeholder={placeholder}
          placeholderTextColor={palette.tertiaryText}
          accessibilityLabel={label}
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="search"
          style={[styles.roomSearchInput, { color: palette.primaryText }]}
        />
        {value.length > 0 ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Clear search"
            onPress={() => onChange("")}
            hitSlop={8}
            style={styles.roomSearchClear}
          >
            <Text style={[styles.roomSearchClearText, { color: palette.secondaryText }]}>×</Text>
          </Pressable>
        ) : null}
      </View>
      {suggestions.length > 0 ? (
        <View style={styles.suggestionRow}>
          {suggestions.map((word) => {
            const selected = current === word;
            return (
              <Pressable
                key={word}
                accessibilityRole="button"
                accessibilityLabel={`Search for ${word}`}
                accessibilityState={{ selected }}
                onPress={() => onSuggestion(word)}
                style={[
                  styles.suggestion,
                  {
                    borderColor: selected ? accentEdgeOnFill(palette) : palette.panelBorder,
                    ...(selected ? accentFill(palette) : { backgroundColor: palette.card }),
                  },
                ]}
              >
                <Text style={[styles.suggestionText, { color: selected ? palette.accentText : palette.primaryText }]}>
                  {word}
                </Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}
      <Text style={[styles.meta, { color: palette.secondaryText }]}>{countLine}</Text>
    </View>
  );
}

/**
 * #4691 (staff only) — the named rooms that match: Free rooms can be picked
 * (the reservation holds that room); a room that is not free says why.
 */
function StaffRoomHits({
  units,
  pickedUnitId,
  palette,
  onPick,
}: {
  units: StayRoomSearchUnit[];
  pickedUnitId: string | null;
  palette: ThemePalette;
  onPick: (unit: StayRoomSearchUnit) => void;
}): BrandRenderingReactElement {
  return (
    <View style={styles.roomHits}>
      <Text style={[styles.label, { color: palette.tertiaryText }]}>ROOMS</Text>
      {units.map((unit) => {
        const room = stayRoomDisplayName(unit.name);
        const picked = unit.unitId === pickedUnitId;
        return (
          <Pressable
            key={unit.unitId}
            accessibilityRole="button"
            accessibilityLabel={unit.free ? `Hold ${room}, ${unit.offeringName}` : stayRoomBusyLine(unit)}
            accessibilityState={{ disabled: !unit.free, selected: picked }}
            disabled={!unit.free}
            onPress={() => onPick(unit)}
            style={[
              styles.roomHit,
              {
                borderColor: picked ? accentEdgeOnFill(palette) : palette.panelBorder,
                backgroundColor: picked ? palette.accentWash : palette.card,
              },
              !unit.free && styles.disabled,
            ]}
          >
            <View style={styles.flex}>
              <Text style={[styles.roomHitTitle, { color: palette.primaryText }]}>
                {room}
                <Text style={[styles.meta, { color: palette.tertiaryText }]}> · {unit.offeringName}</Text>
              </Text>
              {!unit.free ? (
                <Text style={[styles.meta, { color: palette.secondaryText }]}>{stayRoomBusyLine(unit)}</Text>
              ) : picked ? (
                <Text style={[styles.meta, { color: palette.secondaryText }]}>Held for this guest</Text>
              ) : null}
            </View>
            <View
              style={[
                styles.roomHitPill,
                { borderColor: palette.panelBorder },
              ]}
            >
              <Text style={[styles.roomHitPillText, { color: palette.primaryText }]}>
                {unit.free ? "Free" : "Not free"}
              </Text>
            </View>
          </Pressable>
        );
      })}
    </View>
  );
}

function MoneyRow({
  label,
  amount,
  currency,
  palette,
}: {
  label: string;
  amount: string;
  currency: string;
  palette: ThemePalette;
}): BrandRenderingReactElement {
  return (
    <View style={styles.moneyRow}>
      <Text style={[styles.body, { color: palette.secondaryText }]}>{label}</Text>
      <Text style={[styles.body, { color: palette.primaryText }]}>
        {formatStayMoney(amount, currency)}
      </Text>
    </View>
  );
}

function OfferingCard({
  offering,
  palette,
  surface,
  quantity,
  selectedWindowIds,
  onQuantityChange,
  onWindowSelect,
  onViewed,
}: {
  offering: PublicStayOffering;
  palette: ThemePalette;
  surface: Surface;
  quantity: number;
  selectedWindowIds: string[];
  onQuantityChange: (quantity: number) => void;
  onWindowSelect: (windowId: string) => void;
  onViewed: () => void;
}): BrandRenderingReactElement {
  const cover = offering.media.find((media) => media.isCover) ?? offering.media[0];
  const gallery = offering.media.filter((media) => media.url !== cover?.url);
  return (
    <View
      style={[styles.offering, surface.card]}
      onLayout={onViewed}
      accessible
      accessibilityLabel={`${offering.kind === "room" ? "Room" : "Place"}: ${offering.name}`}
    >
      {cover ? (
        <OfferingRoutedImage
          source={{ uri: cover.url }}
          style={styles.cover}
          accessibilityLabel={cover.altText ?? offering.name}
        />
      ) : null}
      {gallery.length > 0 ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.galleryStrip}
        >
          {gallery.map((media) => (
            <OfferingRoutedImage
              key={`${media.url}:${media.sortOrder}`}
              source={{ uri: media.url }}
              style={styles.galleryImage}
              accessibilityLabel={media.altText ?? offering.name}
            />
          ))}
        </ScrollView>
      ) : null}
      <View style={styles.offeringBody}>
        <View style={styles.titleRow}>
          <View style={styles.flex}>
            <Text style={[styles.heading, { color: palette.primaryText }]}>
              {offering.name}
            </Text>
            {offering.summary ? (
              <Text style={[styles.body, { color: palette.secondaryText }]}>
                {offering.summary}
              </Text>
            ) : null}
            {offering.description ? (
              <Text style={[styles.body, { color: palette.secondaryText }]}>
                {offering.description}
              </Text>
            ) : null}
          </View>
          <Text style={[styles.price, { color: palette.primaryText }]}>
            {formatStayMoney(
              offering.price.amountMinor,
              offering.price.currencyCode,
            )}
            {"\n"}
            <Text style={[styles.priceUnit, { color: palette.tertiaryText }]}>
              {labelForPricingUnit(offering.price.pricingUnit)}
            </Text>
          </Text>
        </View>
        <Text style={[styles.meta, { color: palette.tertiaryText }]}>
          {offering.confirmationMode === "instant" ? "Instant" : "Request"}
          {" · "}
          {offering.minGuests}–{offering.maxGuests} guests
          {offering.accessScope === "overnight_guests_only"
            ? " · Overnight guests only"
            : ""}
        </Text>
        {offering.amenities.length > 0 ? (
          <Text style={[styles.body, { color: palette.secondaryText }]}>
            {offering.amenities.slice(0, 5).join(" · ")}
          </Text>
        ) : null}
        {offering.accessibilityFeatures.length > 0 ? (
          <Text style={[styles.body, { color: palette.secondaryText }]}>
            Accessibility: {offering.accessibilityFeatures.join(" · ")}
          </Text>
        ) : null}
        {offering.safetyRules.length > 0 ? (
          <Text style={[styles.body, { color: palette.secondaryText }]}>
            Safety: {offering.safetyRules.join(" · ")}
          </Text>
        ) : null}
        {offering.fees.length > 0 ? (
          <Text style={[styles.meta, { color: palette.tertiaryText }]}>
            Fees shown before confirmation:{" "}
            {offering.fees
              .map((fee) =>
                `${fee.label} (${fee.displayMode === "included" ? "included" : "separate"})`
              )
              .join(", ")}
          </Text>
        ) : null}
        {offering.kind === "room" ? (
          <Counter
            label="Rooms"
            value={quantity}
            minimum={0}
            maximum={Math.min(offering.quantity ?? 10, 10)}
            palette={palette}
            onChange={onQuantityChange}
          />
        ) : (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.windows}
          >
            {offering.placeWindows.slice(0, 20).map((window) => {
              const selected = selectedWindowIds.includes(window.id);
              return (
                <Pressable
                  key={window.id}
                  accessibilityRole="button"
                  accessibilityLabel={`Reserve ${offering.name} ${new Date(window.startsAt).toLocaleString()}`}
                  accessibilityState={{ selected }}
                  onPress={() => onWindowSelect(window.id)}
                  style={[
                    styles.window,
                    {
                      ...(selected
                        ? accentOutline(palette, {
                            background: palette.accentWash,
                            opaqueBackground: opaqueAccentWashColor(palette),
                          })
                        : { borderColor: palette.panelBorder, backgroundColor: palette.card }),
                    },
                  ]}
                >
                  <Text style={[styles.windowText, { color: palette.primaryText }]}>
                    {new Date(window.startsAt).toLocaleDateString(undefined, {
                      month: "short",
                      day: "numeric",
                    })}
                  </Text>
                  <Text style={[styles.meta, { color: palette.secondaryText }]}>
                    {new Date(window.startsAt).toLocaleTimeString(undefined, {
                      hour: "numeric",
                      minute: "2-digit",
                    })}
                  </Text>
                  {window.priceOverrideMinor !== null ? (
                    <Text style={[styles.meta, { color: palette.primaryText }]}>
                      {formatStayMoney(
                        window.priceOverrideMinor,
                        window.currencyCode ?? offering.price.currencyCode,
                      )}
                    </Text>
                  ) : null}
                </Pressable>
              );
            })}
          </ScrollView>
        )}
        <Text style={[styles.policy, { color: palette.tertiaryText }]}>
          {offering.policy.cancellationPolicy}
        </Text>
        {offering.policy.requestTerms ? (
          <Text style={[styles.policy, { color: palette.tertiaryText }]}>
            Request terms: {offering.policy.requestTerms}
          </Text>
        ) : null}
        {offering.policy.houseRules ? (
          <Text style={[styles.policy, { color: palette.tertiaryText }]}>
            House rules: {offering.policy.houseRules}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

function Counter({
  label,
  value,
  minimum,
  maximum,
  palette,
  onChange,
}: {
  label: string;
  value: number;
  minimum: number;
  maximum: number;
  palette: ThemePalette;
  onChange: (value: number) => void;
}): BrandRenderingReactElement {
  return (
    <View style={styles.counter}>
      <Text style={[styles.fieldLabel, { color: palette.tertiaryText }]}>
        {label}
      </Text>
      <View style={styles.counterRow}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Decrease ${label}`}
          disabled={value <= minimum}
          onPress={() => onChange(Math.max(minimum, value - 1))}
          style={[styles.counterButton, { borderColor: palette.panelBorder }]}
        >
          <Text style={[styles.counterButtonText, { color: palette.primaryText }]}>
            −
          </Text>
        </Pressable>
        <Text
          accessibilityLabel={`${label}: ${value}`}
          style={[styles.counterValue, { color: palette.primaryText }]}
        >
          {value}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Increase ${label}`}
          disabled={value >= maximum}
          onPress={() => onChange(Math.min(maximum, value + 1))}
          style={[styles.counterButton, { borderColor: palette.panelBorder }]}
        >
          <Text style={[styles.counterButtonText, { color: palette.primaryText }]}>
            +
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

function Field({
  label,
  value,
  onChange,
  palette,
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  palette: ThemePalette;
  placeholder?: string;
}): BrandRenderingReactElement {
  return (
    <View style={styles.field}>
      <Text style={[styles.fieldLabel, { color: palette.tertiaryText }]}>
        {label}
      </Text>
      <TextInput
        value={value}
        onChangeText={onChange}
        placeholder={placeholder}
        placeholderTextColor={palette.tertiaryText}
        accessibilityLabel={label}
        autoCapitalize="none"
        style={[
          styles.textInput,
          {
            color: palette.primaryText,
            borderColor: palette.panelBorder,
            backgroundColor: palette.card,
          },
        ]}
      />
    </View>
  );
}

function ActionButton({
  label,
  palette,
  onPress,
  disabled = false,
}: {
  label: string;
  palette: ThemePalette;
  onPress: () => void;
  disabled?: boolean;
}): BrandRenderingReactElement {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={[
        styles.action,
        accentFill(palette),
        disabled && styles.disabled,
      ]}
    >
      <Text style={[styles.actionText, { color: palette.accentText }]}>
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  host: { gap: 18 },
  state: { minHeight: 140, padding: 20, gap: 10, justifyContent: "center" },
  searchCard: { gap: 14 },
  label: { fontSize: 11, fontWeight: "800", letterSpacing: 1.2 },
  inputRow: { flexDirection: "row", flexWrap: "wrap", gap: 12 },
  field: { flex: 1, minWidth: 140, gap: 6 },
  fieldLabel: { fontSize: 12, fontWeight: "700" },
  textInput: {
    minHeight: 46,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    fontSize: 14,
  },
  counter: { flex: 1, minWidth: 140, gap: 6 },
  counterRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  counterButton: {
    width: 44,
    height: 44,
    borderWidth: 1,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
  },
  counterButtonText: { fontSize: 22, fontWeight: "700" },
  counterValue: { minWidth: 24, textAlign: "center", fontWeight: "800" },
  kindTabs: { alignSelf: "flex-start" },
  // Issue #1563 — the price control. 44pt minimum on every tappable thing
  // (WCAG AA target size), which is why the band chips carry a minHeight rather
  // than relying on padding alone.
  priceFilter: { gap: 8 },
  bandRow: { gap: 8, paddingRight: 8 },
  band: {
    minHeight: 44,
    paddingHorizontal: 16,
    borderWidth: 1,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
  },
  bandText: { fontSize: 13, fontWeight: "800" },
  bandMeta: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  sortButton: { minHeight: 44, justifyContent: "center" },
  sortText: { fontSize: 13, fontWeight: "800" },
  offering: { overflow: "hidden" },
  cover: { width: "100%", aspectRatio: 16 / 9, backgroundColor: "#20242c" },
  galleryStrip: { padding: 10, gap: 8 },
  galleryImage: {
    width: 132,
    height: 88,
    borderRadius: 10,
    backgroundColor: "#20242c",
  },
  offeringBody: { padding: 16, gap: 11 },
  titleRow: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  flex: { flex: 1, gap: 5 },
  heading: { fontSize: 18, lineHeight: 24, fontWeight: "800" },
  body: { fontSize: 14, lineHeight: 20 },
  meta: { fontSize: 12, lineHeight: 17 },
  price: { textAlign: "right", fontSize: 15, fontWeight: "800" },
  total: { fontSize: 30, lineHeight: 36, fontWeight: "900" },
  moneyRow: { flexDirection: "row", justifyContent: "space-between", gap: 12 },
  priceUnit: { fontSize: 11, fontWeight: "500" },
  windows: { gap: 8, paddingRight: 8 },
  window: { minWidth: 112, borderWidth: 1, borderRadius: 12, padding: 10, gap: 3 },
  windowText: { fontSize: 13, fontWeight: "800" },
  policy: { fontSize: 11, lineHeight: 16 },
  checkout: { padding: 18, gap: 14 },
  errorText: { color: "#ef4444", fontSize: 13, lineHeight: 18 },
  action: {
    minHeight: 52,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 18,
  },
  actionText: { fontSize: 15, fontWeight: "900" },
  editButton: { minHeight: 44, alignItems: "center", justifyContent: "center" },
  editText: { fontSize: 14, fontWeight: "800" },
  disabled: { opacity: 0.55 },
  // #4691 — the room search.
  roomSearch: { gap: 8 },
  roomSearchField: {
    minHeight: 46,
    borderWidth: 1,
    borderRadius: 12,
    flexDirection: "row",
    alignItems: "center",
    paddingLeft: 12,
  },
  roomSearchInput: { flex: 1, minHeight: 44, fontSize: 16 },
  roomSearchClear: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  roomSearchClearText: { fontSize: 22, fontWeight: "600" },
  suggestionRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  suggestion: {
    minHeight: 44,
    paddingHorizontal: 16,
    borderWidth: 1,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
  },
  suggestionText: { fontSize: 13, fontWeight: "700" },
  roomHits: { gap: 8 },
  roomHit: {
    minHeight: 52,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  roomHitTitle: { fontSize: 15, fontWeight: "700" },
  roomHitPill: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 3 },
  roomHitPillText: { fontSize: 12, fontWeight: "700" },
  okBox: { borderWidth: 1, borderRadius: 12, padding: 12 },
});
