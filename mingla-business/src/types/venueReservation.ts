/**
 * META-ORCH-1148 sub-ORCH 2.0 — venue reservation suite types.
 *
 * The camelCase domain shapes mapped from the snake_case
 * `venue_reservation_settings` table (the only table 2.0's UI reads/writes) +
 * the venue-module nav union. The other six venue_* tables are schema-only
 * seams for 2.1/2.2 and are not modeled here yet.
 */

/**
 * The venue-suite module union (the nav state machine's domain).
 *
 *  - Band A (`overview` / `settings`) — ALWAYS available.
 *  - Band B (`tables` / `availability` / `reservations` / `waitlist`) — gated
 *    SOLELY on `reservations_enabled` (the LOCKED single toggle). Booking
 *    modules render the honest ComingSoon interstitial in 2.0 (no dead tap);
 *    real CRUD is 2.1.
 *
 * Bands C/D (Demand / Guests / Campaigns / Feedback) are intentionally NOT in
 * the union — they cannot be selected, so they cannot dead-tap.
 *
 * ORCH-1186-C — `menu` is a COMMAND-band module (always visible, independent of
 * the reservations toggle): the DISPLAY-ONLY menu builder. It is NOT a booking
 * module (isBookingModule("menu") === false), so the booking-band gating is
 * unchanged (I-PROPOSED-1148-RESERVATION-TOGGLE-GATES-SUITE preserved).
 *
 * Issue #1735 (I-PROPOSED-1735-INSIGHTS-COMMAND-BAND-ADDITIVE) — `insights` is
 * a COMMAND-band module (always visible, independent of the reservations
 * toggle): the combined Insights suite (site check + competitor watch;
 * #1737 adds pricing). NOT a booking module
 * (isBookingModule("insights") === false) — the booking-band gating stays
 * untouched.
 */
export type VenueModule =
  | "overview"
  // #4420 (round-3 item 19) — Mingla Local reviews get their own module
  // instead of a panel at the top of Overview. A UI-only id: no service,
  // query key or server contract reads it.
  | "reviews"
  | "settings"
  | "menu"
  | "insights"
  | "orders"
  | "tables"
  | "availability"
  | "reservations"
  | "waitlist"
  // #4490 — feature-driven modules. Each appears only when its feature is on
  // and its phase has shipped (venueModules.ts `deriveVenueNav`). P1 ships
  // `spaces`; the rest are reserved ids so deep links and the rail are typed.
  | "offers"
  | "spaces"
  | "today"
  | "calendar"
  | "requests"
  | "guestlist"
  | "members"
  | "checkin"
  // #4490 spec 08 O1 — the Till. A rail destination that opens the full-screen
  // Till route (`/venue/[venueId]/till`); inside the shell it is only the
  // launcher a Till-only login lands on.
  | "till"
  // #4490 spec 08 O3 — Kitchen and bar. Opens the full-screen station route
  // (`/venue/[venueId]/station/[station]`); inside the shell it is only the
  // launcher a kitchen-only login lands on.
  | "stations"
  // #4490 spec 08 O5 part B — Close the day. Opens the full-screen close route
  // (`/venue/[venueId]/close`); inside the shell it is only the launcher.
  | "close"
  // #4691 — Rooms (room types and named rooms), first under Offers when the
  // venue sells rooms (`stays` on). Replaces the Stay workspace's Rooms & Places.
  | "rooms";

/** The booking-band modules (gated on the toggle; ComingSoon in 2.0). */
export type VenueBookingModule = Extract<
  VenueModule,
  "tables" | "availability" | "reservations" | "waitlist"
>;

/** No-show fee policy (enforcement is 2.2; 2.0 stores the policy only). */
export type NoShowFeePolicy = "forfeit" | "none";

/**
 * `venue_reservation_settings` row, camelCased. `null` from the hook means no
 * row exists yet → the toggle is OFF (the table default).
 */
