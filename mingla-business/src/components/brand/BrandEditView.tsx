/**
 * BrandEditView — founder-facing brand edit form (J-A8).
 *
 * Renders two states:
 *   - `brand === null` → Not Found GlassCard with back CTA
 *   - `brand !== null` → sections (Photo · About · Contact · Social · Your links · Display)
 *                        + ConfirmDialog "Discard changes?" + Save button in TopBar
 *
 * Form state machine:
 *   - Local `draft: Brand` initialized from incoming `brand` prop
 *   - `isDirty` derived via JSON.stringify equality on draft vs brand
 *   - Save: 300ms simulated-async delay → onSave(draft) → Toast "Saved" →
 *           onAfterSave() (parent navigates back)
 *   - Back/Cancel when dirty → ConfirmDialog (Discard destructive / Keep editing)
 *
 * Authoritative design: HANDOFF_BUSINESS_DESIGNER.md §5.3.5 (lines 1837-1842).
 *
 * Per spec §3.4. Photo upload deferred (TRANSITIONAL Toast on edit-pencil).
 * #4737 — "Your links" (BrandCustomLinksSection) edits `links.custom`.
 * Slug rendered read-only below photo (slug edit is §5.3.6 settings).
 * "Allow DMs" + "List in Discover" toggles belong in §5.3.6 settings — not here.
 */

