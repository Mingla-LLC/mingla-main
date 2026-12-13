/**
 * Shared types for the event creator wizard.
 *
 * StepBodyProps is the contract every CreatorStepN component honours.
 * Defined here so step body files don't pull from EventCreatorWizard
 * (avoids a circular import between wizard root + steps).
 *
 * Per Cycle 3 spec §3.4.
 */

import type React from "react";
import type { DraftEvent } from "../../store/draftEventStore";
import type { Brand } from "../../types/brand";
import type { ValidationError } from "../../utils/draftEventValidation";
import type { NewTicketPreset } from "../../utils/ticketLinkEligibility";

export interface StepBodyProps {
  /**
   * issue #2590 — the event's FIRST occurrence, ISO-8601 UTC, when one exists.
   *
   * Threaded to `TicketTierEditSheet` for a single caution: a sale window that
   * closes before the doors open turns away everyone who tries on the day.
   * Optional and null in the create wizard, where the date may not be set yet —
   * the caution simply does not render, which is correct there.
   */
  eventStartsAtIso?: string | null;
  /** issue #2590 — the event's LAST occurrence END, ISO-8601 UTC. */
  eventEndsAtIso?: string | null;
  draft: DraftEvent;
  /**
   * #4490 07-A — the event is at one of the brand's venues (server venue link
   * or a venue intent), so Event type (was Party Type) is optional. Absent = not at a venue.
   */
  atVenue?: boolean;
  /**
   * #4548 — the Guest pack block, rendered under the address on the Where step.
   * The owner builds it (it loads with its own chunk), so this step carries no
   * guest pack code of its own and the eager boot payload does not grow.
   */
  guestPackSlot?: React.ReactNode;
  /** Patches the draft via draftEventStore.updateDraft (create-flow) or local state setter (edit-published flow). */
  updateDraft: (
    patch: Partial<Omit<DraftEvent, "id" | "brandId" | "createdAt">>,
  ) => void;
  /** Errors for THIS step only. Empty until first Continue tap on an invalid step. */
  errors: ValidationError[];
  /** True after first Continue tap on an invalid step (gates inline error display). */
  showErrors: boolean;
  /** Triggers a top-of-screen Toast (used for TRANSITIONAL exits). */
  onShowToast: (message: string) => void;
  /**
   * Scrolls the wizard's body ScrollView to the bottom. Bottom-most
   * multiline TextInputs (e.g. Step 1 Description) call this on focus
   * because iOS's `automaticallyAdjustKeyboardInsets` doesn't reliably
   * scroll-to-focused-input for multilines in this nested layout.
   */
  scrollToBottom: () => void;
  /**
   * #3645 — bumped by the wizard each time Continue is pressed on an invalid
   * step. A step that reads it moves the host to its FIRST invalid field
   * (scrolls it into view and focuses it), so a refused Continue is never
   * silent. Optional: steps that ignore it behave as before.
   */
  focusFirstErrorSignal?: number;
  /**
   * #3645 — scrolls the wizard body so the given offset (measured from the top
   * of the step body) is in view. Used for invalid fields that cannot take
   * keyboard focus, such as a row of chips.
   */
  scrollToStepOffset?: (y: number) => void;
  /**
   * When provided, the step body is in edit-after-publish mode (ORCH-0704 v2).
   * Currently only Step 5 reads this for tier price/capacity/delete lock UX.
   * Other steps ignore it transparently.
   *
   * In ORCH-0704 stub mode the soldCountByTier map is always empty
   * (useOrderStore not yet built — Cycle 9c flips to live counts).
   *
   * Per ORCH-0704 v2 spec §3.4.1.
   */
  editMode?: {
    soldCountByTier: Record<string, number>;
    /**
     * issue #3313 — the lowest capacity each ticket may be set to. On a
     * recurring event capacity is per night, so this is the busiest night's
     * sold passes; absent everywhere else, where the floor is the sold count.
     */
    capacityFloorByTier?: Record<string, number>;
    /**
     * issue #3281 — sold passes per ticket and date key. Null while unknown,
     * and the Valid on picker then keeps every selected day.
     */
    soldCountByTierDay?: Record<string, Record<string, number>> | null;
    /**
     * issue #3281 (bundle 2) — who holds tickets as the server counts them
     * for a date-dropping save. Null while unknown; absent on RSVP edits.
     */
    ticketHolders?: { buyers: number; guestList: number } | null;
  };
  /**
   * issue #3281 (bundle 2) — the published event's dates could not be read
   * (LiveEvent.multiDatesUnverified): the When step shows a notice with
   * `onRetryDates` instead of dates it cannot label.
   */
  datesUnverified?: boolean;
  onRetryDates?: () => void;
  /** A retry is running; and a finished retry (shown only while still unread). */
  datesRetrying?: boolean;
  datesRetryFailed?: boolean;
  /**
   * Cycle 13a J-T6 G2: when false, ticket price input is uneditable with a
   * helper hint pointing the operator at finance_manager+. Defaults to true
   * for the create-flow + non-rank-aware callers.
   */
  canEditTicketPrice?: boolean;
  /**
   * issue #2160 — render the multi-day PRICING MODE control on the When step.
   *
   * Opt-IN rather than opt-out, and gated by a prop rather than by inspecting
   * the draft, because `CreatorStep2When` is ALSO the experience wizard's when
   * step (ExperienceCreatorWizard lifts it). Experiences have their own
   * checkout that never sends a day set, so `events.multi_date_pricing_mode`
   * governs nothing there and showing the control would be a lie. Only
   * EventCreatorWizard passes this.
   */
  showMultiDatePricingMode?: boolean;
  /**
   * issue #3827 — the published-event editor was opened from the private-link
   * sheet's empty state: the Tickets step opens its new-ticket sheet once, in
   * this preset (hidden paid, or free). Every other caller omits it.
   */
  openNewTicketPreset?: NewTicketPreset | null;
  /**
   * issue #2160 — TRUE when this event already holds a live ticket, so the
   * pricing mode can no longer change. The database trigger
   * `events_multi_date_pricing_mode_locked` is the authority and is
   * fail-closed; this prop exists so the organiser SEES the locked state
   * rather than tapping a control and eating a database error.
   */
  multiDatePricingModeLocked?: boolean;
  /**
   * Supabase events.id used for cover uploads. Create/edit draft flows use
   * draft.id; edit-after-publish passes LiveEvent.serverEventId because the
   * local live id is le_* and is not the storage/database event id.
   */
  coverMediaEventId?: string | null;
  /**
   * issue #3040 — resolve (creating if needed) the SERVER `events` row this
   * draft maps to, and reconcile the host route onto it. Supplied by the
   * create routes; ABSENT on EditPublishedScreen, where the row already exists.
   * Resolves with the server uuid, or REJECTS with an error the Cover step
   * renders as a visible, retryable message. Never resolves a `d_*` id.
   */
  onRequireServerDraft?: () => Promise<string>;
  /** Brand default currency used when legacy/local drafts have null currency. */
  brandDefaultCurrency?: string | null;
  /**
   * Event cover video processing mode. Draft creation can auto-apply to the
   * server draft once processed; published editing waits for the explicit
   * Save changes action so the live cover is not replaced mid-edit.
   */
  coverMediaApplyMode?: "draft_auto" | "published_manual";
  /** Lets parent flows block publish/save while a video cover is still processing. */
  onCoverVideoProcessingChange?: (isProcessing: boolean) => void;
  /**
   * The parent's copy of that same flag, handed back so the Cover step can show
   * "Processing video…" on its card after the host closes the cover sheet. The
   * sheet (and its own progress UI) unmounts on close while the video keeps
   * processing; without this the card fell back to the empty placeholder.
   */
  coverVideoProcessing?: boolean;
  /**
   * META-ORCH-1059 — when true, the recurring "Ends" picker offers a third
   * "Never ends" option (open-ended recurrence). Only the EXPERIENCE wizard
   * passes this; events still require a bounded end (count<=52 / until-date).
   */
  allowNeverEnds?: boolean;
  /**
   * issue #3281 Round 1 — which offering noun the When-step copy uses.
   * Experiences pass `"experience"` so the shared step says "Opens" /
   * "Open 8 hours" / "How often does this experience happen?" instead of the
   * event wording. Default `"event"` keeps every existing caller byte-identical.
   */
  offeringNoun?: "event" | "experience";
  /**
   * issue #3281 Round 3 — experience booking spacing + minimum notice. ONLY the
   * experience wizard passes this; when present, CreatorStep2When renders a
   * spacing select (15/30/60/120 min) and a minimum-notice select. Events
   * never pass it, so their When step is byte-identical.
   */
  experienceBooking?: {
    spacingMinutes: number;
    minNoticeMinutes: number;
    onChangeSpacing: (minutes: number) => void;
    onChangeMinNotice: (minutes: number) => void;
  };
  /**
   * ORCH-1150 — when true (RSVP wizard only), CreatorStep2When hides the
   * single/recurring/multi_date mode tabs and renders ONLY the single-date
   * body (steering #4). Default false; the event wizard never passes it, so
   * the event path is byte-identical.
   */
  lockSingleDate?: boolean;
  /**
   * ORCH-1335 / #3645 — provider-aware RSVP chip-in *charge* readiness. ONLY the
   * RSVP chip-in authoring step (RsvpStep5Setup) reads this; it swaps the
   * "Connect your bank" nudge for a positive "Ready to collect" confirmation
   * when the brand can already take contributions (bank may still be missing).
   * Computed once at the wizard/edit-screen level via
   * isChipInPayoutReady(brand, freshStripeStatus) and threaded through the shared
   * base/step props spread. Optional + undefined-safe: every other step ignores
   * it transparently, and undefined (loading) falls to the neutral nudge (no
   * false-positive). Does NOT touch the publish-time pg_brand_can_collect gate.
   */
  chipInPayoutReady?: boolean;
  /**
   * #3645 — set by the RSVP DRAFT wizard only. When present, the chip-in
   * "connect your bank" callout says the draft saves either way and gains a
   * "Connect bank" button that calls this. The published-RSVP edit screen does
   * not pass it and keeps the original callout.
   */
  onConnectChipInBank?: () => void;
  /**
   * #3645 — the brand this draft belongs to, for the inline "choose your payout
   * country" prompt shown when money is entered on a brand with no currency.
   * Optional and undefined-safe: steps that do not price anything ignore it.
   */
  payoutCountryBrand?: Brand | null;
  /**
   * Issue #3291 — the brand's saved location, when it has one. The Where step
   * uses it as the FIRST source of a rank-only proximity hint for address
   * suggestions (brand → draft → brand country → time zone). Never saved,
   * never a filter. Optional: absent/null simply skips to the next source.
   * #3355 — the brand's `countryCode` ranks results when it has no point.
   */
  brandLocation?: {
    lat?: number | null;
    lng?: number | null;
    countryCode?: string | null;
  } | null;
  // ORCH-0892-A: legacy wizard-scroll-ref prop removed. CoverPicker
  // now relies on the keyboard-controller library's KeyboardAvoidingView
  // wrap for search-input visibility above the keyboard.
}

export const errorForKey = (
  errors: ValidationError[],
  fieldKey: string,
): string | undefined => errors.find((e) => e.fieldKey === fieldKey)?.message;