export interface VenueReservationSettings {
  brandId: string;
  /**
   * META-ORCH-1255 — one settings row per VENUE (PK moved brand→venue).
   * Optional at the TYPE level only ([TRANSITIONAL] — append-only test
   * fixtures predate the column; DB is NOT NULL). Exit: fixture supersession.
   */
  venueId?: string;
  placePoolId: string | null;
  /** The LOCKED single toggle (VISION dec 4). */
  reservationsEnabled: boolean;
  /** Optional reservation fee — free by default. */
  feeEnabled: boolean;
  feeAmountCents: number | null;
  feeCurrency: string | null;
  feeRefundable: boolean;
  cancelCutoffHours: number;
  noShowFeePolicy: NoShowFeePolicy;
  /** NULL → inherit the brand pass-fee default. */
  passFeeOverride: boolean | null;
  /** NULL → inherit the brand pass-tax default. */
  passTaxOverride: boolean | null;
}

/** The patch payload the fee/policy mutation accepts (all optional). */
export interface VenueReservationFeePatch {
  feeEnabled?: boolean;
  feeAmountCents?: number | null;
  feeCurrency?: string | null;
  feeRefundable?: boolean;
  cancelCutoffHours?: number;
  noShowFeePolicy?: NoShowFeePolicy;
}

/* ===========================================================================
 * 2.1a (Booking Core — Tables + Availability + the Engine) domain types.
 * camelCase mapped from the snake_case venue_tables / venue_capacity_rules /
 * venue_availability_config / venue_blackouts tables + the engine RPC result.
 * The Reservations / Waitlist domain shapes are 2.1b.
 * ========================================================================= */

/** A table zone (matches the venue_tables.zone CHECK). */
export type VenueTableZone =
  | "indoor"
  | "outdoor"
  | "private_room"
  | "bar"
  | "patio";

/** A table seating type (matches the venue_tables.seating_type CHECK). */
export type VenueSeatingType = "high_top" | "booth" | "lounge" | "standard";

/**
 * A table's reservation policy (matches venue_tables.reservation_policy). In
 * 2.1a only `reservable` tables surface in the engine; `walk_in_only` /
 * `approval_required` are named seams (the rows persist but the 2.1a UI offers
 * only the three the engine honours).
 */
export type VenueReservationPolicy =
  | "reservable"
  | "walk_in_only"
  | "approval_required";

/** `venue_tables` row, camelCased. */
export interface VenueTable {
  id: string;
  brandId: string;
  venueId?: string;
  placePoolId: string | null;
  name: string;
  capacity: number;
  minParty: number | null;
  maxParty: number | null;
  zone: VenueTableZone | null;
  seatingType: VenueSeatingType | null;
  combinable: boolean;
  accessible: boolean;
  isActive: boolean;
  reservationPolicy: VenueReservationPolicy;
  sortOrder: number;
  notes: string | null;
}

/** The add/edit table form payload (id present → edit, absent → insert). */
export interface VenueTableUpsert {
  id?: string;
  name: string;
  capacity: number;
  minParty: number | null;
  maxParty: number | null;
  zone: VenueTableZone | null;
  seatingType: VenueSeatingType | null;
  combinable: boolean;
  accessible: boolean;
  reservationPolicy: VenueReservationPolicy;
  notes: string | null;
}

/**
 * The capacity-rule kinds. The full catalog is laid in 2.0's CHECK, but 2.1a
 * ships ONLY the three the engine honours; the rest are named seams.
 */
export type VenueCapacityRuleKind =
  | "party_fit"
  | "deposit_threshold"
  | "blackout_scope";

/** `venue_capacity_rules` row (the 3 MVP kinds), camelCased. */
export interface VenueCapacityRule {
  id: string;
  brandId: string;
  venueId?: string;
  kind: VenueCapacityRuleKind;
  params: Record<string, unknown>;
  tableId: string | null;
  zone: VenueTableZone | null;
  isActive: boolean;
}

/** A single service period (one entry of venue_availability_config.service_periods). */
export interface ServicePeriod {
  name: string;
  /** 0..6 (Sun..Sat). */
  days: number[];
  /** 'HH:MM' venue-local. */
  start: string;
  /** 'HH:MM' venue-local. */
  end: string;
  type?: string;
}