import React, {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AccessibilityInfo,
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
// ORCH-1256 — types only: the scroll ref is typed as RN ScrollView (the
// SmartScrollView wrapper forwards it on native and IS RN ScrollView on web).
import type {
  LayoutChangeEvent,
  ScrollView as RNScrollView,
} from "react-native";
// ORCH-0892-B v2: ScrollView routed through the SmartScrollView wrapper.
// On native, resolves to KeyboardAwareScrollView (library) which scrolls
// the focused TextInput exactly 12pt above the keyboard. On web, resolves
// to react-native's plain ScrollView (no soft keyboard there). Wrapper
// indirection keeps the keyboard library out of the web bundle.
// Per SPEC_ORCH-0892-B_v2 §7.D. KeyboardAvoidingView wrapper from
// ORCH-0892-A is DELETED — KAS supersedes it functionally.
import { ScrollView } from "../../wrappers/SmartScrollView";
import { useSafeAreaInsets } from "react-native-safe-area-context";
// #3191/#3208 — the contact-email rule and its copy have one owner.
import { validateBrandContactEmail } from "../../utils/brandContactEmail";
import {
  BRAND_PHONE_CHOOSE_COUNTRY_LABEL,
  brandContactWithSavedPhone,
  brandPhoneCountryAfterAddressPick,
  brandPhoneCountrySourceForEdit,
  brandPhoneForEdit,
  brandPhoneForSave,
  rememberBrandPhoneSavedCountry,
  type BrandPhoneCountrySource,
} from "./brandContactPhoneRules";

import {
  color,
  radius,
  space,
  type,
} from "../../constants/designSystem";
import { brandPublicUrl } from "../../constants/publicUrls";
import { joinBrandDescription } from "../../services/brandMapping";
import type { Brand } from "../../store/currentBrandStore";

import { Avatar } from "../ui/Avatar";
import { Button } from "../ui/Button";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { EventCoverMedia } from "../ui/EventCoverMedia";
import { GlassCard } from "../ui/GlassCard";
import { Icon } from "../ui/Icon";
import { Input, PHONE_COUNTRIES } from "../ui/Input";
import { Toast } from "../ui/Toast";
import { TopBar } from "../ui/TopBar";
import { useUnsavedChangesGuard } from "../../hooks/useUnsavedChangesGuard";
// Issue #1835 — brand deletion is owner-only; the danger zone is hidden for
// everyone else rather than offered and then refused by the database. Uses the
// existing `accountId` prop (the signed-in operator) — no new auth dependency.
import { canDeleteBrand } from "../../utils/brandDeletePermission";
import { LazyBrandAvatarPickerSheet } from "./LazyBrandAvatarPickerSheet";
import { describeUserFacingError } from "../../utils/paidPublishGuards";
// #4737 — "Your links" (the Add / Edit sheet inside it loads on demand).
import {
  BrandCustomLinksSection,
  customLinksSaveErrorCopy,
} from "./BrandCustomLinksSection";
// #2830 — Website setup uses this field too. Lazy at both importers, or sharing
// it hoists it into __common for every Host (measured).
const LazyBrandEditAddressField = React.lazy(() =>
  import("./BrandEditAddressField").then((m) => ({ default: m.BrandEditAddressField })),
);
// #3355 Wave A (A4) — lazy for the same reason: only Brand Edit needs it.
const LazyBrandEditTimezoneField = React.lazy(() =>
  import("./BrandEditTimezoneField").then((m) => ({ default: m.BrandEditTimezoneField })),
);
import { CoverPickerSheet } from "../ui/LazyCoverPickerSheet";
import type { CoverPatch } from "../ui/CoverPicker";
import type { ThemeInput } from "@mingla/offering-rendering";
import { ThemeControlRow } from "../theme/ThemeControlRow";
import { ThemeSheet } from "../theme/ThemeSheetLazy";
import { SignedInNotFoundNotice } from "../auth/SignedInNotFoundNotice";
// #3259 — names the signed-in account on the settled-null brand branch below.
import { useSwitchAccount } from "../../hooks/useSwitchAccount";

interface ToastState {
  visible: boolean;
  message: string;
}

// #4928 S2 — Checkout reminders entry row, on demand.
const LazyCheckoutRemindersEntryRow = React.lazy(
  () => import("../checkoutReminders/CheckoutRemindersEntryRow"),
);

/**
 * ORCH-1256 — the closed set of `?section=` deep-link targets on the brand
 * edit page (one per to-do-row destination). Each value maps to exactly one
 * onLayout anchor below. The PHYSICAL LOCATION block is deliberately NOT a
 * section: no to-do row targets it, and META-ORCH-1255 owns that block.
 */
export type BrandEditSection =
  | "photo"
  | "about"
  | "cover"
  // #1022 M6 — theme is now a first-class, deep-linkable section like the rest.
  | "theme"
  | "address"
  // #3355 Wave A (A4) — Ari's time zone handoff lands here.
  | "timezone"
  | "contact"
  | "social";

/**
 * #4453 — what the dirty check compares. A brand read from the server leaves
 * an unfilled field out (`tagline: undefined`); typing into it and deleting
 * the text again leaves `tagline: ""`, and a first edit of a missing
 * `contact` / `links` leaves `{ email: "" }`. Plain JSON.stringify called
 * those different, so a form put back exactly as it opened stayed "changed"
 * (Save lit, leave guard armed, brand switch held). Here "nothing" has one
 * spelling: empty text, null, undefined and an object left with no fields all
 * drop out, and the two switches that read "on" until set are compared as
 * what the form shows. A real change (text to no text, on to off) still differs.
 */
function withoutNothing(value: unknown): unknown {
  if (value === "" || value === null || value === undefined) return undefined;
  if (Array.isArray(value)) return value.map((item) => withoutNothing(item) ?? null);
  if (typeof value !== "object") return value;
  const kept: Record<string, unknown> = {};
  // Keys in one order: a field the form added later (it sits last in the
  // draft) must not read as a change of its own.
  for (const key of Object.keys(value).sort()) {
    const next = withoutNothing((value as Record<string, unknown>)[key]);
    if (next !== undefined) kept[key] = next;
  }
  return Object.keys(kept).length === 0 ? undefined : kept;
}
export function brandFormSnapshot(brand: Brand): string {
  return JSON.stringify(
    withoutNothing({
      ...brand,
      displayAttendeeCount: brand.displayAttendeeCount ?? true,
      enquiriesEnabled: brand.enquiriesEnabled !== false,
    }),
  );
}

// [TRANSITIONAL] simulated async delay — replaced by real Supabase mutation
// in B1 backend cycle. The 300ms beat creates a perceptible "Saving…" state
// so the UI feels real even though the in-memory write is synchronous.
const SIMULATED_SAVE_DELAY_MS = 300;
// Brief delay after Toast appears before navigating back so the success
// feedback is visually registered.
const POST_SAVE_NAV_DELAY_MS = 300;

// #2829 W11 (R1 E15) — the website journey promises a visible 60-character
// tagline limit. Brand edit is the single source the plan opens, so the limit
// and counter live here rather than in a website-only copy of the field.
export const WEBSITE_TAGLINE_MAX = 60;
export function boundedWebsiteTagline(value: string): string {
  return Array.from(value).slice(0, WEBSITE_TAGLINE_MAX).join("");
}

// Cycle 7 FX2 cover-hue tiles — MIRROR Cycle 3 CreatorStep4Cover.tsx
// hue array verbatim. If the event-cover palette ever expands, brand
// covers should follow (keep these arrays in sync).
// ORCH-0805 — COVER_HUE_TILES constant removed. Hue is now a fallback render
// value only; cover authoring goes through BrandCoverPickerSheet (upload +
// Pexels + GIPHY). The 6-swatch user-selectable picker is permanently
// removed (enforced by strict-grep gate orch-0805-brand-cover-overhaul).

interface InlineToggleProps {
  value: boolean;
  onPress: () => void;
  accessibilityLabel: string;
}

/**
 * InlineToggle — composed inline (no kit extension per DEC-079 closure).
 * If 3+ Toggle uses appear in future cycles, candidate for a `Toggle`
 * primitive carve-out (DEC-079-style additive extension) — see D-INV-A8-3.
 */
const InlineToggle: React.FC<InlineToggleProps> = ({
  value,
  onPress,
  accessibilityLabel,
}) => (
  <Pressable
    onPress={onPress}
    accessibilityRole="switch"
    accessibilityState={{ checked: value }}
    accessibilityLabel={accessibilityLabel}
    style={[
      toggleStyles.track,
      {
        backgroundColor: value ? color.paper : color.fill.inset,
        borderColor: value ? color.lineStrong : color.line,
      },
    ]}
  >
    <View
      style={[
        toggleStyles.dot,
        {
          marginLeft: value ? 19 : 3,
        },
      ]}
    />
  </Pressable>
);

const toggleStyles = StyleSheet.create({
  track: {
    width: 40,
    height: 24,
    borderRadius: 999,
    borderWidth: 1,
    justifyContent: "center",
  },
  dot: {
    width: 18,
    height: 18,
    borderRadius: 999,
    backgroundColor: color.paper,
  },
});

interface InlineTextAreaProps {
  value: string;
  onChangeText: (next: string) => void;
  placeholder: string;
  accessibilityLabel: string;
  minHeight?: number;
}

/**
 * InlineTextArea — multi-line text input matching the kit's Input visual
 * style. Composed inline (no kit extension per DEC-079) because the Input
 * primitive's container is hardcoded to 48px (single-line). Reusable
 * pattern for future multi-line fields (J-A9 invite note, J-A12 finance
 * description, etc.).
 */
const InlineTextArea: React.FC<InlineTextAreaProps> = ({
  value,
  onChangeText,
  placeholder,
  accessibilityLabel,
  minHeight = 120,
}) => {
  const [focused, setFocused] = useState<boolean>(false);
  return (
    <View
      style={[
        textAreaStyles.container,
        {
          minHeight,
          borderColor: focused
            ? color.paper
            : color.lineStrong,
          borderWidth: focused ? 1.5 : 1,
        },
      ]}
    >
      <TextInput
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={color.text4}
        accessibilityLabel={accessibilityLabel}
        multiline
        textAlignVertical="top"
        underlineColorAndroid="transparent"
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        style={[
          textAreaStyles.input,
          {
            color: color.text1,
            fontSize: type.body.fontSize,
            fontWeight: type.body.fontWeight,
          },
        ]}
      />
    </View>
  );
};

const textAreaStyles = StyleSheet.create({
  container: {
    backgroundColor: color.fill.inset,
    borderRadius: radius.xs,
    paddingHorizontal: 14,
    paddingTop: 12,
    paddingBottom: 12,
  },
  input: {
    minHeight: 96,
    paddingVertical: 0,
    paddingTop: 0,
    paddingBottom: 0,
  },
});

export interface BrandEditViewProps {
  brand: Brand | null;
  /**
   * ORCH-1309 — cold-direct-load resolving flag from the route. While the
   * brand is being fetched on a deep-link/refresh (session warming, single-brand
   * query not settled), `brand` is null but this is TRUE → render a loading
   * spinner instead of the "Brand not found" empty state. Defaults to false so a
   * genuinely-missing brand still shows not-found.
   */
  isResolving?: boolean;
  /** Operator account ID — required to drive useUpdateBrand from inside the
   * cover picker sheet (ORCH-0805 §7.1). Null when no auth user. */
  accountId: string | null;
  /** Back-arrow / cancel handler. Parent decides where to navigate. */
  onCancel: () => void;
  /**
   * Commits the edited draft. Cycle 17e-A: parent's onSave wires
   * `useUpdateBrand().mutateAsync()` so persistence happens through React
   * Query (Const #5). Returns a Promise so this view can show submitting
   * state + handle errors via toast.
   */
  onSave: (next: Brand) => Promise<void>;
  /** Called after a successful save. Parent typically calls router.back(). */
  onAfterSave: () => void;
  /**
   * Cycle 17e-A — called when operator taps "Delete brand" in the danger
   * zone. Parent opens BrandDeleteSheet. Hidden when undefined.
   */
  onRequestDelete?: (brand: Brand) => void;
  /**
   * ORCH-1256 — `?section=` deep-link target (validated by the route
   * wrapper). When set, the view scrolls ONCE to the matching section as it
   * lays out (fire-once latch: later layouts/keyboard moves never re-scroll,
   * and param changes after mount are ignored). Absent → renders at top.
   */
  initialSection?: BrandEditSection;
}

export const BrandEditView: React.FC<BrandEditViewProps> = ({
  brand,
  isResolving = false,
  accountId,
  onCancel,
  onSave,
  onAfterSave,
  onRequestDelete,
  initialSection,
}) => {
  const insets = useSafeAreaInsets();
  const { signedInEmail, onSwitchAccount } = useSwitchAccount();
  // ORCH-1256 — scroll-to-section mechanism (anchors only). The PHYSICAL
  // LOCATION block this note used to guard was removed by META-ORCH-1255
  // (venue creation now lives in the universal creator sheet).
  // SmartScrollView forwards this ref to a real ScrollView on native and IS
  // RN ScrollView on web, so scrollTo works on both platforms.
  const scrollRef = useRef<RNScrollView>(null);
  // Fire-once latch: armed with the deep-linked section at mount, cleared on
  // the first matching onLayout. Never re-scrolls on later layouts/keyboard
  // moves; does not react to param changes after mount.
  const pendingSectionRef = useRef<BrandEditSection | null>(
    initialSection ?? null,
  );
  // #3208 — the latest measured offset of every section anchor. The latch
  // above scrolls ONCE, at mount; this lets a failed Save scroll to the field
  // at fault whenever it happens, without re-arming the latch.
  const sectionYRef = useRef<Partial<Record<BrandEditSection, number>>>({});
  const handleSectionLayout = useCallback(
    (section: BrandEditSection) =>
      (event: LayoutChangeEvent): void => {
        sectionYRef.current[section] = event.nativeEvent.layout.y;
        if (pendingSectionRef.current !== section) return;
        pendingSectionRef.current = null;
        // layout.y is relative to the ScrollView content container because
        // every anchor node is a direct child of it. -8 keeps a breath of
        // space above the section label.
        scrollRef.current?.scrollTo({
          y: Math.max(0, event.nativeEvent.layout.y - 8),
          animated: true,
        });
      },
    [],
  );
  // Initialize draft from `brand`. Note: when brand !== null, draft is the
  // editable copy. When brand === null, draft is unused (we render not-found).
  const initialDraft = useMemo<Brand | null>(() => brand, [brand]);
  const [draft, setDraft] = useState<Brand | null>(initialDraft);
  // #1022 M6 — sheet visibility for the brand-scope Theme control.
  const [themeSheetOpen, setThemeSheetOpen] = useState(false);
  // ORCH-1310 — sync the draft once the brand arrives ASYNCHRONOUSLY. ORCH-1309
  // made the route FETCH the brand (useBrand), so on a cold deep-link/refresh
  // `brand` is null on the first render and non-null a beat later. `useState`
  // reads its initializer ONLY once, so `draft` stayed null after the brand
  // loaded — and the `draft === null` not-found branch below fired even though
  // the brand was present (the true reason the deep-link still showed "Brand not
  // found"). Initialize the draft the moment the brand first arrives; the
  // `draft === null` guard means an in-progress edit is NEVER clobbered by a
  // later brand identity change (e.g. a background refetch or post-save cache
  // update), and a brand that goes back to null (nav away) is left alone.
  useEffect(() => {
    if (brand !== null && draft === null) {
      setDraft(brand);
    }
  }, [brand, draft]);
  const [submitting, setSubmitting] = useState<boolean>(false);
  // #4737 — while a link row is dragged the page must not scroll.
  const [linkDragActive, setLinkDragActive] = useState<boolean>(false);
  // #3208 — inline error on the Contact email field. Cleared as soon as the
  // organiser edits that field.
  const [contactEmailError, setContactEmailError] = useState<string | null>(
    null,
  );
  // issue #3380 — the phone is saved as E.164 (`+2348031234567`), so the
  // country survives a save. The box shows the local digits and the chip shows
  // the country, both read back out of the saved number. `phoneEdit` stays null
  // until the host touches the box or the chip, so a number they never touched
  // is never a reason to refuse a save.
  //
  // issue #3380 rework 2 — `countrySource` says where the chip's country came
  // from. A number typed without a "+" is only composed under a country the
  // host can be said to have chosen; under `fallback` Save asks for one.
  const [phoneEdit, setPhoneEdit] = useState<{
    text: string;
    countryIso: string;
    countrySource: BrandPhoneCountrySource;
  } | null>(null);
  const [contactPhoneError, setContactPhoneError] = useState<string | null>(
    null,
  );
  const savedPhone = draft?.contact?.phone;
  const brandCountryCode = draft?.countryCode;
  const openedPhone = useMemo(
    () => ({
      ...brandPhoneForEdit(savedPhone, brandCountryCode, PHONE_COUNTRIES),
      countrySource: brandPhoneCountrySourceForEdit(
        savedPhone,
        brandCountryCode,
        PHONE_COUNTRIES,
      ),
    }),
    [savedPhone, brandCountryCode],
  );
  // #3355 — what the phone box shows right now, for the address field's
  // late (free-text) placement to read; see brandPhoneCountryAfterAddressPick.
  const latestPhoneTextRef = useRef<string>("");
  latestPhoneTextRef.current = phoneEdit?.text ?? openedPhone.localText;
  const [discardDialogVisible, setDiscardDialogVisible] = useState<boolean>(false);
  const [toast, setToast] = useState<ToastState>({ visible: false, message: "" });

  // JSON.stringify dirty-check — correct for this Brand shape (primitive +
  // nested objects with insertion-order key preservation). DO NOT refactor
  // to field-by-field comparison — the shape has 4+ optional nested objects
  // and key-by-key tracking adds bookkeeping without value. For v1 form
  // fidelity this is fine; if profiling shows perf cost on large objects,
  // revisit. Per spec §3.4.2.
  // #4453 — compared through `brandFormSnapshot`, so an emptied field equals
  // the field that was never filled.
  const isDirty = useMemo<boolean>(() => {
    if (brand === null || draft === null) return false;
    if (
      phoneEdit !== null &&
      (phoneEdit.text.trim() !== openedPhone.localText ||
        phoneEdit.countryIso !== openedPhone.countryIso ||
        // Choosing the country the chip already defaulted to is still a
        // choice: it lets a number saved without a country be saved with one.
        (openedPhone.countrySource === "fallback" &&
          phoneEdit.countrySource === "picked"))
    ) {
      return true;
    }
    return brandFormSnapshot(draft) !== brandFormSnapshot(brand);
  }, [draft, brand, phoneEdit, openedPhone]);

  // ONE patch per user action, derived from current draft state at commit time.
  const handleBrandThemeChange = useCallback((theme: ThemeInput | null): void => {
    setDraft((current) => (current === null ? current : { ...current, theme }));
  }, []);

  const fireToast = useCallback((message: string): void => {
    setToast({ visible: true, message });
  }, []);

  const handleDismissToast = useCallback((): void => {
    setToast((prev) => ({ ...prev, visible: false }));
  }, []);

  const handleSave = useCallback(async (): Promise<void> => {
    if (!isDirty || submitting || draft === null) return;
    // #3191 — stop a non-email reaching `brands.contact_email`. This field had
    // no validation at ANY layer (input, mapper, column, edge function), so a
    // street address typed here was persisted and later handed to Stripe as the
    // connected account's contact email, dead-ending payout onboarding on
    // "Invalid email" with nothing naming the field. It is also rendered as a
    // `mailto:` chip on the public brand page, where a non-address is a dead
    // link. Empty stays valid — this field is optional.
    //
    // #3208 — this check runs on EVERY save, so a bad value already stored
    // (e.g. a brand whose Contact email holds a street address) blocks saves
    // of unrelated fields. A bare toast then told the organiser about a field
    // far below the fold that they never touched. Now the error sits on the
    // field itself, the screen scrolls to it, and screen readers hear it.
    const contactEmailProblem = validateBrandContactEmail(draft.contact?.email);
    if (contactEmailProblem !== null) {
      setContactEmailError(contactEmailProblem);
      const contactY = sectionYRef.current.contact;
      if (contactY !== undefined) {
        scrollRef.current?.scrollTo({
          y: Math.max(0, contactY - 8),
          animated: true,
        });
      }
      try {
        AccessibilityInfo.announceForAccessibility(contactEmailProblem);
      } catch {
        // No announcer on this platform — the inline error still shows.
      }
      return;
    }
    // issue #3380 — save the phone as E.164 under the country on the chip. A
    // number the host changed must be a real one for that country; the error
    // sits on the field, exactly like the email above.
    const phoneToSave = brandPhoneForSave({
      stored: draft.contact?.phone,
      brandCountryCode: draft.countryCode,
      edit: phoneEdit,
      directory: PHONE_COUNTRIES,
    });
    if (!phoneToSave.ok) {
      setContactPhoneError(phoneToSave.message);
      const contactY = sectionYRef.current.contact;
      if (contactY !== undefined) {
        scrollRef.current?.scrollTo({
          y: Math.max(0, contactY - 8),
          animated: true,
        });
      }
      try {
        AccessibilityInfo.announceForAccessibility(phoneToSave.message);
      } catch {
        // No announcer on this platform — the inline error still shows.
      }
      return;
    }
    const draftToSave: Brand = {
      ...draft,
      contact: brandContactWithSavedPhone(draft.contact, phoneToSave),
    };
    setSubmitting(true);
    // Cycle 17e-A: parent's onSave is now async and wires useUpdateBrand
    // mutation. Removed simulated 300ms delay — real network round-trip
    // provides the actual latency. Optimistic updates make UI feel instant
    // anyway (per Decision 10 hybrid pattern).
    try {
      await onSave(draftToSave);
      // The saved number is now the one on screen; the box goes back to
      // "untouched" so the form is clean until the next edit.
      // Remember the country it was saved under, so a shared dial code (+1,
      // +7) re-opens under the country the host picked, not the first match.
      if (phoneEdit !== null) rememberBrandPhoneSavedCountry(phoneToSave);
      setDraft(draftToSave);
      setPhoneEdit(null);
      fireToast("Saved");
      setTimeout(() => onAfterSave(), POST_SAVE_NAV_DELAY_MS);
    } catch (error) {
      // #4737 — a link the server check refused gets plain words; the
      // draft stays and Save re-enables (finally below).
      const message =
        customLinksSaveErrorCopy(error) ??
        describeUserFacingError(error, {
          screen: "brand_edit",
          fallback: "Couldn't save. Tap Save to try again.",
        });
      fireToast(message);
      try {
        AccessibilityInfo.announceForAccessibility(message);
      } catch {
        // No announcer on this platform — the toast still shows.
      }
    } finally {
      setSubmitting(false);
    }
  }, [draft, isDirty, submitting, onSave, onAfterSave, fireToast, phoneEdit]);

  const handleBackPress = useCallback((): void => {
    if (isDirty) {
      setDiscardDialogVisible(true);
    } else {
      onCancel();
    }
  }, [isDirty, onCancel]);
  // #4453 — unsaved edits hold a brand switch (the switcher says to save first).
  useUnsavedChangesGuard({ dirty: isDirty, onRequestLeave: handleBackPress });

  // #4928 S2 — opening Checkout reminders leaves this form, so with unsaved edits it asks first
  // through the same "Discard changes?" dialog; the Discard answer runs the held step.
  const heldLeaveRef = useRef<(() => void) | null>(null);
  const guardLeave = useCallback(
    (proceed: () => void): void => {
      if (!isDirty) {
        proceed();
        return;
      }
      heldLeaveRef.current = proceed;
      setDiscardDialogVisible(true);
    },
    [isDirty],
  );

  const handleDiscardConfirm = useCallback((): void => {
    setDiscardDialogVisible(false);
    onCancel();
  }, [onCancel]);

  const handleDiscardCancel = useCallback((): void => {
    setDiscardDialogVisible(false);
  }, []);

  // The dialog's own answers: a held "Checkout reminders" step runs on Discard and is dropped on
  // Keep editing; otherwise they are the plain handlers above.
  const handleDialogConfirm = useCallback((): void => {
    const held = heldLeaveRef.current;
    heldLeaveRef.current = null;
    if (held !== null) {
      setDiscardDialogVisible(false);
      held();
      return;
    }
    handleDiscardConfirm();
  }, [handleDiscardConfirm]);
  const handleDialogClose = useCallback((): void => {
    heldLeaveRef.current = null;
    handleDiscardCancel();
  }, [handleDiscardCancel]);

  // [TRANSITIONAL] brand-AVATAR photo upload — deferred to ORCH-0805-A.
  // ORCH-0807 — brand AVATAR picker sheet (Upload only). Replaces the
  // prior transitional toast `"Photo upload lands in a later cycle."`
  // that lived here through the ORCH-0805 cover cycle.
  const [avatarPickerVisible, setAvatarPickerVisible] = useState<boolean>(false);
  const handlePhotoEdit = useCallback((): void => {
    setAvatarPickerVisible(true);
  }, []);
  const handleCloseAvatarPicker = useCallback((): void => {
    setAvatarPickerVisible(false);
  }, []);
  const handleAvatarPicked = useCallback(
    (result: { publicUrl: string }): void => {
      setDraft((prev) =>
        prev === null
          ? prev
          : {
              ...prev,
              photo: result.publicUrl,
              profilePhotoType: "image",
            },
      );
    },
    [],
  );

  // ORCH-0805 — brand COVER picker sheet (Upload / Pexels / GIPHY).
  const [coverPickerVisible, setCoverPickerVisible] = useState<boolean>(false);
  const handleOpenCoverPicker = useCallback((): void => {
    setCoverPickerVisible(true);
  }, []);
  const handleCloseCoverPicker = useCallback((): void => {
    setCoverPickerVisible(false);
  }, []);
  const handleCoverPicked = useCallback(
    (patch: CoverPatch): void => {
      setDraft((prev) =>
        prev === null
          ? prev
          : {
              ...prev,
              coverMediaUrl: patch.coverMediaUrl ?? undefined,
              coverMediaPosterUrl: patch.coverMediaPosterUrl ?? undefined,
              // brands.cover_media_type is "image" | "gif" | "video" (optional).
              coverMediaType:
                patch.coverMediaUrl === null
                  ? undefined
                  : patch.coverMediaType === "video"
                    ? "video"
                    : patch.coverMediaType === "gif"
                      ? "gif"
                      : "image",
            },
      );
    },
    [],
  );

  // ----- Resolving state (ORCH-1309) -----
  // On a cold deep-link / refresh the brand is still being fetched (session
  // warming, single-brand query not settled). Show a spinner instead of flashing
  // "Brand not found". Only once the route stops resolving does a null brand fall
  // through to the genuine not-found branch below.
  if (brand === null && isResolving) {
    return (
      <View style={styles.host}>
        <View style={styles.barWrap}>
          <TopBar leftKind="back" title="Edit brand" onBack={onCancel} rightSlot={<View />} />
        </View>
        <View style={styles.resolvingHost}>
          <ActivityIndicator />
        </View>
      </View>
    );
  }

  // ----- Not-found state -----
  if (brand === null || draft === null) {
    return (
      <View style={styles.host}>
        <View style={styles.barWrap}>
          <TopBar leftKind="back" title="Edit brand" onBack={onCancel} rightSlot={<View />} />
        </View>
        <ScrollView contentContainerStyle={styles.scroll}>
          <GlassCard variant="elevated" padding={space[6]}>
            <Text style={styles.notFoundTitle}>Brand not found</Text>
            {/*
              #3259 — was "doesn't exist or has been removed", which ASSERTS a
              fact the client cannot know.
            */}
            <Text style={styles.notFoundBody}>
              We couldn{"’"}t open that brand for editing. Go back to your
              account to pick another.
            </Text>
            {/*
              #3259 — a signed-in reader gets the account named and a way out.
              The client CANNOT tell a deleted brand from an RLS-filtered one
              (`.maybeSingle()` returns `{data: null, error: null}` for both), so
              the copy states both possibilities and asserts neither.
            */}
            <SignedInNotFoundNotice
              variant="restricted"
              signedInEmail={signedInEmail}
              onSwitchAccount={onSwitchAccount}
              testID="brand-edit-not-found-signed-in-notice"
            />
            <View style={styles.notFoundBtnRow}>
              <Button
                label="Back to Account"
                onPress={onCancel}
                variant="secondary"
                size="md"
                leadingIcon="arrowL"
              />
            </View>
          </GlassCard>
        </ScrollView>
      </View>
    );
  }

  // ----- Populated state -----
  const toggleValue = draft.displayAttendeeCount ?? true;
  // #4111 — the column defaults to on; a row read without it shows on too.
  const enquiriesEnabled = draft.enquiriesEnabled !== false;

  const saveButton = (
    <Button
      label={submitting ? "Saving…" : "Save"}
      onPress={handleSave}
      variant="primary"
      size="sm"
      disabled={!isDirty || submitting}
      loading={submitting}
      accessibilityLabel="Save brand changes"
    />
  );

  return (
    <View style={styles.host}>
      <View style={styles.barWrap}>
        <TopBar
          leftKind="back"
          title="Edit brand"
          onBack={handleBackPress}
          rightSlot={saveButton}
        />
      </View>

        <ScrollView
          ref={scrollRef}
          scrollEnabled={!linkDragActive}
          contentContainerStyle={[
            styles.scroll,
            { paddingBottom: space[7] + Math.max(insets.bottom, space[4]) },
          ]}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
        >
          {/* SECTION A — Photo card (read-mostly with TRANSITIONAL upload).
              Avatar + pencil-button overlay are wrapped in a relative-
              positioned View so the absolute-positioned pencil anchors
              against the avatar's bounding box. The Avatar primitive
              itself stays atomic (no children prop) per kit discipline.
              ORCH-1256 — the anchor View wraps the card (GlassCard doesn't
              forward onLayout); as the first content child its y ≈ 0. */}
          <View onLayout={handleSectionLayout("photo")}>
          <GlassCard variant="elevated" padding={space[6]}>
            <View style={styles.photoBlock}>
              <View style={styles.heroAvatarWrap}>
                {/* ORCH-0807 — read photo from draft so the just-uploaded
                    avatar renders immediately on pick success (the draft
                    is updated by handleAvatarPicked before DB persistence
                    via the existing Save flow). */}
                <Avatar
                  name={brand.displayName}
                  size="hero"
                  photo={draft.photo}
                />
                <Pressable
                  onPress={handlePhotoEdit}
                  accessibilityRole="button"
                  accessibilityLabel="Edit brand photo"
                  style={styles.photoEditBtn}
                  hitSlop={6}
                >
                  <Icon name="edit" size={14} color={color.ink} />
                </Pressable>
              </View>
              <View style={styles.slugRow}>
                <Text style={styles.slugText}>
                  <Text style={styles.slugValue}>
                    {brandPublicUrl(brand.slug).replace(/^https?:\/\//, "")}
                  </Text>
                </Text>
                <Icon name="shield" size={12} color={color.text3} />
              </View>
              {/* Cycle 17e-A: slug locked per I-17 + trg_brands_immutable_slug */}
              <Text style={styles.slugLockedHelper}>
                URL is locked when the brand is created.
              </Text>
            </View>
          </GlassCard>
          </View>

          {/* SECTION B — About */}
          <Text
            style={styles.sectionLabel}
            onLayout={handleSectionLayout("about")}
          >
            ABOUT
          </Text>
          <View style={styles.fieldsCol}>
            <Input
              variant="text"
              value={draft.displayName}
              onChangeText={(v) => setDraft({ ...draft, displayName: v })}
              placeholder="Brand name"
              accessibilityLabel="Display name"
              clearable
            />
            <View>
              <Input
                variant="text"
                value={draft.tagline ?? ""}
                onChangeText={(v) => setDraft({ ...draft, tagline: boundedWebsiteTagline(v) })}
                placeholder="Short tagline"
                accessibilityLabel="Tagline"
                maxLength={WEBSITE_TAGLINE_MAX}
                testID="brand-tagline"
                clearable
              />
              <Text
                style={styles.taglineCounter}
                accessibilityLabel={`${Array.from(draft.tagline ?? "").length} of ${WEBSITE_TAGLINE_MAX} characters`}
                testID="brand-tagline-counter"
              >
                {Array.from(draft.tagline ?? "").length} / {WEBSITE_TAGLINE_MAX}
              </Text>
            </View>
            <InlineTextArea
              value={draft.bio ?? ""}
              onChangeText={(v) => setDraft({ ...draft, bio: v })}
              placeholder="Tell people about your brand"
              accessibilityLabel="Bio / description"
            />
          </View>

          {/* SECTION B-1.5 — Brand cover (ORCH-0805).
              The 6-swatch hue picker was removed; covers now flow through
              BrandCoverPickerSheet (Upload / Pexels / GIPHY). The hue value
              persists in DB as a fallback render when no media URL is set.
              Preview renders the media URL when present, the hue when not. */}
          <Text
            style={styles.sectionLabel}
            onLayout={handleSectionLayout("cover")}
          >
            BRAND COVER
          </Text>
          <View style={styles.fieldsCol}>
            <View style={styles.coverPreviewWrap}>
              {/* ORCH-1298 — the brand cover preview must be VIDEO-capable. A
                  video cover's coverMediaUrl is a Bunny …/play_{720,1080}p.mp4 that a
                  plain Image cannot render → the preview came up empty after a
                  video upload. EventCoverMedia handles image / gif / video /
                  empty in ONE component — the shared pattern already used by
                  every other authoring surface (event / trip / venue /
                  experience). Pause the inline player while the picker sheet
                  (which shows its own live preview) is open. */}
              <EventCoverMedia
                hue={draft.coverHue}
                mediaUrl={draft.coverMediaUrl ?? null}
                mediaType={draft.coverMediaType ?? null}
                radius={radius.md}
                label="cover"
                height={120}
                muted={true}
                autoplay={!coverPickerVisible}
                playbackActive={!coverPickerVisible}
                showAudioControl={
                  draft.coverMediaType === "video" && !coverPickerVisible
                }
              />
            </View>
            <Text style={styles.kindHint}>
              This shows up at the top of your public brand page.
            </Text>
            <View style={styles.coverCtaRow}>
              <Button
                label={
                  typeof draft.coverMediaUrl === "string" &&
                  draft.coverMediaUrl.length > 0
                    ? "Change cover"
                    : "Add cover"
                }
                onPress={handleOpenCoverPicker}
                variant="secondary"
                size="md"
                leadingIcon="upload"
              />
            </View>
          </View>

          <Text
            style={styles.sectionLabel}
            onLayout={handleSectionLayout("theme")}
          >
            PUBLIC PAGE THEME
          </Text>
          <View style={styles.fieldsCol}>
            {/* #1022 M6 — scope="brand": the brand's own theme occupies the
                brandTheme slot and there is no offering override above it.
                Theme continues to flow draft.theme -> onSave(draft) ->
                computeDirtyFieldsPatch, which already diffs it minimally.
                Do NOT add a separate write path here — brands are a different
                table with an already-correct path. */}
            <ThemeControlRow
              value={draft.theme}
              onChange={handleBrandThemeChange}
              scope="brand"
              onPress={() => setThemeSheetOpen(true)}
              testID="brand-theme-control-row"
            />
          </View>

          <Text
            style={styles.sectionLabel}
            onLayout={handleSectionLayout("address")}
          >
            ADDRESS
          </Text>
          <View style={styles.fieldsCol}>
            {/* #3355 P5 (C3) — the same structured address search as brand
                creation: a pick writes address, city, country and the point
                together, so city/country can no longer go stale here. */}
            <React.Suspense fallback={null}>
            <LazyBrandEditAddressField
              address={draft.address}
              city={draft.city}
              countryCode={draft.countryCode}
              lat={draft.lat}
              lng={draft.lng}
              onChange={(patch) => {
                setDraft((current) =>
                  current === null ? current : { ...current, ...patch },
                );
                // #3355 — an empty phone box follows the new address's
                // country on every pick; a typed number never moves. Reads
                // the LATEST box (a free-text address places after a lookup,
                // by which time the host may have typed a number).
                if (patch.countryCode === undefined) return;
                const phoneText = latestPhoneTextRef.current;
                const follow = brandPhoneCountryAfterAddressPick(
                  phoneText,
                  patch.countryCode,
                  PHONE_COUNTRIES,
                );
                if (follow === null) return;
                setPhoneEdit({
                  text: phoneText,
                  countryIso: follow.iso,
                  countrySource: follow.countrySource,
                });
              }}
              testID="brand-edit-address"
            />
            </React.Suspense>
            <Text style={styles.kindHint}>
              Optional. We&apos;ll use this to pre-fill venues for any experiences you publish, and to show your address on your public page.
            </Text>
          </View>

          {/* #3355 Wave A (A4, D5a) — the brand's time zone. Ari's "Time zone"
              handoff opens this section (?section=timezone). */}
          <Text
            style={styles.sectionLabel}
            onLayout={handleSectionLayout("timezone")}
          >
            TIME ZONE
          </Text>
          <View style={styles.fieldsCol}>
            <React.Suspense fallback={null}>
              <LazyBrandEditTimezoneField
                value={draft.defaultTimezone}
                onChange={(zone) =>
                  setDraft((current) =>
                    current === null ? current : { ...current, defaultTimezone: zone },
                  )
                }
                testID="brand-edit-timezone"
              />
            </React.Suspense>
            <Text style={styles.kindHint}>
              Used for your events&apos; times and when discounts start and end.
            </Text>
          </View>

          {/* #4928 S2 — the brand default for Checkout reminders (opens ?section=checkout-reminders). */}
          <Text style={styles.sectionLabel}>CHECKOUT REMINDERS</Text>
          <View style={styles.fieldsCol}>
            <React.Suspense fallback={null}>
              <LazyCheckoutRemindersEntryRow
                brandId={brand.id}
                eventId={null}
                guard={guardLeave}
                testID="brand-checkout-reminders-row"
              />
            </React.Suspense>
          </View>

          {/* SECTION C — Contact */}
          <Text
            style={styles.sectionLabel}
            onLayout={handleSectionLayout("contact")}
          >
            CONTACT
          </Text>
          <View style={styles.fieldsCol}>
            <Input
              variant="email"
              value={draft.contact?.email ?? ""}
              onChangeText={(v) => {
                setDraft({ ...draft, contact: { ...draft.contact, email: v } });
                if (contactEmailError !== null) setContactEmailError(null);
              }}
              placeholder="hello@yourbrand.com"
              leadingIcon="mail"
              accessibilityLabel="Contact email"
              clearable
              error={contactEmailError}
              errorId="brand-edit-contact-email-error"
            />
            <Input
              variant="phone"
              value={phoneEdit?.text ?? openedPhone.localText}
              onChangeText={(v) => {
                setPhoneEdit({
                  text: v,
                  countryIso: phoneEdit?.countryIso ?? openedPhone.countryIso,
                  countrySource:
                    phoneEdit?.countrySource ?? openedPhone.countrySource,
                });
                if (contactPhoneError !== null) setContactPhoneError(null);
              }}
              // issue #3380 — the country the number was saved under, then the
              // brand's own country, then the field's default. Never a fixed
              // UK flag over a number saved for somewhere else.
              defaultCountryIso={openedPhone.countryIso}
              // #3355 — once edited, the chip shows the edit's country, so an
              // address pick that moves an EMPTY box's country (see the
              // address field above) moves the chip too. Untouched, the chip
              // keeps the country it opened on.
              countryIso={phoneEdit?.countryIso}
              onCountryChange={(country) => {
                setPhoneEdit({
                  text: phoneEdit?.text ?? openedPhone.localText,
                  countryIso: country.iso,
                  countrySource: "picked",
                });
                if (contactPhoneError !== null) setContactPhoneError(null);
              }}
              // issue #3380 rework 2 — no flag until somebody chose a country.
              countryPlaceholder={
                (phoneEdit?.countrySource ?? openedPhone.countrySource) ===
                "fallback"
                  ? BRAND_PHONE_CHOOSE_COUNTRY_LABEL
                  : undefined
              }
              placeholder="Phone number"
              accessibilityLabel="Contact phone"
              error={contactPhoneError}
              errorId="brand-edit-contact-phone-error"
            />
            <Text style={styles.kindHint}>
              Your email and phone stay private. Mingla uses them for reminders about waiting enquiries.
            </Text>
            {/* #4111 — "Let guests message us" (brands.enquiries_enabled). */}
            <GlassCard variant="base" padding={space[4]}>
              <View style={styles.toggleRow}>
                <View style={styles.toggleTextCol}>
                  <Text style={styles.toggleLabel}>Let guests message us</Text>
                  <Text style={styles.toggleSub}>
                    Guests can send your team a message from your brand page and the Mingla app. Replies happen in Messages.
                  </Text>
                </View>
                <InlineToggle
                  value={enquiriesEnabled}
                  onPress={() =>
                    setDraft({ ...draft, enquiriesEnabled: !enquiriesEnabled })
                  }
                  accessibilityLabel="Let guests message us"
                />
              </View>
            </GlassCard>
          </View>

          {/* SECTION D — Social links */}
          <Text
            style={styles.sectionLabel}
            onLayout={handleSectionLayout("social")}
          >
            SOCIAL LINKS
          </Text>
          <View style={styles.fieldsCol}>
            <Input
              variant="text"
              value={draft.links?.website ?? ""}
              onChangeText={(v) =>
                setDraft({ ...draft, links: { ...draft.links, website: v } })
              }
              placeholder="Paste your website link here"
              leadingIcon="globe"
              accessibilityLabel="Website link"
              clearable
            />
            <Input
              variant="text"
              value={draft.links?.instagram ?? ""}
              onChangeText={(v) =>
                setDraft({ ...draft, links: { ...draft.links, instagram: v } })
              }
              placeholder="Paste your Instagram link here"
              leadingIcon="instagram"
              accessibilityLabel="Instagram link"
              clearable
            />
            <Input
              variant="text"
              value={draft.links?.tiktok ?? ""}
              onChangeText={(v) =>
                setDraft({ ...draft, links: { ...draft.links, tiktok: v } })
              }
              placeholder="Paste your TikTok link here"
              leadingIcon="tiktok"
              accessibilityLabel="TikTok link"
              clearable
            />
            <Input
              variant="text"
              value={draft.links?.x ?? ""}
              onChangeText={(v) =>
                setDraft({ ...draft, links: { ...draft.links, x: v } })
              }
              placeholder="Paste your X link here"
              leadingIcon="x"
              accessibilityLabel="X (Twitter) link"
              clearable
            />
            <Input
              variant="text"
              value={draft.links?.facebook ?? ""}
              onChangeText={(v) =>
                setDraft({ ...draft, links: { ...draft.links, facebook: v } })
              }
              placeholder="Paste your Facebook link here"
              leadingIcon="facebook"
              accessibilityLabel="Facebook link"
              clearable
            />
            <Input
              variant="text"
              value={draft.links?.youtube ?? ""}
              onChangeText={(v) =>
                setDraft({ ...draft, links: { ...draft.links, youtube: v } })
              }
              placeholder="Paste your YouTube link here"
              leadingIcon="youtube"
              accessibilityLabel="YouTube link"
              clearable
            />
            <Input
              variant="text"
              value={draft.links?.linkedin ?? ""}
              onChangeText={(v) =>
                setDraft({ ...draft, links: { ...draft.links, linkedin: v } })
              }
              placeholder="Paste your LinkedIn link here"
              leadingIcon="linkedin"
              accessibilityLabel="LinkedIn link"
              clearable
            />
            <Input
              variant="text"
              value={draft.links?.threads ?? ""}
              onChangeText={(v) =>
                setDraft({ ...draft, links: { ...draft.links, threads: v } })
              }
              placeholder="Paste your Threads link here"
              leadingIcon="threads"
              accessibilityLabel="Threads link"
              clearable
            />
          </View>

          {/* #4737 — YOUR LINKS: the host's own links, shown in the brand
              page's About tab. Part of `draft`, so dirty / Save / guard apply. */}
          <BrandCustomLinksSection
            links={draft.links?.custom ?? []}
            theme={draft.theme ?? null}
            onDragActiveChange={setLinkDragActive}
            onChange={(custom) =>
              setDraft((current) =>
                current === null
                  ? current
                  : {
                      ...current,
                      // Empty reads as "never set", so removing every link
                      // and adding it back is not a change; the save still
                      // writes [] (mapUiToBrandUpdatePatch).
                      links: {
                        ...current.links,
                        custom: custom.length > 0 ? custom : undefined,
                      },
                    },
              )
            }
            onMoveToSocial={(platform, url) =>
              setDraft((current) =>
                current === null
                  ? current
                  : { ...current, links: { ...current.links, [platform]: url } },
              )
            }
          />

          {/* SECTION E — Display */}
          <Text style={styles.sectionLabel}>DISPLAY</Text>
          <GlassCard variant="base" padding={space[4]}>
            <View style={styles.toggleRow}>
              <View style={styles.toggleTextCol}>
                <Text style={styles.toggleLabel}>Show attendee count</Text>
                <Text style={styles.toggleSub}>
                  Display live RSVP numbers on your public page.
                </Text>
              </View>
              <InlineToggle
                value={toggleValue}
                onPress={() =>
                  setDraft({ ...draft, displayAttendeeCount: !toggleValue })
                }
                accessibilityLabel="Show attendee count"
              />
            </View>
          </GlassCard>

          {/* Cycle 17e-A — Danger zone.
              Issue #1835 — owner-only: a brand_admin's delete is refused by the
              `brands` RLS policy, so the affordance is hidden rather than shown
              and then rejected. */}
          {onRequestDelete !== undefined && canDeleteBrand(brand, accountId) ? (
            <View style={styles.dangerZone}>
              <Text style={styles.dangerLabel}>Danger zone</Text>
              <Text style={styles.dangerHelper}>
                Deleting hides this brand from your list. Recoverable for 30
                days via support.
              </Text>
              <View style={styles.dangerCta}>
                <Button
                  label="Delete brand"
                  variant="ghost"
                  size="md"
                  leadingIcon="trash"
                  onPress={() => onRequestDelete(brand)}
                  accessibilityLabel="Delete this brand"
                />
              </View>
            </View>
          ) : null}
        </ScrollView>

      <ConfirmDialog
        visible={discardDialogVisible}
        onClose={handleDialogClose}
        onConfirm={handleDialogConfirm}
        variant="simple"
        destructive
        title="Discard changes?"
        description="Your edits won't be saved if you leave now."
        confirmLabel="Discard"
        cancelLabel="Keep editing"
      />

      <View style={styles.toastWrap} pointerEvents="box-none">
        <Toast
          visible={toast.visible}
          kind="info"
          message={toast.message}
          onDismiss={handleDismissToast}
        />
      </View>

      {/* ORCH-0989 — unified cover picker sheet (replaces BrandCoverPickerSheet).
          Mounted inside the parent host View per I-SUB-SHEET-INSIDE-PARENT;
          native Modal sibling mounts compete at the OS root layer. Brand video
          is now enabled via the generalized event_cover_video_jobs pipeline. */}
      {brand !== null && accountId !== null ? (
        <CoverPickerSheet
          visible={coverPickerVisible}
          onClose={handleCloseCoverPicker}
          target={{
            kind: "brand",
            brandId: brand.id,
            accountId,
            existingDescription: joinBrandDescription(brand.tagline, brand.bio),
          }}
          initial={{
            coverMediaUrl: draft?.coverMediaUrl ?? null,
            coverMediaPosterUrl: draft?.coverMediaPosterUrl ?? null,
            coverMediaType: draft?.coverMediaType ?? null,
            coverMediaProvider: null,
            coverMediaSourceUrl: null,
            coverMediaCredit: null,
            coverMediaCreditUrl: null,
            coverMediaAlt: null,
          }}
          onCoverChange={handleCoverPicked}
          onShowToast={fireToast}
        />
      ) : null}

      {/* ORCH-0807 — brand avatar picker (Upload only). Sibling of the
          cover picker; mounted inside the parent host View per the
          sub-sheet-inside-parent rule. */}
      {/* #3355 — the picker loads when the owner opens it, through the one
          lazy owner Ari's in-chat upload shares (#3493). */}
      {brand !== null && accountId !== null && avatarPickerVisible ? (
        <Suspense fallback={null}>
          <LazyBrandAvatarPickerSheet
            visible
            brandId={brand.id}
            accountId={accountId}
            existingDescription={joinBrandDescription(brand.tagline, brand.bio)}
            currentPhotoUrl={draft?.photo ?? null}
            onClose={handleCloseAvatarPicker}
            onPicked={handleAvatarPicked}
            onErrorToast={fireToast}
          />
        </Suspense>
      ) : null}

      {/* I-SUB-SHEET-INSIDE-PARENT — last JSX child of the root View. */}
      <ThemeSheet
        visible={themeSheetOpen}
        onClose={() => setThemeSheetOpen(false)}
        value={draft?.theme ?? null}
        onChange={handleBrandThemeChange}
        scope="brand"
        testID="brand-theme-sheet"
      />
    </View>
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
  kbWrap: {
    flex: 1,
  },
  scroll: {
    paddingHorizontal: space[4],
    paddingTop: space[2],
    gap: space[4],
  },
  // ORCH-1309 — cold-load resolving spinner host.
  resolvingHost: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },

  // Not-found state ------------------------------------------------------
  notFoundTitle: {
    fontSize: type.h1.fontSize,
    lineHeight: type.h1.lineHeight,
    fontWeight: type.h1.fontWeight,
    letterSpacing: type.h1.letterSpacing,
    color: color.text1,
    marginBottom: space[1],
  },
  notFoundBody: {
    fontSize: type.small.fontSize,
    lineHeight: type.small.lineHeight,
    color: color.text2,
    marginBottom: space[4],
  },
  notFoundBtnRow: {
    flexDirection: "row",
    marginTop: space[2],
  },

  // Photo card ----------------------------------------------------------
  photoBlock: {
    alignItems: "center",
  },
  // Wrapper around the Avatar primitive — relative-positioned so the
  // absolute pencil-edit button (sibling) anchors against the avatar's
  // bounding box. Replaces the prior `heroAvatar` inline composition.
  heroAvatarWrap: {
    position: "relative",
    marginBottom: space[2],
  },
  photoEditBtn: {
    position: "absolute",
    bottom: -4,
    right: -4,
    width: 32,
    height: 32,
    borderRadius: 999,
    backgroundColor: color.paper,
    borderWidth: 2,
    borderColor: color.line,
    alignItems: "center",
    justifyContent: "center",
  },
  slugText: {
    marginTop: space[1],
  },
  slugPrefix: {
    fontSize: type.caption.fontSize,
    lineHeight: type.caption.lineHeight,
    color: color.text3,
  },
  slugValue: {
    fontSize: type.caption.fontSize,
    lineHeight: type.caption.lineHeight,
    color: color.text1,
    fontWeight: "600",
  },

  // Section labels + fields ---------------------------------------------
  sectionLabel: {
    fontSize: type.caption.fontSize,
    lineHeight: type.caption.lineHeight,
    fontWeight: "700",
    letterSpacing: 1.4,
    color: color.text3,
    paddingHorizontal: space[1],
    paddingTop: space[2],
  },
  fieldsCol: {
    gap: space[2],
  },
  taglineCounter: {
    marginTop: 4,
    paddingHorizontal: space[1],
    textAlign: "right",
    fontSize: type.caption.fontSize,
    lineHeight: type.caption.lineHeight,
    color: color.text3,
  },

  kindHint: {
    fontSize: type.caption.fontSize,
    color: color.text3,
    marginTop: space[1],
    paddingHorizontal: space[1],
  },

  // Brand cover (ORCH-0805) ------------------------------------------
  coverPreviewWrap: {
    borderRadius: radius.md,
    overflow: "hidden",
    marginBottom: space[1],
    height: 120,
  },
  coverCtaRow: {
    flexDirection: "row",
    justifyContent: "center",
    marginTop: space[2],
  },

  // Display toggle row --------------------------------------------------
  toggleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[4],
  },
  toggleTextCol: {
    flex: 1,
    minWidth: 0,
  },
  toggleLabel: {
    fontSize: type.body.fontSize,
    lineHeight: type.body.lineHeight,
    fontWeight: "500",
    color: color.text1,
  },
  toggleSub: {
    fontSize: type.caption.fontSize,
    lineHeight: type.caption.lineHeight,
    color: color.text3,
    marginTop: 2,
  },

  // Toast ---------------------------------------------------------------
  toastWrap: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: space[7],
    paddingHorizontal: space[4],
  },

  // Cycle 17e-A — slug-locked hint
  slugRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    marginTop: space[1],
  },
  slugLockedHelper: {
    fontSize: type.caption.fontSize,
    lineHeight: type.caption.lineHeight,
    color: color.text3,
    marginTop: 2,
  },

  // Cycle 17e-A — danger zone for brand deletion (matches BrandProfileView pattern)
  dangerZone: {
    marginTop: space[7],
    paddingTop: space[6],
    paddingHorizontal: space[4],
    borderTopWidth: 1,
    borderTopColor: color.line,
    gap: space[2],
  },
  dangerLabel: {
    fontSize: type.caption.fontSize,
    lineHeight: type.caption.lineHeight,
    fontWeight: "700",
    letterSpacing: 1.4,
    textTransform: "uppercase",
    color: color.errorText,
  },
  dangerHelper: {
    fontSize: type.small.fontSize,
    lineHeight: type.small.lineHeight,
    color: color.text3,
  },
  dangerCta: {
    marginTop: space[1],
  },
});

export default BrandEditView;