/**
 * issue #1586 — WHO established the venue's clock.
 *
 * `iana_timezone` is `NOT NULL DEFAULT 'UTC'`, and `'UTC'` is a legitimate zone
 * (London in winter), so the VALUE alone can never say whether anyone ever set
 * it. This does. `'default'` means nobody has: the public view publishes NULL
 * for those rows and the venue page claims nothing about whether the doors are
 * open. `'operator'` is a human choice and derivation never overwrites it.
 */
export type VenueTimezoneSource = "default" | "derived" | "operator";

/** `venue_availability_config` row, camelCased (META-ORCH-1255: one row per venue). */
export interface VenueAvailabilityConfig {
  brandId: string;
  venueId?: string;
  servicePeriods: ServicePeriod[];
  /** { p2: 75, p4: 90, p6: 120 } minutes by party bucket. */
  turnTimes: Record<string, number>;
  bufferMinutes: number;
  maxReservationsPerSlot: number | null;
  slotGranularityMinutes: number;
  advanceWindowDays: number;
  minNoticeMinutes: number;
  /** issue #1586 — the venue's IANA zone NAME. Never an offset. */
  ianaTimezone: string;
  ianaTimezoneSource: VenueTimezoneSource;
}

/** The patch payload for the availability config upsert (all optional). */
export interface VenueAvailabilityConfigPatch {
  servicePeriods?: ServicePeriod[];
  turnTimes?: Record<string, number>;
  bufferMinutes?: number;
  maxReservationsPerSlot?: number | null;
  slotGranularityMinutes?: number;
  advanceWindowDays?: number;
  minNoticeMinutes?: number;
  /**
   * issue #1586 — setting this IS the human choice, so the mutation writes
   * `iana_timezone_source = 'operator'` alongside it and the server-side
   * derivation stops touching the row from that moment on.
   */
  ianaTimezone?: string;
}

/** Which scope a blackout applies to (matches venue_blackouts.applies_to). */
export type BlackoutAppliesTo = "all" | "zone" | "table";

/** `venue_blackouts` row, camelCased. */
export interface VenueBlackout {
  id: string;
  brandId: string;
  venueId?: string;
  dateStart: string;
  dateEnd: string;
  reason: string | null;
  appliesTo: BlackoutAppliesTo;
  zone: VenueTableZone | null;
  tableId: string | null;
}

/** The add/edit blackout payload. */
export interface VenueBlackoutUpsert {
  id?: string;
  dateStart: string;
  dateEnd: string;
  reason: string | null;
  appliesTo: BlackoutAppliesTo;
  zone: VenueTableZone | null;
  tableId: string | null;
}

/**
 * A bookable slot from the engine RPC (`pg_venue_available_slots`). The FROZEN
 * CONTRACT shape — 2.2's consumer picker reads the same.
 */
export interface AvailableSlot {
  /** Slot start, UTC ISO. */
  slotStartUtc: string;
  /** 'HH:MM' venue-local convenience label. */
  slotLocalLabel: string;
  /** max-per-slot minus already-booked. */
  remaining: number;
  /** true → returned but full (show "full", don't hide). */
  isFull: boolean;
}

/* ===========================================================================
 * 2.1b (Reservations lifecycle + Waitlist) domain types. camelCase mapped from
 * the snake_case `reservations` / `venue_waitlist` tables.
 * ========================================================================= */

/** The 8-state reservation lifecycle (matches the reservations.status CHECK). */
export type ReservationStatus =
  | "requested"
  | "confirmed"
  | "seated"
  | "completed"
  | "no_show"
  | "cancelled_by_guest"
  | "cancelled_by_venue"
  | "waitlisted";

/** Where a reservation came from (matches reservations.source CHECK). */
export type ReservationSource =
  | "mingla"
  | "phone"
  | "walk_in"
  | "website"
  | "instagram";

/** payment_status (manual bookings are FREE → 'none'). */
export type ReservationPaymentStatus = "none" | "paid" | "refunded";

export type SourceRefundState =
  | "queued"
  | "provider_pending"
  | "needs_attention"
  | "processed"
  | "failed_retryable"
  | "failed_terminal";

export interface SourceRefundSummary {
  refundId: string;
  sourceType: "venue_reservation" | "rsvp_contribution";
  subjectId: string;
  refundKind: string;
  buyerState: SourceRefundState;
  feeState: SourceRefundState | "not_required";
  financialState: "pending" | "needs_attention" | "reconciled" | "failed_terminal";
  amountCents: number;
  currency: string;
  requestedAt: string;
  updatedAt: string;
  processedAt: string | null;
  opsStatus: "none" | "needs_review" | "escalated" | "resolved";
  canRetry: boolean;
}

/**
 * The segmented list views (Design IA §4.4) — NOT a 3rd nav level; a segmented
 * control inside the Reservations module. Each maps to a status filter.
 */
export type ReservationView =
  | "today"
  | "upcoming"
  | "waitlist"
  | "completed"
  | "no_shows"
  | "canceled";

/** A `reservations` row, camelCased. */
export interface Reservation {
  id: string;
  brandId: string;
  venueId?: string;
  placePoolId: string | null;
  tableId: string | null;
  /** Other tables of a group booking (#3729); absent means none. */
  joinedTableIds?: readonly string[];
  /** Slot start, UTC ISO. */
  reservedFor: string;
  partySize: number;
  status: ReservationStatus;
  source: ReservationSource;
  createdVia: "operator" | "consumer";
  guestName: string | null;
  guestPhoneE164: string | null;
  guestEmail: string | null;
  consumerUserId: string | null;
  occasion: string | null;
  guestNotes: string | null;
  tags: string[];
  feeCents: number | null;
  feeCurrency: string | null;
  paymentStatus: ReservationPaymentStatus;
  createdAt: string;
  refund?: SourceRefundSummary | null;
}

/** Manual-create payload for biz_reservation_create. */
export interface ReservationCreateInput {
  reservedFor: string;
  partySize: number;
  source: ReservationSource;
  guestName: string | null;
  guestPhoneE164: string | null;
  guestEmail: string | null;
  tableId: string | null;
  occasion: string | null;
  guestNotes: string | null;
  tags: string[];
}

/** The lifecycle actions the operator can take (UI labels → transition target). */
export type ReservationAction =
  | "confirm"
  | "seat"
  | "no_show"
  | "complete"
  | "cancel";

/** The canonical reservation tags (Design IA §4.4). */
export const RESERVATION_TAGS = [
  "vip",
  "birthday",
  "first_time",
  "regular",
  "high_risk_no_show",
] as const;
export type ReservationTag = (typeof RESERVATION_TAGS)[number];

/** venue_waitlist status (matches the CHECK). */
export type WaitlistStatus =
  | "waiting"
  | "notified"
  | "converted"
  | "expired"
  | "lost";

/** A `venue_waitlist` row, camelCased. */
export interface WaitlistEntry {
  id: string;
  brandId: string;
  venueId?: string;
  guestName: string | null;
  guestPhoneE164: string | null;
  guestEmail: string | null;
  partySize: number;
  preferredZone: VenueTableZone | null;
  /** #4490 fix 3 (N112) — one of the venue's own spaces, when it has them. */
  preferredSpaceId?: string | null;
  quotedWaitMinutes: number | null;
  status: WaitlistStatus;
  notifyVia: "push" | "sms" | "none";
  notifiedAt: string | null;
  expiresAt: string | null;
  convertedReservationId: string | null;
  consumerUserId: string | null;
  createdAt: string;
  /** #4490 P5 — "guest" when the guest joined online (no account). */
  source?: "staff" | "guest";
  /** #4490 P5 — the day (and time range) a guest asked for. */
  desiredDate?: string | null;
  desiredFrom?: string | null;
  desiredTo?: string | null;
  /** #4490 P5 — the guest left the waitlist from their own page. */
  leftByGuestAt?: string | null;
  /** #4490 P5 — the time a freed table was offered to them. */
  offeredSlotAt?: string | null;
}

/** Add-to-waitlist payload (direct RLS-gated insert). */
export interface WaitlistAddInput {
  guestName: string | null;
  guestPhoneE164: string | null;
  guestEmail: string | null;
  partySize: number;
  preferredZone: VenueTableZone | null;
  /** #4490 fix 3 (N112) — one of the venue's own spaces, when it has them. */
  preferredSpaceId?: string | null;
  quotedWaitMinutes: number | null;
}
