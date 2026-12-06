import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Image,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import type { ViewStyle } from "react-native";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { BedDouble, CalendarDays, Check, X } from "lucide-react-native";

import {
  radius,
  optionCardMinHeight,
  optionCardMinWidth,
  stayEditorFormMaxWidth,
  stayEditorSummaryMinWidth,
  stayEditorSummaryWidth,
  stayFieldNumMaxWidth,
  stayFieldNumMinWidth,
  stayFieldPairMinWidth,
  stayInventoryMaxWidth,
  stayProseMaxWidth,
  suiteFormMaxWidth,
  color,
  space,
  scrim,
  type,
} from "../../constants/designSystem";
import { useBrandDiscoveryCurrency } from "../../hooks/useBrandDiscoveryCurrency";
import { useResponsiveLayout } from "../../hooks/useResponsiveLayout";
import { useUnsavedChangesGuard } from "../../hooks/useUnsavedChangesGuard";
import {
  stayInventoryKeys,
  useStayInventory,
} from "../../hooks/useStayInventory";
import {
  bulkCreateStayOfferings,
  changeStayOfferingStatus,
  createStayOffering,
  attachStayOfferingMedia,
  manageStayInventory,
  materializeStayPlaceWindows,
  replaceStayOfferingFees,
  replaceStayUnits,
  removeStayOfferingMedia,
  setStayOfferingPolicy,
  setStayOfferingPrice,
  updateStayOffering,
  upsertStayPlaceSchedule,
  upsertStayPlaceWindows,
  upsertStayRoomNights,
} from "../../services/stayInventoryService";
import {
  activeUnitNames,
  inventoryBasisFor,
  planStayUnitSave,
} from "./stayUnitSavePlan";
import {
  pickStayOfferingPhotos,
  stayOfferingMediaUrl,
  uploadStayOfferingPhoto,
} from "../../services/stayMediaService";
import type {
  CreateStayOfferingInput,
  StayBookingMode,
  StayInventorySnapshot,
  StayMediaInput,
  StayOfferingKind,
  StayOfferingRecord,
} from "../../types/stayInventory";
import {
  formatCurrency,
  majorFromMinor,
  minorFromMajor,
} from "../../utils/currency";
import { randomId } from "../../utils/randomId";
import { ScrollView } from "../../wrappers/SmartScrollView";
import { Button } from "../ui/Button";
import { CHIP_MAX_COUNT, ChipInput } from "../ui/ChipInput";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { DateField } from "../ui/DateField";
import type { IconName } from "../ui/Icon";
import { GlassCard } from "../ui/GlassCard";
import { Input } from "../ui/Input";
import { NameBuilder } from "../ui/NameBuilder";
import { OptionCard } from "../ui/OptionCard";
import { Sheet } from "../ui/Sheet";
import { StayActionBar } from "./StayActionBar";
import { StayChipRow } from "./StayChipRow";
import {
  StayRemoveRoomTypeCard,
  StayRoomUnitsPanel,
  type StayRoomNameChange,
} from "./StayRoomUnitsPanel";
import {
  STAY_EDITOR_DISCARD_COPY,
  STAY_PAGE_BOTTOM_PAD,
  STAY_SPACING,
  resolveStayEditorClose,
  stayEditorTitle,
  type StayEditorCloseSource,
} from "./stayLayoutContracts";
import {
  matchesStayInventoryFilter,
  stayDraftReadiness,
  stayUnitMatchChips,
  stayEditorLifecycleCopy,
  stayOfferingReadinessErrors,
  type StayInventoryFilter,
} from "./stayInventoryPresentation";
import {
  buildStayPlaceSchedule,
  stayRoomNightCalendarKey,
  type StayPlaceScheduleMode,
} from "./stayAvailabilityContracts";
import { describeUserFacingError } from "../../utils/paidPublishGuards";
import { stayMutationCopy } from "./stayMutationCopy";
import {
  STAY_TEXT_LIMITS,
  stayBulkNamesStillToCreate,
  stayCharCounter,
  stayDraftLengthProblems,
  stayLengthProblemCopy,
  emptyStayPendingText,
  STAY_AMENITY_CAP_ERROR,
  stayAmenityCapCopy,
  stayCommitPendingAmenity,
  stayOfferingDraftKey,
  stayPendingSignature,
  type StayOfferingDraftFields,
  type StayPendingText,
} from "./stayOfferingDraft";
import { endStayDraft } from "./stayDraftStorage";
import { useStayOfferingDraft } from "./useStayOfferingDraft";
import {
  latestStayOwnRecord,
  noteStayOwnWrite,
  stayOwnRunReaches,
  subscribeStayOwnWrites,
} from "./stayOwnWrites";

const FILTERS: readonly { id: StayInventoryFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "room", label: "Rooms" },
  { id: "place", label: "Places" },
  { id: "draft", label: "Draft" },
  { id: "live", label: "Live" },
  { id: "paused", label: "Paused" },
];

const asPositiveInteger = (value: string, fallback = 1): number => {
  const parsed = Number.parseInt(value, 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
};

/**
 * #1501 §9 — the list normaliser. `amenities` / `bulkNames` / `unitNames` are
 * `string[]` in component state now (they used to be newline/comma strings
 * parsed by `splitList`), but the SHAPE emitted to the server is unchanged:
 * trimmed, de-duplicated, empties dropped, order preserved. `makeOffering`'s
 * `CreateStayOfferingInput` is byte-identical for identical operator input.
 *
 * Side benefit: an amenity that CONTAINS a comma ("bed, sofa and desk") used to
 * split into two on load, because `existing.amenities` was seeded with
 * `.join(", ")` and re-split. Arrays never round-trip through a delimiter.
 */
const normalizeList = (values: readonly string[]): string[] => [
  ...new Set(values.map((item) => item.trim()).filter(Boolean)),
];

// #4718 — the refusal copy lives in `stayMutationCopy.ts`, where it is proved,
// and only a real transport failure mentions the connection.
const mutationCopy = stayMutationCopy;

/**
 * #1501 §3 — THE TERMINOLOGY CONTRACT. Approved by Seth 2026-08-03, verbatim.
 *
 * Seth's report was blunt: "the terminology on the add form — don't know what
 * it means. I need to understand it." Every toggle pair used to be bare jargon
 * with zero helper text (Single/Bulk, Instant/Request, Interchangeable/Named
 * units, Exclusive units/Shared capacity, Public/Overnight guests only), and
 * the underlying meaning existed only in the source.
 *
 * These strings ARE the fix. They are a contract, not a suggestion — a silent
 * revert to jargon fails `stayTerminology.issue1501.test.ts`. Nothing here
 * changes what the server stores; the data contract is byte-identical.
 */
interface OptionCopy {
  readonly label: string;
  readonly helper: string;
  /** Concrete instance of the abstraction. Omitted where it would be noise. */
  readonly example?: string;
}

type StayChoiceId =
  | "room"
  | "place"
  | "addOne"
  | "addSeveral"
  | "instant"
  | "request"
  | "bookedWhole"
  | "sharedSpots"
  | "interchangeable"
  | "named"
  | "publicAccess"
  | "overnightOnly";

const STAY_CHOICE_COPY: Record<StayChoiceId, OptionCopy> = {
  room: {
    label: "Room",
    helper: "A space with a bed, booked by the night.",
    example: "Ocean-view double, Suite 4",
  },
  place: {
    label: "Place",
    helper: "Any other space guests can reserve — no bed involved.",
    example: "Pool cabana, spa room, private dining table",
  },
  addOne: {
    label: "Add one",
    helper: "Create a single Room or Place.",
  },
  addSeveral: {
    label: "Add several",
    helper:
      "Create many at once. They share every setting below — only the names differ.",
    example: "20 rooms in one go",
  },
  instant: {
    label: "Confirmed instantly",
    helper: "The guest books and it’s theirs straight away. You do nothing.",
  },
  request: {
    label: "You approve first",
    helper:
      "The guest asks; it’s held for you until you say yes in Reservations.",
  },
  bookedWhole: {
    label: "Booked whole",
    helper: "One booking takes the entire space. Nobody else is in it.",
    example: "a cabana one group has to themselves",
  },
  sharedSpots: {
    label: "Shared by the spot",
    helper: "You sell individual spots until the space is full.",
    example: "10 yoga mats sold as 10 separate bookings",
  },
  interchangeable: {
    label: "Any one will do",
    helper:
      "You have several identical ones. Mingla gives the guest whichever is free.",
    example: "8 identical standard doubles",
  },
  named: {
    label: "Each one is named",
    helper:
      "Every one has its own name or number, and Mingla tracks exactly which the guest gets.",
    example: "Room 101, Room 102, Room 103",
  },
  publicAccess: {
    label: "Anyone can book",
    helper:
      "Shows to everyone on Mingla, whether they’re staying with you or not.",
  },
  overnightOnly: {
    label: "Only guests staying here",
    helper:
      "Hidden from the public. Bookable only by someone who already has a room here.",
  },
};

/** Field labels + the helper sentence that explains each one (#1501 §3). */
const STAY_FIELD_COPY = {
  name: {
    label: "Name",
    helper: "What guests will see in search and on the booking page.",
  },
  names: {
    label: "Names",
    helper:
      "One per name — build them with the pattern below, or type your own.",
  },
  description: {
    label: "Description",
    helper:
      "What the guest is actually getting. Two or three lines is plenty.",
  },
  amenities: {
    label: "What’s included",
    helper: "Tap what this has. Type anything else and press enter.",
  },
  quantity: {
    label: "How many you have",
    helper: "The number of identical ones you can sell for the same night.",
    /**
     * A cabana is not sold by the night. Kind-aware exactly like Price is
     * ("Price per night" / "Price per booking") — the approved table carries one
     * helper because it was written for Rooms, and reading it on a Place was
     * simply wrong on screen.
     */
    placeHelper: "The number of identical ones you can sell at the same time.",
    /** D-5: when each one is named, the count is the name count. */
    derivedHelper: "Set by the names below.",
  },
  capacity: {
    label: "Total spots",
    helper: "The most people who can share this space at the same time.",
  },
  maxGuests: {
    label: "Guests per booking",
    helper: "The most people allowed on one booking.",
  },
  unitNames: {
    label: "Name each one",
    helper: "Every unit needs its own name.",
  },
  price: {
    label: "Price per night",
    placeLabel: "Price per booking",
    helper: "What one booking costs before extra charges and tax.",
  },
  feeLabel: {
    label: "Extra charge name",
    helper:
      "One extra charge added to every booking. Leave both blank if you don’t have one.",
  },
  feeAmount: {
    label: "Extra charge amount",
    helper: "Added on top of the price, shown to the guest as its own line.",
  },
  policy: {
    label: "Cancellation policy",
    helper: "In your own words. Guests read this before they pay.",
  },
  noShow: {
    label: "If a guest never turns up, refund",
    helper:
      "0 means you keep the full amount. 100 means they get everything back.",
  },
} as const;

/**
 * #1532 §5 — THE AVAILABILITY SCREEN'S VOCABULARY.
 *
 * This screen was the one place #1501's terminology contract never reached, and
 * it showed: "Sellable rooms", "Stop sell / blackout" and "Price override" are
 * hotel-trade jargon that this product defines nowhere, sitting one tap away
 * from a form that had just explained everything in plain English. It also
 * ended with a sentence describing the SERVER's validation order to a hotelier.
 *
 * Same contract shape as `STAY_FIELD_COPY` / `STAY_CHOICE_COPY`: one table, so
 * a term cannot drift between the label, the helper and the hint.
 */
const STAY_AVAILABILITY_COPY = {
  openRooms: {
    label: "Rooms open that night",
    helper: "How many of this Room a guest can book for each night in the range.",
  },
  price: {
    label: "Price for these nights",
    helper: "Overrides the saved price, for this date range only. Leave blank to keep it.",
  },
  open: {
    label: "Open for booking",
    helper: "Guests can book these dates at the price above.",
  },
  closed: {
    label: "Closed",
    helper:
      "Nobody new can book these nights. Bookings you already have are not affected.",
  },
} as const;

/**
 * #1501 §4.1 — kind-aware quick adds for "What's included". A hotelier should
 * be tapping, not typing, for the twenty things every room has.
 */
const ROOM_AMENITIES: readonly string[] = [
  "Wi-Fi",
  "Air conditioning",
  "Ensuite",
  "Balcony",
  "Sea view",
  "Accessible entrance",
  "Kitchenette",
  "TV",
  "Safe",
  "Workspace",
];

/** The same idea for a Place: no bed, so the vocabulary is different. */
const PLACE_AMENITIES: readonly string[] = [
  "Wi-Fi",
  "Shade",
  "Sun loungers",
  "Towels",
  "Outdoor shower",
  "Accessible entrance",
  "Private entrance",
  "Sound system",
  "Heating",
  "Table service",
];

/**
 * "Every unit needs its own name. You have {n} to name." — the count is live,
 * so the operator always knows how far through the list they are.
 */
const unitNamesHelper = (count: number): string =>
  `${STAY_FIELD_COPY.unitNames.helper} You have ${count} to name.`;

/**
 * One glyph per approved term. Icons carry no meaning on their own — they are a
 * recognition aid on a form an operator fills 40 times in a row.
 *
 * These are names from the IN-APP `Icon` roster, NOT `lucide-react-native`, and
 * that is a bundle-budget requirement rather than a preference. On web the
 * lucide shim deep-`require`s every registered glyph at module scope and lands
 * in Metro's EAGER `__common` chunk, so a glyph registered for this editor is
 * downloaded by every business-web visitor before anything renders — even
 * though the editor is behind a lazy route. Registering 10 lucide glyphs here
 * cost 8,746 eager bytes and blew the ORCH-1083 budget. `Icon`'s 69 SVG glyphs
 * are already in `__common` (Button depends on it), so these cost nothing.
 */
const STAY_CHOICE_ICON: Record<StayChoiceId, IconName> = {
  room: "home",
  place: "location",
  addOne: "plus",
  addSeveral: "grid",
  instant: "flash",
  // The guest asks and it waits for you — an inbox, not a lightning bolt.
  request: "inbox",
  bookedWhole: "shield",
  sharedSpots: "users",
  // "Any one will do" — the units are interchangeable.
  interchangeable: "swap",
  named: "tag",
  publicAccess: "globe",
  // Bookable only by someone who already holds a reservation here.
  overnightOnly: "ticket",
};

/**
 * #1501 §3 — an explained choice, rendered as the shared `OptionCard`. The copy
 * comes from ONE contract table, so a term can never drift between the label,
 * the helper and the screen-reader hint.
 */
function ChoiceCard({
  id,
  selected,
  onPress,
  testID,
  disabled = false,
}: {
  id: StayChoiceId;
  selected: boolean;
  onPress: () => void;
  testID: string;
  disabled?: boolean;
}): React.ReactElement {
  const copy = STAY_CHOICE_COPY[id];
  return (
    <OptionCard
      label={copy.label}
      helper={copy.helper}
      example={copy.example}
      icon={STAY_CHOICE_ICON[id]}
      selected={selected}
      onPress={onPress}
      disabled={disabled}
      testID={testID}
    />
  );
}

/**
 * #1501 §5 — THE EDITOR'S DESKTOP GEOMETRY, in one place.
 *
 * Returns the COMPLETE style objects the editor applies — never an override
 * that sets a key to `undefined`, because react-native-web keeps the base
 * style's atomic class in the DOM and the cap silently survives (that is
 * exactly how #1484 shipped broken). Callers SELECT between whole objects.
 *
 * `showRail` is a CONTAINER query, not a viewport query. The Stay workspace is
 * ~252pt narrower than the viewport: at a 1440 viewport there are ~1156pt of
 * container, and 760 + 32 + 320 = 1112 fits with 44 to spare; at 1280 there are
 * ~996 and it does not, so the summary stacks above the CTA instead. Nothing is
 * lost, only reflowed.
 *
 * Exported so the web-resolver proof can render THESE EXACT OBJECTS through the
 * real react-native-web style compiler. A `ReactDOMServer.renderToStaticMarkup`
 * pass never fires `onLayout`, so the split branch is otherwise unreachable
 * from an SSR render — and a width contract that is only checked by
 * react-test-renderer is the #1484 blind spot all over again.
 */
export function stayEditorLayout(input: {
  isWideDesktop: boolean;
  containerWidth: number;
}): {
  showRail: boolean;
  page: ViewStyle;
  body: ViewStyle;
  formColumn: ViewStyle;
  rail: ViewStyle;
} {
  const showRail =
    input.isWideDesktop && input.containerWidth >= stayEditorSummaryMinWidth;
  if (!input.isWideDesktop) {
    return {
      showRail: false,
      page: styles.page,
      body: styles.editorStack,
      formColumn: styles.formColumn,
      rail: styles.summaryRailInRow,
    };
  }
  if (!showRail) {
    return {
      showRail: false,
      page: styles.pageForm,
      body: styles.editorStack,
      formColumn: styles.formColumn,
      rail: styles.summaryRailInRow,
    };
  }
  return {
    showRail: true,
    page: styles.pageEditorSplit,
    body: styles.editorSplitRow,
    formColumn: styles.formColumnInRow,
    rail: styles.summaryRailInRow,
  };
}

/**
 * #1501 §2 — the six sections, in the order a hotelier reasons: what it is ->
 * how guests book it -> how many -> what it costs -> photos. One long
 * undifferentiated stack of inputs was the second thing Seth flagged.
 */
const STAY_SECTION_COPY = {
  start: {
    title: "Start here",
    caption: "Two quick choices, then the details.",
  },
  identity: {
    title: "What it is",
    caption: "The part guests read before they book.",
  },
  booking: {
    title: "How guests book it",
    caption: "Who can book, and what happens when they do.",
  },
  inventory: {
    title: "How many you have",
    caption: "Your inventory for one date.",
  },
  money: {
    title: "What it costs",
    caption: "Prices and rules guests see before they pay.",
  },
  photos: {
    title: "Photos",
    caption: "The first one becomes the cover.",
  },
} as const;

function Section({
  title,
  caption,
  testID,
  children,
}: {
  title: string;
  caption: string;
  testID: string;
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <View style={styles.section} testID={testID}>
      {/* #1532 §4 — title and caption are ONE unit at 2pt; the 8pt below the
          block is what separates them from the card. */}
      <View style={styles.sectionHead}>
        {/* A real heading, so a screen reader can jump between the six sections
            instead of walking every field. */}
        <Text
          accessibilityRole="header"
          accessibilityLabel={`${title}. ${caption}`}
          style={styles.sectionTitle}
        >
          {title}
        </Text>
        <Text style={styles.sectionCaption}>{caption}</Text>
      </View>
      {/* #1532 §4 — `contentStyle`, NOT `style`. On `style` this gap landed on
          `GlassChrome`'s outer node, whose only in-flow child is the clip view
          (L1-L4 are absoluteFill), so a gap with one child spaced NOTHING and
          two stacked fields rendered 0.0pt apart on a real device. */}
      <GlassCard variant="base" contentStyle={styles.form}>
        {children}
      </GlassCard>
    </View>
  );
}

function Choice({
  label,
  selected,
  onPress,
  testID,
  disabled = false,
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
  testID: string;
  disabled?: boolean;
}): React.ReactElement {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ checked: selected }}
      accessibilityLabel={label}
      onPress={onPress}
      disabled={disabled}
      testID={testID}
      style={[
        styles.choice,
        selected && styles.choiceActive,
        disabled && styles.choiceDisabled,
      ]}
    >
      <Text style={[styles.choiceText, selected && styles.choiceTextActive]}>
        {label}
      </Text>
    </Pressable>
  );
}

/**
 * #1501 §1 — the AXIS a field is laid out on. `styles.field` used to be ONE
 * style (`{ flex: 1, minWidth: 140 }`) applied in BOTH a row context (where
 * `flex: 1` shares the WIDTH — correct) and stacked in a column context (where
 * the identical declaration shares the HEIGHT — the overlap bug). There is no
 * single style that is right in both, so the axis is now a REQUIRED decision at
 * every call site and each style names the one context it is legal in.
 *
 *   stack — stacked directly in a column; carries NO flex-axis key at all.
 *   pair  — a TEXT field inside `styles.row`; grows into the leftover space.
 *   num   — a NUMERIC field inside `styles.row`; fixed basis, never grows.
 *
 * See invariant I-AXIS-SCOPED-FLEX.
 */
type FieldSpan = "stack" | "pair" | "num";

/** Complete, mutually exclusive measures — selected, never layered. */
function fieldSpanStyle(span: FieldSpan): ViewStyle {
  if (span === "pair") return styles.fieldPair;
  if (span === "num") return styles.fieldNum;
  return styles.fieldStack;
}

function LabeledInput({
  label,
  helper,
  span,
  value,
  onChangeText,
  placeholder,
  multiline = false,
  keyboardType,
  testID,
  editable = true,
  maxChars,
}: {
  label: string;
  /**
   * Always present (#1501 §1 field anatomy: label -> helper -> input -> error).
   * The helper sits ABOVE the input so the operator reads the explanation
   * before deciding what to type.
   */
  helper?: string;
  /** REQUIRED — a new field cannot compile without choosing an axis. */
  span: FieldSpan;
  value: string;
  onChangeText: (value: string) => void;
  placeholder: string;
  multiline?: boolean;
  keyboardType?: "default" | "numeric" | "decimal-pad";
  testID: string;
  editable?: boolean;
  /**
   * #4718 — the database's limit for this text. A counter appears from 80% of
   * it and turns to a warning past it. Deliberately NOT `maxLength`: a hard
   * cap silently cuts a pasted description, losing its end; the host keeps
   * all of it and trims it themselves, and the save says how much to cut.
   */
  maxChars?: number;
}): React.ReactElement {
  const counter =
    maxChars === undefined ? null : stayCharCounter(value.trim(), maxChars);
  return (
    // `-field` suffix: the WRAPPER carries the axis measure, and the axis
    // regression proof has to read the wrapper, not the input (#1501 §1.4).
    // Additive — every pre-existing testID is preserved verbatim on the input.
    <View style={fieldSpanStyle(span)} testID={`${testID}-field`}>
      {/* #1532 §4 — label + helper are ONE unit at 2pt. Before this the field
          used a single 4pt gap for BOTH label->helper and helper->input, so a
          field had no internal hierarchy: three lines, evenly spaced, none of
          them visibly belonging to another. */}
      <View style={styles.fieldLabelBlock}>
        <Text style={styles.label}>{label}</Text>
        {helper ? <Text style={styles.fieldHelper}>{helper}</Text> : null}
      </View>
      <TextInput
        accessibilityLabel={label}
        accessibilityHint={helper}
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={color.text3}
        keyboardType={keyboardType}
        multiline={multiline}
        editable={editable}
        style={[
          styles.input,
          multiline && styles.multiline,
          !editable && styles.inputDisabled,
        ]}
        testID={testID}
      />
      {counter ? (
        <Text
          accessibilityLiveRegion="polite"
          accessibilityLabel={`${counter.label} characters${counter.over ? ", too long" : ""}`}
          style={[styles.fieldHelper, styles.charCounter, counter.over && styles.warning]}
          testID={`${testID}-counter`}
        >
          {counter.label}
        </Text>
      ) : null}
    </View>
  );
}

interface OfferingEditorProps {
  brandId: string;
  venueId: string;
  existing?: StayOfferingRecord | null;
  canManageInventory: boolean;
  canManageFinance: boolean;
  /** The editor is DONE — a save landed. Never a user-initiated exit. */
  onClose: () => void;
  /**
   * #1532 §3 — a user-initiated exit. Routed through the parent's ONE dismissal
   * funnel (`resolveStayEditorClose`) rather than closing directly, because a
   * dirty draft has to raise the discard guard no matter which affordance the
   * operator reached for. Optional so the #1501 web-resolver proofs, which
   * mount `OfferingEditor` directly, keep compiling unchanged.
   */
  onRequestClose?: (source: StayEditorCloseSource) => void;
  /** Reports whether the draft holds unsaved work, for the same funnel. */
  onDirtyChange?: (dirty: boolean) => void;
  /** #4691 — opened from the Rooms list for one room ("Edit Room 101"): its search. */
  initialRoomQuery?: string;
}

/**
 * EXPORTED for the #1501 web-resolver regression proof only. The editor is
 * reached in the product exclusively through `StayInventoryManager`'s own
 * state; a `ReactDOMServer.renderToStaticMarkup` pass cannot press "Add", and a
 * react-test-renderer suite is structurally blind to react-native-web's class
 * resolution — which is exactly how #1484 shipped broken. Rendering the editor
 * directly through the REAL RNW style compiler is the only way to assert on the
 * CSS the browser actually applies.
 */
/**
 * #4718 — the form as a saved record shows it (a new room's defaults for
 * null). The editor opens with this, and "Start over" returns to it for the
 * record the host's own writes last left, never an older one.
 */
/** #4718 — what a name builder's "Starts with" shows until the host edits it. */
function stayNamePatternDefault(kind: StayOfferingKind): string {
  return kind === "room" ? "Room" : "Cabana";
}

function stayEditorFieldsFromRecord(
  record: StayOfferingRecord | null,
  currencyCode: string | null,
): StayOfferingDraftFields {
  const fee = record?.currentFees?.[0] ?? null;
  return {
    kind: record?.kind ?? "room",
    bulk: false,
    name: record?.name ?? "",
    bulkNames: [],
    description: record?.description ?? "",
    quantity: String(record?.quantity ?? 1),
    capacity: String(record?.capacity ?? 10),
    maxGuests: String(record?.max_guests ?? 2),
    price:
      record?.currentPrice && currencyCode
        ? String(
            majorFromMinor(
              record.currentPrice.amount_minor,
              record.currentPrice.currency_code,
            ),
          )
        : "",
    feeLabel: fee?.label ?? "",
    feeAmount:
      fee?.amount_minor && fee.currency_code
        ? String(majorFromMinor(fee.amount_minor, fee.currency_code))
        : "",
    policy: record?.currentPolicy?.cancellation_policy ?? "",
    noShowPercent: record?.currentPolicy
      ? String(record.currentPolicy.no_show_refund_basis_points / 100)
      : "0",
    amenities: record?.amenities ?? [],
    // #4691 — archived units are history, not rooms: only active names load.
    unitNames: record ? activeUnitNames(record) : [],
    confirmationMode: record?.confirmation_mode ?? "request",
    namedUnits: record?.unit_naming_mode === "named",
    sharedCapacity: record?.inventory_basis === "shared_capacity",
    overnightOnly: record?.access_scope === "overnight_guests_only",
    media: [],
    pending: emptyStayPendingText(),
  };
}

export function OfferingEditor({
  brandId,
  venueId,
  existing = null,
  canManageInventory,
  canManageFinance,
  onClose,
  onRequestClose,
  onDirtyChange,
  initialRoomQuery = "",
}: OfferingEditorProps): React.ReactElement {
  // #1484 — desktop gate ONLY via the canonical hook (I-DESKTOP-GATE-VIA-HOOK).
  const { isWideDesktop } = useResponsiveLayout();
  const queryClient = useQueryClient();
  const currency = useBrandDiscoveryCurrency(brandId);
  const currencyCode = currency.data?.currencyCode ?? null;
  const [opening] = useState(() =>
    stayEditorFieldsFromRecord(existing, currencyCode),
  );
  const [kind, setKind] = useState<StayOfferingKind>(opening.kind);
  const [bulk, setBulk] = useState(opening.bulk);
  const [name, setName] = useState(opening.name);
  const [bulkNames, setBulkNames] = useState<string[]>(opening.bulkNames);
  const [description, setDescription] = useState(opening.description);
  const [quantity, setQuantity] = useState(opening.quantity);
  const [capacity, setCapacity] = useState(opening.capacity);
  const [maxGuests, setMaxGuests] = useState(opening.maxGuests);
  const [price, setPrice] = useState(opening.price);
  const [feeLabel, setFeeLabel] = useState(opening.feeLabel);
  const [feeAmount, setFeeAmount] = useState(opening.feeAmount);
  const [policy, setPolicy] = useState(opening.policy);
  const [noShowPercent, setNoShowPercent] = useState(opening.noShowPercent);
  const [amenities, setAmenities] = useState<string[]>(opening.amenities);
  const [unitNames, setUnitNames] = useState<string[]>(opening.unitNames);
  const [confirmationMode, setConfirmationMode] = useState<StayBookingMode>(
    opening.confirmationMode,
  );
  const [namedUnits, setNamedUnits] = useState(opening.namedUnits);
  const [sharedCapacity, setSharedCapacity] = useState(opening.sharedCapacity);
  const [overnightOnly, setOvernightOnly] = useState(opening.overnightOnly);
  // #4718 — text typed into a name builder or the amenity box but not added
  // yet. Held here (not in the controls) so the device draft keeps it.
  const [pendingText, setPendingText] = useState<StayPendingText>(
    opening.pending,
  );
  const [media, setMedia] = useState<StayMediaInput[]>(opening.media);
  const [removedMediaIds, setRemovedMediaIds] = useState<string[]>([]);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [resultCopy, setResultCopy] = useState<string | null>(null);
  // #1501 §5 — the rail threshold is a CONTAINER query fed by `onLayout`, not a
  // viewport query. The Stay workspace is ~252pt narrower than the viewport, so
  // a viewport threshold would promise a rail that does not fit. 0 until the
  // first layout pass, which correctly means "no rail yet".
  const [editorWidth, setEditorWidth] = useState(0);

  // ── D-4 (APPROVED) ────────────────────────────────────────────────────────
  // "Add several" FORCES "Any one will do". Bulk + named units used to write
  // the IDENTICAL unit-name list into every one of the N offerings, because
  // `makeOffering` closes over one `parsedUnits`. That is a data trap, not a
  // feature — so the identity group is hidden in bulk and the mode is derived,
  // never read straight from state.
  const namedUnitsActive = namedUnits && !bulk;
  // ── D-5 (APPROVED) ────────────────────────────────────────────────────────
  // "How many you have" is DERIVED from the name count when each one is named,
  // and rendered read-only. The server already requires
  // `quantity === units.length`; deriving it deletes that error class.
  const derivedQuantity = namedUnitsActive
    ? String(normalizeList(unitNames).length)
    : quantity;
  // #1501 — the partial-failure banner is mirrored in a ref so `onSuccess`
  // reads THIS attempt's outcome instead of whatever the last render captured.
  const resultCopyRef = useRef<string | null>(null);
  const showResult = (copy: string | null): void => {
    resultCopyRef.current = copy;
    setResultCopy(copy);
  };
  // #4718 — set once the draft hook is called (below the dirty signature);
  // the save's callbacks run long after, so they always reach the live one.
  const commitDraftRef = useRef<() => void>(() => undefined);
  // #4718 — the version the host's own work sits on. It starts at the
  // version this editor opened with and moves ONLY when one of this editor's
  // own writes lands (a save step, a removed photo). The kept draft is
  // written against it, and the next save's first write checks it, so:
  // - a save that half landed (or a removed photo) never makes the host's
  //   draft look stale, and retrying sends the version their own write made;
  // - someone else's newer version (a refetch, another device) never moves
  //   it, so their change is caught as a conflict and a restore never
  //   silently overwrites it.
  // Each landed snapshot also goes into the cache straight away, so the list
  // (and the next open's `existing`) is at that version even if the network
  // drops before the save finishes.
  // The whole record, not only its version: a retry plans its remaining
  // unit changes and photos against what the host's own writes left (a
  // half-landed switch to pooled rooms, a photo already attached), never
  // against the record the editor opened with.
  // A save keeps running after a remount (react-query does not cancel it),
  // so its writes are also logged outside React (`stayOwnWrites`): a
  // remounted editor starts from, and follows, every write its own earlier
  // instance lands, and only those.
  const [openingOwnRecord] = useState<StayOfferingRecord | null>(() => {
    if (!existing) return null;
    const own = latestStayOwnRecord(existing.id);
    return own && stayOwnRunReaches(existing.id, existing.version, own.version)
      ? own
      : existing;
  });
  const ownRecordRef = useRef<StayOfferingRecord | null>(openingOwnRecord);
  const [ownRecord, setOwnRecord] = useState<StayOfferingRecord | null>(
    openingOwnRecord,
  );
  const ownVersion = ownRecord?.version ?? null;
  // #4691 — a room action (out of service, rename, remove) saves at once and
  // is one of this editor's own writes: it moves `ownRecord`, so the save's
  // first write checks that version, plans units against the rooms really
  // there, and the room panels show the latest rooms.
  const currentOffering = ownRecord ?? existing;
  const adoptOwnRecord = (record: StayOfferingRecord): void => {
    ownRecordRef.current = record;
    setOwnRecord(record);
  };
  const landOwnWrite = (
    snapshot: StayInventorySnapshot,
    expectedVersion: number,
  ): void => {
    queryClient.setQueryData(stayInventoryKeys.detail(venueId), snapshot);
    const record = snapshot.offerings.find(
      (offering) => offering.id === existing?.id,
    );
    if (!record) return;
    noteStayOwnWrite(record, expectedVersion);
    adoptOwnRecord(record);
  };
  const existingId = existing?.id ?? null;
  useEffect(() => {
    if (existingId === null) return undefined;
    // Writes an earlier instance of this editor lands after a remount.
    return subscribeStayOwnWrites((record) => {
      const current = ownRecordRef.current?.version ?? null;
      if (
        record.id === existingId &&
        record.version !== current &&
        stayOwnRunReaches(existingId, current, record.version)
      ) {
        adoptOwnRecord(record);
      }
    });
  }, [existingId]);
  // Photos the host's own writes already attached: never send them again
  // (the database refuses a second copy of the same upload).
  const attachedObjectIds = (): Set<string> =>
    new Set(
      (ownRecordRef.current?.media ?? []).flatMap((item) =>
        typeof item.storage_object_id === "string" ? [item.storage_object_id] : [],
      ),
    );

  const save = useMutation({
    // #1501 (spec §7 open question 2) — `resultCopy` was WRITE-ONCE. A bulk
    // partial failure set it, `onSuccess` only closes the editor when it is
    // null, and nothing ever cleared it — so every later successful save in
    // that session silently refused to close, with no error to explain it.
    // Clearing it at the START of each mutate makes the banner describe THIS
    // attempt only.
    onMutate: () => {
      showResult(null);
    },
    mutationFn: async (
      input: { amenities: string[]; amenityLeftOver?: string } | void,
    ): Promise<StayInventorySnapshot> => {
      // #4718 — the amenity list as Save committed it (with any half-typed
      // amenity added), not the render's state, which has not caught up yet.
      const amenityList = input ? input.amenities : amenities;
      // #4718 — the list is full and a typed amenity did not fit: refuse
      // rather than save without it (a save closes the editor and clears
      // the device draft, so the text would be gone).
      if (input && input.amenityLeftOver && input.amenityLeftOver.trim().length > 0) {
        const capError = new Error(stayAmenityCapCopy(input.amenityLeftOver, CHIP_MAX_COUNT));
        capError.name = STAY_AMENITY_CAP_ERROR;
        throw capError;
      }
      const names = bulk ? normalizeList(bulkNames) : [name.trim()];
      if (names.length === 0 || names.some((item) => item.length === 0)) {
        throw new Error("name_required");
      }
      if (canManageFinance && Number(price) > 0 && currencyCode === null) {
        throw new Error("stay_currency_required");
      }
      // #4718 — refuse text the database would refuse, here, with the exact
      // amount to cut, instead of a round trip that ended in "check your
      // connection".
      const tooLong = stayDraftLengthProblems({
        bulk,
        name,
        bulkNames,
        description,
        feeLabel,
        unitNames,
        sendsFeeLabel:
          canManageFinance &&
          feeLabel.trim().length > 0 &&
          Number(feeAmount) > 0 &&
          currencyCode !== null,
        sendsUnitNames: canManageInventory && namedUnitsActive,
      });
      if (tooLong.length > 0) {
        const lengthError = new Error(stayLengthProblemCopy(tooLong[0]));
        lengthError.name = "StayTextTooLong";
        throw lengthError;
      }
      const parsedUnits = normalizeList(unitNames);
      // D-5 (approved): "How many you have" is DERIVED from the named list, so
      // the server's `quantity === units.length` requirement cannot be violated
      // and the `named_units_incomplete` error class is deleted rather than
      // explained. The only thing left to check is that a named offering has at
      // least one name.
      const count = namedUnitsActive
        ? parsedUnits.length
        : asPositiveInteger(quantity);
      if (canManageInventory && namedUnitsActive && parsedUnits.length === 0) {
        throw new Error("named_units_incomplete");
      }
      const fees: CreateStayOfferingInput["fees"] =
        canManageFinance &&
        feeLabel.trim() &&
        Number(feeAmount) > 0 &&
        currencyCode
          ? [
              {
                feeKey: `custom_${feeLabel
                  .trim()
                  .toLowerCase()
                  .replace(/[^a-z0-9]+/g, "_")}`,
                label: feeLabel.trim(),
                calculation:
                  kind === "room"
                    ? "fixed_per_room_night"
                    : "fixed_per_place_booking",
                amountMinor: minorFromMajor(Number(feeAmount), currencyCode),
                currencyCode,
                displayMode: "separate",
              },
            ]
          : [];
      const policyInput: CreateStayOfferingInput["policy"] =
        canManageFinance && policy.trim()
          ? {
              cancellationPolicy: policy.trim(),
              noShowRefundBasisPoints: Math.max(
                0,
                Math.min(10000, Math.round(Number(noShowPercent) * 100)),
              ),
              operatorCancelRefundBasisPoints: 10000,
            }
          : undefined;
      const priceInput: CreateStayOfferingInput["price"] =
        canManageFinance && Number(price) > 0 && currencyCode
          ? {
              amountMinor: minorFromMajor(Number(price), currencyCode),
              currencyCode,
            }
          : undefined;
      const makeOffering = (itemName: string): CreateStayOfferingInput => ({
        kind,
        name: itemName,
        description: description.trim(),
        confirmationMode,
        // #4691 — named rooms are exclusive units; the database refuses names
        // on pooled rooms, which is why no hotel could ever name its rooms.
        inventoryBasis: inventoryBasisFor({
          kind,
          named: namedUnitsActive,
          sharedCapacity,
        }),
        unitNamingMode: namedUnitsActive ? "named" : "interchangeable",
        quantity: sharedCapacity ? undefined : count,
        capacity: sharedCapacity ? asPositiveInteger(capacity) : undefined,
        minGuests: 1,
        maxGuests: asPositiveInteger(maxGuests),
        maxAdults: kind === "room" ? asPositiveInteger(maxGuests) : undefined,
        maxChildren: kind === "room" ? 0 : undefined,
        placePricingBasis: kind === "place" ? "per_booking" : undefined,
        amenities: normalizeList(amenityList),
        accessScope:
          kind === "place" && overnightOnly
            ? "overnight_guests_only"
            : "public",
        units: namedUnitsActive
          ? parsedUnits.map((unitName) => ({ name: unitName }))
          : undefined,
        media: canManageInventory ? media : [],
        price: priceInput,
        fees,
        policy: policyInput,
      });

      if (existing) {
        let inventory =
          queryClient.getQueryData<StayInventorySnapshot>(
            stayInventoryKeys.detail(venueId),
          ) ??
          (await manageStayInventory<StayInventorySnapshot>({
            action: "get",
            venueId,
          }));
        const nextVersion = (): number => {
          const current = inventory.offerings.find(
            (item) => item.id === existing.id,
          );
          if (!current) throw new Error("stay_offering_not_found");
          return current.version;
        };
        // #4691 — the shape (pooled vs named, and the count) is written here
        // too. The first write checks the host's own version (#4718: the one
        // this editor opened with, or its own last landed write), so a change
        // made elsewhere is still caught; every later call reads the version
        // the previous call returned.
        let ownVersionUsed = false;
        let expectedSent = existing.version;
        const writeVersion = (): number => {
          expectedSent = ownVersionUsed
            ? nextVersion()
            : (ownRecordRef.current?.version ?? existing.version);
          ownVersionUsed = true;
          return expectedSent;
        };
        const unitPlan = canManageInventory
          ? planStayUnitSave({
              existing: ownRecordRef.current ?? existing,
              named: namedUnitsActive,
              names: parsedUnits,
              quantity: count,
              sharedCapacity,
            })
          : null;
        const writeUnits = async (): Promise<void> => {
          if (!unitPlan?.replaceUnits) return;
          inventory = (
            await replaceStayUnits({
              venueId,
              offeringId: existing.id,
              expectedVersion: writeVersion(),
              units: unitPlan.replaceUnits.map((unitName) => ({
                name: unitName,
              })),
            })
          ).inventory;
          landOwnWrite(inventory, expectedSent);
        };
        if (unitPlan?.unitsFirst) await writeUnits();
        if (canManageInventory) {
          inventory = (
            await updateStayOffering({
              venueId,
              offeringId: existing.id,
              expectedVersion: writeVersion(),
              patch: {
                name: names[0],
                description: description.trim(),
                confirmationMode,
                amenities: normalizeList(amenityList),
                accessScope:
                  kind === "place" && overnightOnly
                    ? "overnight_guests_only"
                    : "public",
                ...(unitPlan?.shapePatch ?? {}),
              },
            })
          ).inventory;
          landOwnWrite(inventory, expectedSent);
        }
        if (unitPlan && !unitPlan.unitsFirst) await writeUnits();
        if (canManageFinance && priceInput) {
          inventory = (
            await setStayOfferingPrice({
              venueId,
              offeringId: existing.id,
              expectedVersion: writeVersion(),
              price: priceInput,
            })
          ).inventory;
          landOwnWrite(inventory, expectedSent);
        }
        if (canManageFinance && policyInput) {
          inventory = (
            await setStayOfferingPolicy({
              venueId,
              offeringId: existing.id,
              expectedVersion: writeVersion(),
              policy: policyInput,
            })
          ).inventory;
          landOwnWrite(inventory, expectedSent);
        }
        if (canManageFinance) {
          inventory = (
            await replaceStayOfferingFees({
              venueId,
              offeringId: existing.id,
              expectedVersion: writeVersion(),
              fees,
            })
          ).inventory;
          landOwnWrite(inventory, expectedSent);
        }
        const attached = attachedObjectIds();
        for (const photo of canManageInventory ? media : []) {
          if (attached.has(photo.storageObjectId)) continue;
          inventory = (
            await attachStayOfferingMedia({
              venueId,
              offeringId: existing.id,
              expectedVersion: writeVersion(),
              media: photo,
            })
          ).inventory;
          landOwnWrite(inventory, expectedSent);
          // It is on the saved room now: off the pending list (and the draft).
          setMedia((current) =>
            current.filter((item) => item.storageObjectId !== photo.storageObjectId),
          );
        }
        return inventory;
      }
      if (!canManageInventory) throw new Error("forbidden");
      if (bulk) {
        const response = await bulkCreateStayOfferings({
          venueId,
          idempotencyKey: randomId(),
          items: names.map(makeOffering),
        });
        if (response.job.failed_count > 0) {
          showResult(
            `${response.job.succeeded_count} created; ${response.job.failed_count} need review. Nothing was auto-published.`,
          );
          // #4718 — only the names that failed stay in the form (and in the
          // kept draft): pressing "Create drafts" again, or a restored draft,
          // must never create the others twice.
          setBulkNames(stayBulkNamesStillToCreate(names, response.items));
        }
        const refreshed = await manageStayInventory<StayInventorySnapshot>({
          action: "get",
          venueId,
        });
        return refreshed;
      }
      return (
        await createStayOffering({
          venueId,
          offering: makeOffering(names[0]),
        })
      ).inventory;
    },
    onSuccess: (inventory) => {
      queryClient.setQueryData(stayInventoryKeys.detail(venueId), inventory);
      if (resultCopyRef.current === null) {
        // #4718 — everything landed: the kept draft goes, for good.
        commitDraftRef.current();
        onClose();
      }
    },
  });
  const removeMedia = useMutation({
    mutationFn: async (mediaId: string) => {
      if (!existing) throw new Error("stay_media_not_found");
      // #4718 — the host's own version, never a newer one from elsewhere.
      const expectedVersion = ownRecordRef.current?.version ?? existing.version;
      const result = await removeStayOfferingMedia({
        venueId,
        mediaId,
        expectedVersion,
      });
      return { ...result, expectedVersion };
    },
    onSuccess: ({ inventory, expectedVersion }, mediaId) => {
      landOwnWrite(inventory, expectedVersion);
      setRemovedMediaIds((current) => [...current, mediaId]);
    },
  });
  // #4720: a live room's cover moves to the next photo on removal, but the
  // server keeps the last ready photo of a live room. Its X is disabled with
  // the reason instead of failing after the tap.
  const LIVE_LAST_PHOTO_REASON =
    "A live room needs a photo. Add another first, or pause the room.";
  const visibleMedia = (ownRecord?.media ?? []).filter(
    (item) => !removedMediaIds.includes(item.id),
  );
  const liveLastPhotoLocked =
    (ownRecord?.status ?? existing?.status) === "live" &&
    visibleMedia.filter((item) => item.status === "ready").length <= 1;

  const addPhotos = async (): Promise<void> => {
    setUploading(true);
    setMediaError(null);
    try {
      const assets = await pickStayOfferingPhotos(
        Math.max(0, 20 - media.length),
      );
      const uploaded: StayMediaInput[] = [];
      for (let index = 0; index < assets.length; index += 1) {
        try {
          uploaded.push(
            await uploadStayOfferingPhoto({
              brandId,
              venueId,
              asset: assets[index],
              isCover: media.length === 0 && index === 0,
              altText: `${name || kind} photo ${media.length + index + 1}`,
            }),
          );
        } catch {
          setMediaError(
            `${uploaded.length} uploaded; ${assets.length - uploaded.length} could not upload. Retry the missing photos.`,
          );
          break;
        }
      }
      setMedia((current) => [...current, ...uploaded]);
    } catch (error) {
      setMediaError(
        describeUserFacingError(error, { screen: "stay_inventory_manager", fallback: "Couldn’t open photos." }),
      );
    } finally {
      setUploading(false);
    }
  };

  const localValidation =
    save.error instanceof Error &&
    (save.error.name === "StayTextTooLong" || save.error.name === STAY_AMENITY_CAP_ERROR)
      ? save.error.message
      : save.error instanceof Error &&
    ["name_required", "named_units_incomplete"].includes(save.error.message)
      ? save.error.message === "name_required"
        ? "Add a name for every Room or Place."
        : "Each one is named, so add at least one name below."
      : save.isError
        ? mutationCopy(save.error, { keptOnDevice: true })
        : null;

  // #1501 §5 — the readiness checklist the summary rail shows, mirroring
  // `stayOfferingReadinessErrors` label-for-label so a draft and a saved row
  // never describe the same requirement two different ways.
  const readiness = stayDraftReadiness({
    description,
    photoCount: (ownRecord?.media?.length ?? 0) + media.length,
    hasPrice: canManageFinance && Number(price) > 0 && currencyCode !== null,
    hasPolicy: canManageFinance && policy.trim().length > 0,
    hasOpenAvailability: existing?.hasOpenAvailability ?? false,
    namedUnits: namedUnitsActive,
    unitNameCount: unitNames.length,
  });

  const draftNames = bulk ? normalizeList(bulkNames) : [name.trim()].filter(Boolean);
  const draftCount = bulk ? draftNames.length : 1;
  const ctaLabel = existing
    ? "Save changes"
    : bulk
      ? "Create drafts"
      : "Create draft";

  /**
   * #1532 §3 — IS THERE UNSAVED WORK?
   *
   * The shipped editor had no idea. Its only exit was a bare `X`, and pressing
   * it — or tapping another module pill, or the TopBar chevron, or Android back
   * — destroyed 23 fields with no prompt, including `media`, whose files are
   * uploaded to storage the moment they are picked.
   *
   * A SIGNATURE, not a field-by-field diff: the baseline is captured once at
   * mount from `existing`, and any later divergence means the operator typed,
   * tapped or uploaded something. Comparing strings keeps this cheap enough to
   * run every render and impossible to get subtly wrong per field.
   */
  const draftSignature = JSON.stringify([
    kind,
    bulk,
    name.trim(),
    normalizeList(bulkNames),
    description.trim(),
    quantity,
    capacity,
    maxGuests,
    price,
    feeLabel.trim(),
    feeAmount,
    policy.trim(),
    noShowPercent,
    normalizeList(amenities),
    confirmationMode,
    namedUnits,
    sharedCapacity,
    overnightOnly,
    media.length,
    removedMediaIds.length,
    // #4718 — half-typed text is the host's work too (only in builders the
    // host can see; see stayPendingSignature).
    stayPendingSignature(pendingText, {
      bulkNames: bulk,
      // The room-name builder shows only for named rooms, never with shared
      // spots.
      unitNames: namedUnitsActive && !sharedCapacity,
      defaultPrefix: stayNamePatternDefault(kind),
    }),
  ]);
  const baselineSignatureRef = useRef<string | null>(null);
  // #4718 — "Start over" puts the saved record back: that is the new clean.
  const rebaselineRef = useRef(false);
  const rebaselining = rebaselineRef.current;
  if (baselineSignatureRef.current === null || rebaselining) {
    baselineSignatureRef.current = draftSignature;
    rebaselineRef.current = false;
  }
  // #4691 — the room names have their own baseline, because a room action
  // (rename, remove) saves on the spot and moves the baseline with it.
  const unitNamesSignature = JSON.stringify(normalizeList(unitNames));
  const baselineUnitNamesRef = useRef<string | null>(null);
  if (baselineUnitNamesRef.current === null || rebaselining) {
    baselineUnitNamesRef.current = unitNamesSignature;
  }
  const dirty =
    draftSignature !== baselineSignatureRef.current ||
    unitNamesSignature !== baselineUnitNamesRef.current;

  const applyRoomChange = (
    change: StayRoomNameChange,
    latest: StayOfferingRecord | null,
  ): void => {
    if (latest !== null) {
      // The panel sent the version this editor's own record was at.
      const sent = ownRecordRef.current?.version ?? existing?.version ?? null;
      if (sent !== null) noteStayOwnWrite(latest, sent);
      adoptOwnRecord(latest);
    }
    if (change.to === change.from) return;
    const same = (n: string): boolean =>
      n.trim().toLowerCase() === change.from.trim().toLowerCase();
    const follow = (names: readonly string[]): string[] =>
      change.to === null
        ? names.filter((n) => !same(n))
        : names.map((n) => (same(n) ? (change.to as string) : n));
    setUnitNames((names) => follow(names));
    const baseline = JSON.parse(baselineUnitNamesRef.current ?? "[]") as string[];
    baselineUnitNamesRef.current = JSON.stringify(normalizeList(follow(baseline)));
  };

  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  const headerTitle = stayEditorTitle({
    existingName: existing?.name ?? null,
    kind,
    bulk,
  });
  const pendingReadiness = readiness.filter((item) => !item.done).length;
  const lifecycleCopy = stayEditorLifecycleCopy({
    status: existing?.status ?? null,
    kind,
    draftCount,
    pendingReadiness,
  });

  // The rail renders only when the CONTAINER can actually hold
  // form column + gap + rail. Below the threshold the same summary stacks above
  // the CTA — nothing is lost, only reflowed.
  const layout = stayEditorLayout({
    isWideDesktop,
    containerWidth: editorWidth,
  });
  const showRail = layout.showRail;

  // ── #4718 — the host's work is kept on this device ───────────────────────
  // Every field the host can type or pick, as the draft stores it. Removed
  // photos are not here: removing one is already saved on the server.
  const draftFields: StayOfferingDraftFields = {
    kind,
    bulk,
    name,
    bulkNames,
    description,
    quantity,
    capacity,
    maxGuests,
    price,
    feeLabel,
    feeAmount,
    policy,
    noShowPercent,
    amenities,
    unitNames,
    confirmationMode,
    namedUnits,
    sharedCapacity,
    overnightOnly,
    media,
    pending: pendingText,
  };
  const applyDraftFields = (
    fields: StayOfferingDraftFields,
    restored?: { baseVersion: number | null },
  ): void => {
    // A validated restore sits on the newest saved version (or on one only
    // the host's own writes moved on from, which `stayOwnWrites` already gave
    // this editor), and a remount's `existing` may be behind it: take the
    // cached record at exactly the draft's version. Never any other cached
    // version: that is someone else's change, a conflict.
    if (
      existing &&
      restored &&
      restored.baseVersion !== null &&
      restored.baseVersion !== ownRecordRef.current?.version
    ) {
      const cached = queryClient
        .getQueryData<StayInventorySnapshot>(stayInventoryKeys.detail(venueId))
        ?.offerings.find((offering) => offering.id === existing.id);
      if (cached?.version === restored.baseVersion) adoptOwnRecord(cached);
    }
    const attached = attachedObjectIds();
    setKind(fields.kind);
    setBulk(fields.bulk);
    setName(fields.name);
    setBulkNames(fields.bulkNames);
    setDescription(fields.description);
    setQuantity(fields.quantity);
    setCapacity(fields.capacity);
    setMaxGuests(fields.maxGuests);
    setPrice(fields.price);
    setFeeLabel(fields.feeLabel);
    setFeeAmount(fields.feeAmount);
    setPolicy(fields.policy);
    setNoShowPercent(fields.noShowPercent);
    setAmenities(fields.amenities);
    setUnitNames(fields.unitNames);
    setConfirmationMode(fields.confirmationMode);
    setNamedUnits(fields.namedUnits);
    setSharedCapacity(fields.sharedCapacity);
    setOvernightOnly(fields.overnightOnly);
    setMedia(fields.media.filter((item) => !attached.has(item.storageObjectId)));
    setPendingText(fields.pending);
  };
  // The newest version of the saved room this device knows of, from the same
  // cache the list (and so the next open's `existing`) reads. A draft whose
  // base is older is stale.
  const savedVersion = existing
    ? (queryClient
        .getQueryData<StayInventorySnapshot>(stayInventoryKeys.detail(venueId))
        ?.offerings.find((offering) => offering.id === existing.id)?.version ??
      existing.version)
    : null;
  const keptDraft = useStayOfferingDraft({
    venueId,
    offeringId: existing?.id ?? null,
    fields: draftFields,
    dirty,
    currentVersion: savedVersion,
    baseVersion: ownVersion,
    currencyCode,
    apply: applyDraftFields,
    // What is saved now: the record the host's own writes last left.
    savedFields: () =>
      stayEditorFieldsFromRecord(ownRecordRef.current, currencyCode),
  });
  commitDraftRef.current = keptDraft.commit;
  const startOver = (): void => {
    rebaselineRef.current = true;
    keptDraft.startOver();
  };
  // #4718 — a half-typed amenity is added on Save, as Enter would. Backspace
  // on an empty box pulls the last chip back into it for editing, so without
  // this a Save right then would delete an amenity that is already saved.
  // Half-typed room names are NOT added: that would create rooms.
  const submitSave = (): void => {
    if (pendingText.amenity.trim().length === 0) {
      save.mutate();
      return;
    }
    const committed = stayCommitPendingAmenity(
      amenities,
      pendingText.amenity,
      CHIP_MAX_COUNT,
    );
    setAmenities(committed.amenities);
    setPendingText((current) => ({ ...current, amenity: committed.pending }));
    save.mutate({ amenities: committed.amenities, amenityLeftOver: committed.pending });
  };

  const saveCta = (
    <Button
      label={ctaLabel}
      onPress={submitSave}
      loading={save.isPending}
      disabled={uploading || (!canManageInventory && !canManageFinance)}
      fullWidth
      testID="stay-offering-save"
    />
  );

  const summary = (
    <View style={styles.summaryBody} testID="stay-offering-summary">
      <Text style={styles.summaryEyebrow}>{lifecycleCopy.summaryEyebrow}</Text>
      <Text style={styles.summaryHeadline}>{lifecycleCopy.summaryHeadline}</Text>
      {draftNames.length > 0 ? (
        <Text style={styles.summaryNames} testID="stay-offering-summary-names">
          {draftNames.length > 4
            ? `${draftNames.slice(0, 3).join(", ")} … ${draftNames[draftNames.length - 1]}`
            : draftNames.join(", ")}
        </Text>
      ) : (
        <Text style={styles.summaryNames}>
          {bulk ? "Add the names below." : "Give it a name below."}
        </Text>
      )}
      <View style={styles.summaryFacts}>
        <Text style={styles.summaryFact}>
          {canManageFinance && Number(price) > 0 && currencyCode
            ? formatCurrency(
                minorFromMajor(Number(price), currencyCode),
                currencyCode,
                true,
              )
            : "No price yet"}
        </Text>
        <Text style={styles.summaryFact}>
          {confirmationMode === "instant"
            ? STAY_CHOICE_COPY.instant.label
            : STAY_CHOICE_COPY.request.label}
        </Text>
        <Text style={styles.summaryFact}>
          {`Up to ${asPositiveInteger(maxGuests)} per booking`}
        </Text>
        <Text style={styles.summaryFact}>
          {amenities.length > 0
            ? `${amenities.length} thing${amenities.length === 1 ? "" : "s"} included`
            : "Nothing included yet"}
        </Text>
        <Text style={styles.summaryFact}>
          {`${(ownRecord?.media?.length ?? 0) + media.length} photo${
            (ownRecord?.media?.length ?? 0) + media.length === 1 ? "" : "s"
          }`}
        </Text>
      </View>
      <Text style={styles.summaryEyebrow}>{lifecycleCopy.readinessHeading}</Text>
      <View style={styles.summaryChecks} testID="stay-offering-readiness">
        {readiness.map((item) => (
          <Text
            key={item.id}
            // The glyph is decoration: a screen reader announces "check mark"
            // or "white circle", which says nothing. State it in words.
            accessibilityLabel={`${item.label}: ${item.done ? "done" : "still to do"}`}
            // Never red: an unfinished draft is not an error.
            style={item.done ? styles.checkDone : styles.checkPending}
            testID={`stay-readiness-${item.id}`}
          >
            {`${item.done ? "✓" : "○"} ${item.label}`}
          </Text>
        ))}
      </View>
      {canManageFinance && currencyCode === null ? (
        <Text
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          style={styles.error}
          testID="stay-offering-currency-blocker"
        >
          Set this brand’s currency, or connect its bank account, before you add
          prices.
        </Text>
      ) : null}
      {localValidation ? (
        <Text
          accessibilityRole="alert"
          accessibilityLiveRegion="assertive"
          style={styles.error}
          testID="stay-offering-error"
        >
          {localValidation}
        </Text>
      ) : null}
      {resultCopy ? (
        <Text
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          style={styles.warning}
          testID="stay-offering-result"
        >
          {resultCopy}
        </Text>
      ) : null}
      {/* EXACTLY ONE CTA renders at a time, so `stay-offering-save` is never
          ambiguous to an operator, a screen reader, or a test.
          #1532 D5 — on a PHONE it moves into the pinned `StayActionBar` below
          (the whole point: the primary action stops living at the bottom of a
          long scroll). On WIDE DESKTOP it stays exactly where #1501 put it, at
          the foot of the summary rail, which is already always visible. One
          branch or the other, never both. */}
      {isWideDesktop ? saveCta : null}
    </View>
  );

  const editorScroll = (
    <ScrollView
      contentContainerStyle={layout.page}
      onLayout={(event) => setEditorWidth(event.nativeEvent.layout.width)}
      // #1532 §2 — without this the FIRST tap on Save or a chip while typing
      // only dismisses the keyboard. A dead tap in the busiest form in the app.
      keyboardShouldPersistTaps="handled"
      testID="stay-offering-editor-scroll"
    >
      {/*
        #1532 §3 — THE EDITOR HEADER, which is where the "unlabelled level"
        died.

        Before: a constant title ("Add Rooms or Places") whatever the operator
        had chosen, a TopBar above it that always said "Stay", and a bare `X`
        glyph as the only way out — no Cancel, no Discard, no confirm, and no
        hint that leaving would destroy 23 fields and orphan uploaded photos.

        Now: a real Cancel that routes through the ONE dismissal funnel, a title
        that says what is actually being created, and a readiness pill so the
        operator can see how far off "live" they are without scrolling to the
        summary.
      */}
      <View style={styles.editorHeaderTop}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={
            existing === null
              ? "Cancel and close this draft"
              : "Cancel and close these changes"
          }
          onPress={() =>
            onRequestClose === undefined
              ? onClose()
              : onRequestClose("cancel")
          }
          style={({ pressed }) => [
            styles.headerCancel,
            pressed && styles.pressedChrome,
          ]}
          testID="stay-offering-cancel"
        >
          <Text style={styles.headerCancelText}>Cancel</Text>
        </Pressable>
        <View
          style={lifecycleCopy.pillReady ? styles.pillReady : styles.pillPending}
          testID="stay-offering-readiness-pill"
        >
          <Text
            style={
              lifecycleCopy.pillReady
                ? styles.pillReadyText
                : styles.pillPendingText
            }
          >
            {lifecycleCopy.pillLabel}
          </Text>
        </View>
      </View>
      <View style={styles.sectionHead}>
        <Text
          accessibilityRole="header"
          style={styles.title}
          testID="stay-offering-title"
        >
          {headerTitle}
        </Text>
        <Text style={styles.helper}>{lifecycleCopy.helper}</Text>
      </View>
      {!canManageInventory && canManageFinance ? (
        <Text style={styles.warning}>
          Your role can manage prices, fees and policies, but not Room or Place
          details.
        </Text>
      ) : null}
      {keptDraft.note ? (
        <View
          accessibilityRole="alert"
          style={styles.draftNote}
          testID="stay-offering-draft-note"
        >
          <Text style={styles.helper}>
            {keptDraft.note.kind === "stale"
              ? "This changed since you last edited it, so your unsaved edits from then weren’t brought back."
              : keptDraft.note.moneyDropped
                ? "We kept what you typed on this device. The brand’s currency changed since, so enter the price and fee again."
                : "We kept what you typed on this device. Nothing is saved until you save."}
          </Text>
          <View style={styles.draftNoteActions}>
            {keptDraft.note.kind === "restored" ? (
              <Button
                label="Start over"
                variant="secondary"
                size="sm"
                onPress={startOver}
                testID="stay-offering-draft-start-over"
              />
            ) : null}
            <Button
              label="OK"
              variant="ghost"
              size="sm"
              onPress={keptDraft.dismissNote}
              testID="stay-offering-draft-note-dismiss"
            />
          </View>
        </View>
      ) : null}
      <View
        style={layout.body}
        testID="stay-offering-layout"
      >
        <View
          style={layout.formColumn}
          testID="stay-offering-form-column"
        >
          {!existing ? (
            <Section
              title={STAY_SECTION_COPY.start.title}
              caption={STAY_SECTION_COPY.start.caption}
              testID="stay-section-start"
            >
              <View style={styles.choices}>
                <ChoiceCard
                  id="room"
                  selected={kind === "room"}
                  onPress={() => setKind("room")}
                  testID="stay-add-room"
                />
                <ChoiceCard
                  id="place"
                  selected={kind === "place"}
                  onPress={() => setKind("place")}
                  testID="stay-add-place"
                />
              </View>
              <View style={styles.choices}>
                <ChoiceCard
                  id="addOne"
                  selected={!bulk}
                  onPress={() => setBulk(false)}
                  testID="stay-add-single"
                />
                <ChoiceCard
                  id="addSeveral"
                  selected={bulk}
                  onPress={() => setBulk(true)}
                  testID="stay-add-bulk"
                />
              </View>
            </Section>
          ) : (
            // Edit mode: `updateStayOffering` omits `kind`, so the type cannot
            // change after creation. A read-only strip states what it is
            // instead of offering a control that would silently do nothing.
            <View style={styles.chipStrip} testID="stay-offering-kind-strip">
              <Text style={styles.chipStripText}>
                {existing.kind === "room"
                  ? STAY_CHOICE_COPY.room.label
                  : STAY_CHOICE_COPY.place.label}
              </Text>
              <Text style={styles.chipStripText}>
                {existing.confirmation_mode === "instant"
                  ? STAY_CHOICE_COPY.instant.label
                  : STAY_CHOICE_COPY.request.label}
              </Text>
              <Text style={styles.chipStripText}>
                {existing.unit_naming_mode === "named"
                  ? STAY_CHOICE_COPY.named.label
                  : STAY_CHOICE_COPY.interchangeable.label}
              </Text>
            </View>
          )}

          <Section
            title={STAY_SECTION_COPY.identity.title}
            caption={STAY_SECTION_COPY.identity.caption}
            testID="stay-section-identity"
          >
            {bulk ? (
              <NameBuilder
                label={STAY_FIELD_COPY.names.label}
                helper={STAY_FIELD_COPY.names.helper}
                values={bulkNames}
                onChange={setBulkNames}
                placeholder={
                  kind === "room" ? "Ocean-view double" : "Pool cabana"
                }
                patternPlaceholder={stayNamePatternDefault(kind)}
                editable={canManageInventory}
                testID="stay-bulk-names"
                pending={pendingText.bulkNames}
                onPendingChange={(update) =>
                  setPendingText((current) => ({
                    ...current,
                    bulkNames: update(current.bulkNames),
                  }))
                }
              />
            ) : (
              <LabeledInput
                span="stack"
                label={STAY_FIELD_COPY.name.label}
                helper={STAY_FIELD_COPY.name.helper}
                value={name}
                onChangeText={setName}
                placeholder={
                  kind === "room" ? "Ocean-view double" : "Pool cabana"
                }
                editable={canManageInventory}
                maxChars={STAY_TEXT_LIMITS.name}
                testID="stay-offering-name"
              />
            )}
            <LabeledInput
              span="stack"
              label={STAY_FIELD_COPY.description.label}
              helper={STAY_FIELD_COPY.description.helper}
              value={description}
              onChangeText={setDescription}
              placeholder="What guests are reserving"
              multiline
              editable={canManageInventory}
              maxChars={STAY_TEXT_LIMITS.description}
              testID="stay-offering-description"
            />
            <ChipInput
              label={STAY_FIELD_COPY.amenities.label}
              helper={STAY_FIELD_COPY.amenities.helper}
              values={amenities}
              onChange={setAmenities}
              suggestions={kind === "room" ? ROOM_AMENITIES : PLACE_AMENITIES}
              placeholder="Anything else? Type it and press enter"
              editable={canManageInventory}
              testID="stay-offering-amenities"
              draft={pendingText.amenity}
              onDraftChange={(amenity) =>
                setPendingText((current) => ({ ...current, amenity }))
              }
            />
          </Section>

          <Section
            title={STAY_SECTION_COPY.booking.title}
            caption={STAY_SECTION_COPY.booking.caption}
            testID="stay-section-booking"
          >
            <View style={styles.choices}>
              <ChoiceCard
                id="instant"
                selected={confirmationMode === "instant"}
                onPress={() => setConfirmationMode("instant")}
                disabled={!canManageInventory}
                testID="stay-offering-instant"
              />
              <ChoiceCard
                id="request"
                selected={confirmationMode === "request"}
                onPress={() => setConfirmationMode("request")}
                disabled={!canManageInventory}
                testID="stay-offering-request"
              />
            </View>
            {kind === "place" ? (
              <View style={styles.choices}>
                <ChoiceCard
                  id="publicAccess"
                  selected={!overnightOnly}
                  onPress={() => setOvernightOnly(false)}
                  disabled={!canManageInventory}
                  testID="stay-place-public"
                />
                <ChoiceCard
                  id="overnightOnly"
                  selected={overnightOnly}
                  onPress={() => setOvernightOnly(true)}
                  disabled={!canManageInventory}
                  testID="stay-place-overnight-only"
                />
              </View>
            ) : null}
          </Section>

          <Section
            title={STAY_SECTION_COPY.inventory.title}
            caption={STAY_SECTION_COPY.inventory.caption}
            testID="stay-section-inventory"
          >
            {kind === "place" ? (
              <View style={styles.choices}>
                <ChoiceCard
                  id="bookedWhole"
                  selected={!sharedCapacity}
                  onPress={() => setSharedCapacity(false)}
                  disabled={!canManageInventory}
                  testID="stay-place-exclusive"
                />
                <ChoiceCard
                  id="sharedSpots"
                  selected={sharedCapacity}
                  onPress={() => setSharedCapacity(true)}
                  disabled={!canManageInventory}
                  testID="stay-place-capacity"
                />
              </View>
            ) : null}
            <View style={styles.row} testID="stay-offering-count-row">
              {!sharedCapacity ? (
                <LabeledInput
                  span="num"
                  label={STAY_FIELD_COPY.quantity.label}
                  // D-5 (APPROVED): derived from the named list, so the
                  // server's `quantity === units.length` rule cannot break.
                  helper={
                    namedUnitsActive
                      ? STAY_FIELD_COPY.quantity.derivedHelper
                      : kind === "room"
                        ? STAY_FIELD_COPY.quantity.helper
                        : STAY_FIELD_COPY.quantity.placeHelper
                  }
                  value={derivedQuantity}
                  onChangeText={setQuantity}
                  placeholder="1"
                  keyboardType="numeric"
                  editable={canManageInventory && !namedUnitsActive}
                  testID="stay-offering-quantity"
                />
              ) : (
                <LabeledInput
                  span="num"
                  label={STAY_FIELD_COPY.capacity.label}
                  helper={STAY_FIELD_COPY.capacity.helper}
                  value={capacity}
                  onChangeText={setCapacity}
                  placeholder="10"
                  keyboardType="numeric"
                  editable={canManageInventory}
                  testID="stay-offering-capacity"
                />
              )}
              <LabeledInput
                span="num"
                label={STAY_FIELD_COPY.maxGuests.label}
                helper={STAY_FIELD_COPY.maxGuests.helper}
                value={maxGuests}
                onChangeText={setMaxGuests}
                placeholder="2"
                keyboardType="numeric"
                editable={canManageInventory}
                testID="stay-offering-guests"
              />
            </View>
            {!sharedCapacity ? (
              bulk ? (
                // D-4 (APPROVED): naming individual units while adding several
                // would write the SAME list into every offering. Hidden, not
                // disabled — an option you cannot use is noise.
                <Text style={styles.helper} testID="stay-units-bulk-note">
                  Naming individual units is available after you create them.
                </Text>
              ) : (
                <>
                  <View style={styles.choices}>
                    <ChoiceCard
                      id="interchangeable"
                      selected={!namedUnits}
                      onPress={() => setNamedUnits(false)}
                      disabled={!canManageInventory}
                      testID="stay-units-pooled"
                    />
                    <ChoiceCard
                      id="named"
                      selected={namedUnits}
                      onPress={() => setNamedUnits(true)}
                      disabled={!canManageInventory}
                      testID="stay-units-named"
                    />
                  </View>
                  {namedUnitsActive ? (
                    <NameBuilder
                      label={STAY_FIELD_COPY.unitNames.label}
                      helper={unitNamesHelper(unitNames.length)}
                      values={unitNames}
                      onChange={setUnitNames}
                      placeholder={kind === "room" ? "Room 101" : "Cabana 1"}
                      patternPlaceholder={stayNamePatternDefault(kind)}
                      editable={canManageInventory}
                      testID="stay-unit-names"
                      pending={pendingText.unitNames}
                      onPendingChange={(update) =>
                        setPendingText((current) => ({
                          ...current,
                          unitNames: update(current.unitNames),
                        }))
                      }
                    />
                  ) : null}
                  {/* #4691 — each saved room's own actions. Only once the
                      rooms are saved as named, so every row is a real room. */}
                  {namedUnitsActive &&
                  currentOffering !== null &&
                  currentOffering.kind === "room" &&
                  currentOffering.unit_naming_mode === "named" ? (
                    <StayRoomUnitsPanel
                      venueId={venueId}
                      offering={currentOffering}
                      canManage={canManageInventory}
                      initialQuery={initialRoomQuery}
                      onChanged={applyRoomChange}
                    />
                  ) : null}
                </>
              )
            ) : null}
          </Section>

          <Section
            title={STAY_SECTION_COPY.money.title}
            caption={STAY_SECTION_COPY.money.caption}
            testID="stay-section-money"
          >
            {canManageFinance ? (
              <>
                <View style={styles.row} testID="stay-offering-price-row">
                  <LabeledInput
                    span="num"
                    label={`${
                      kind === "room"
                        ? STAY_FIELD_COPY.price.label
                        : STAY_FIELD_COPY.price.placeLabel
                    }${currencyCode ? ` (${currencyCode})` : ""}`}
                    helper={STAY_FIELD_COPY.price.helper}
                    value={price}
                    onChangeText={setPrice}
                    placeholder="0.00"
                    keyboardType="decimal-pad"
                    testID="stay-offering-price"
                  />
                  <LabeledInput
                    span="num"
                    label={STAY_FIELD_COPY.feeAmount.label}
                    helper={STAY_FIELD_COPY.feeAmount.helper}
                    value={feeAmount}
                    onChangeText={setFeeAmount}
                    placeholder="0.00"
                    keyboardType="decimal-pad"
                    testID="stay-offering-fee-amount"
                  />
                </View>
                <LabeledInput
                  span="stack"
                  label={STAY_FIELD_COPY.feeLabel.label}
                  helper={STAY_FIELD_COPY.feeLabel.helper}
                  value={feeLabel}
                  onChangeText={setFeeLabel}
                  placeholder="Resort fee"
                  maxChars={STAY_TEXT_LIMITS.feeLabel}
                  testID="stay-offering-fee-label"
                />
                <LabeledInput
                  span="stack"
                  label={STAY_FIELD_COPY.policy.label}
                  helper={STAY_FIELD_COPY.policy.helper}
                  value={policy}
                  onChangeText={setPolicy}
                  placeholder="Free cancellation until 48 hours before arrival"
                  multiline
                  testID="stay-offering-policy"
                />
                <LabeledInput
                  // #1501 P2-1 — STACK, not num. This field is NOT inside
                  // `styles.row`; it sits directly in the money section's
                  // column, after the policy box. `fieldNum` carries a WIDTH
                  // measure, and in a column that resolves against the HEIGHT —
                  // which rendered a 220pt-tall box with ~114pt of dead space
                  // under it. That is the exact bug class this issue exists to
                  // delete, and a live violation of I-AXIS-SCOPED-FLEX.
                  span="stack"
                  label={STAY_FIELD_COPY.noShow.label}
                  helper={STAY_FIELD_COPY.noShow.helper}
                  value={noShowPercent}
                  onChangeText={setNoShowPercent}
                  placeholder="0"
                  keyboardType="numeric"
                  testID="stay-offering-no-show"
                />
              </>
            ) : (
              <Text
                style={styles.warning}
                testID="stay-finance-permission-copy"
              >
                Pricing, fees and cancellation policies require Stay finance
                permission. You can save this as an unpriced draft.
              </Text>
            )}
          </Section>

          {canManageInventory ? (
            <Section
              title={STAY_SECTION_COPY.photos.title}
              caption={STAY_SECTION_COPY.photos.caption}
              testID="stay-section-photos"
            >
              <View style={styles.photoBlock}>
                <Text style={styles.helper}>
                  Add up to 20. The first successful upload becomes the cover.
                </Text>
                <Button
                  label={uploading ? "Uploading…" : "Add photos"}
                  onPress={addPhotos}
                  loading={uploading}
                  variant="secondary"
                  size="sm"
                  testID="stay-offering-add-photos"
                />
                {existing ? (
                  <View style={styles.mediaStrip}>
                    {visibleMedia.map((item) => {
                      const removeLocked =
                        liveLastPhotoLocked && item.status === "ready";
                      return (
                        <View key={item.id} style={styles.mediaThumbWrap}>
                          <Image
                            source={{
                              uri: stayOfferingMediaUrl(
                                item.storage_object_name,
                              ),
                            }}
                            accessibilityLabel={
                              item.alt_text ?? `${existing.name} photo`
                            }
                            style={styles.mediaThumb}
                          />
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={`Remove ${item.alt_text ?? "photo"}`}
                            accessibilityHint={
                              removeLocked ? LIVE_LAST_PHOTO_REASON : undefined
                            }
                            accessibilityState={{
                              disabled: removeLocked || removeMedia.isPending,
                            }}
                            disabled={removeLocked || removeMedia.isPending}
                            onPress={() => removeMedia.mutate(item.id)}
                            style={[
                              styles.mediaRemove,
                              removeLocked ? styles.mediaRemoveLocked : null,
                            ]}
                            testID={`stay-media-remove-${item.id}`}
                          >
                            <X size={14} color={color.text1} />
                          </Pressable>
                        </View>
                      );
                    })}
                  </View>
                ) : null}
                {existing && liveLastPhotoLocked && visibleMedia.length > 0 ? (
                  <Text
                    style={styles.helper}
                    testID="stay-media-live-last-photo-reason"
                  >
                    {LIVE_LAST_PHOTO_REASON}
                  </Text>
                ) : null}
                <Text style={styles.helper}>
                  {(ownRecord?.media?.length ?? 0) + media.length} total after
                  save
                </Text>
                {mediaError ? (
                  <Text style={styles.error}>{mediaError}</Text>
                ) : null}
                {removeMedia.isError ? (
                  <Text style={styles.error}>
                    {mutationCopy(removeMedia.error)}
                  </Text>
                ) : null}
              </View>
            </Section>
          ) : null}

          {/* #4691 D3 — a room type with no upcoming bookings can be removed. */}
          {currentOffering !== null &&
          currentOffering.kind === "room" &&
          currentOffering.status !== "archived" &&
          canManageInventory ? (
            <StayRemoveRoomTypeCard
              venueId={venueId}
              offering={currentOffering}
              onRemoved={onClose}
            />
          ) : null}

          {/* Below the rail threshold the SAME summary stacks here, directly
              above the CTA. Nothing is lost, only reflowed. */}
          {showRail ? null : summary}
        </View>
        {showRail ? (
          <View style={layout.rail} testID="stay-offering-rail">
            {summary}
          </View>
        ) : null}
      </View>
    </ScrollView>
  );

  // WIDE DESKTOP: unchanged from #1501 — the scroller IS the editor, and the
  // summary rail already keeps the CTA in permanent view, so there is no bar to
  // host and no positioning wrapper to add.
  if (isWideDesktop) return editorScroll;

  /**
   * PHONE — the scroller plus a pinned bar, inside an ABSOLUTELY-FILLED host.
   *
   * The host measure is deliberate and was arrived at by elimination, because
   * three obvious alternatives are each a live bug in this codebase:
   *   - `flex: 1`      — a node sharing a COLUMN's main axis, the exact shape
   *                      `I-AXIS-SCOPED-FLEX` forbids (#1501 adversarial X-1);
   *   - `height:"100%"`— a fixed-height ANCESTOR of a multiline box, i.e. the
   *                      shape that clips a description field (X-3);
   *   - a bare Fragment— `react-test-renderer`'s `toJSON()` returns an ARRAY
   *                      for a fragment root, so the whole axis audit silently
   *                      walks NOTHING and passes vacuously. That is the
   *                      unfalsifiable-test trap, not a fix.
   *
   * Absolute inset-0 fills the sheet body's content box with no flex key, no
   * height and a single root node. All three guards stay honest.
   */
  return (
    <View style={styles.editorRoot}>
      {editorScroll}
      {/* #1532 D5 — the save used to sit at the bottom of a six-section scroll;
          now it is pinned, and hidden while the keyboard is up so it never
          stacks on top of the `KeyboardToolbar`. */}
      <StayActionBar testID="stay-offering-action-bar">{saveCta}</StayActionBar>
    </View>
  );
}

function OfferingRow({
  offering,
  venueId,
  onEdit,
  canManageInventory,
  canManageFinance,
  search = "",
}: {
  offering: StayOfferingRecord;
  venueId: string;
  /** `room`: the one room the search found ("Edit Room 101" opens on it). */
  onEdit: (room?: string) => void;
  canManageInventory: boolean;
  canManageFinance: boolean;
  /** #4691 — the list search; matching room names show as chips. */
  search?: string;
}): React.ReactElement {
  const queryClient = useQueryClient();
  const roomHits = stayUnitMatchChips(offering, search);
  const errors = stayOfferingReadinessErrors(offering);
  const statusMutation = useMutation({
    mutationFn: (status: "live" | "paused") =>
      changeStayOfferingStatus({
        venueId,
        offeringId: offering.id,
        expectedVersion: offering.version,
        status,
      }),
    onSuccess: ({ inventory }) =>
      queryClient.setQueryData(stayInventoryKeys.detail(venueId), inventory),
  });
  const cover = (offering.media ?? []).find(
    (item) => item.is_cover && item.status === "ready",
  );
  const inventoryCopy =
    offering.inventory_basis === "shared_capacity"
      ? `${offering.capacity ?? 0} guests`
      : offering.unit_naming_mode === "named"
        ? `${offering.quantity ?? 0} named units`
        : `${offering.quantity ?? 0} interchangeable`;
  return (
    <GlassCard variant="base" contentStyle={styles.rowCard}>
      <View style={styles.rowTop}>
        {cover ? (
          <Image
            source={{ uri: stayOfferingMediaUrl(cover.storage_object_name) }}
            accessibilityLabel={cover.alt_text ?? `${offering.name} cover`}
            style={styles.cover}
          />
        ) : (
          <View style={styles.coverFallback}>
            <BedDouble size={24} color={color.accent} />
          </View>
        )}
        <View style={styles.flex}>
          <View style={styles.rowTitleLine}>
            <Text style={styles.cardTitle}>{offering.name}</Text>
            <Text style={styles.status}>{offering.status.toUpperCase()}</Text>
          </View>
          <Text style={styles.helper}>
            {offering.kind === "room" ? "Room" : "Place"} · {inventoryCopy} ·{" "}
            {offering.confirmation_mode === "instant" ? "Instant" : "Request"}
          </Text>
          <Text style={styles.price}>
            {offering.currentPrice
              ? formatCurrency(
                  offering.currentPrice.amount_minor,
                  offering.currentPrice.currency_code,
                  true,
                )
              : "Price not set"}
          </Text>
          <Text style={styles.helper}>
            {offering.nextAvailability
              ? `Next: ${offering.nextAvailability}`
              : "No open future availability"}
          </Text>
        </View>
      </View>
      {errors.length > 0 ? (
        <View style={styles.readiness}>
          {errors.map((error) => (
            <Text key={error} style={styles.warning}>
              • {error}
            </Text>
          ))}
        </View>
      ) : (
        <Text style={styles.ready}>
          <Check size={14} color={color.success} /> Ready for status review
        </Text>
      )}
      {roomHits.chips.length > 0 ? (
        <View style={styles.roomChips} testID={`stay-room-hits-${offering.id}`}>
          {roomHits.chips.map((room) => (
            <View key={room} style={styles.roomChip}>
              <Text style={styles.roomChipText}>{room}</Text>
            </View>
          ))}
          {roomHits.more > 0 ? (
            <View style={styles.roomChip}>
              <Text style={styles.roomChipText}>+{roomHits.more} more</Text>
            </View>
          ) : null}
        </View>
      ) : null}
      {statusMutation.isError ? (
        <Text style={styles.error}>{mutationCopy(statusMutation.error)}</Text>
      ) : null}
      <View style={styles.actions}>
        {canManageInventory || canManageFinance ? (
          <Button
            label={
              !canManageInventory
                ? "Pricing"
                : roomHits.only !== null
                  ? `Edit ${roomHits.only}`
                  : roomHits.chips.length > 0
                    ? "Edit rooms"
                    : "Edit"
            }
            onPress={() => onEdit(roomHits.only ?? undefined)}
            variant="secondary"
            size="sm"
            leadingIcon="edit"
            testID={`stay-edit-${offering.id}`}
          />
        ) : null}
        {canManageInventory && offering.status === "live" ? (
          <Button
            label="Pause"
            onPress={() => statusMutation.mutate("paused")}
            variant="secondary"
            size="sm"
            loading={statusMutation.isPending}
            testID={`stay-pause-${offering.id}`}
          />
        ) : canManageInventory ? (
          <Button
            label="Make live"
            onPress={() => statusMutation.mutate("live")}
            size="sm"
            disabled={errors.length > 0}
            loading={statusMutation.isPending}
            testID={`stay-live-${offering.id}`}
          />
        ) : null}
      </View>
    </GlassCard>
  );
}

function AvailabilityManager({
  venueId,
  offerings,
  timezone,
  canManageFinance,
}: {
  venueId: string;
  offerings: StayOfferingRecord[];
  timezone: string;
  canManageFinance: boolean;
}): React.ReactElement {
  const queryClient = useQueryClient();
  const [selectedId, setSelectedId] = useState(offerings[0]?.id ?? "");
  const selected =
    offerings.find((item) => item.id === selectedId) ?? offerings[0];
  const today = new Date().toISOString().slice(0, 10);
  const [fromDate, setFromDate] = useState(today);
  const [toDate, setToDate] = useState(today);
  const [quantity, setQuantity] = useState("1");
  const [stopSell, setStopSell] = useState(false);
  const [overridePrice, setOverridePrice] = useState("");
  // #4453 — a price or a number of open rooms typed here and not yet saved
  // holds a brand switch. `savedPrice` / `savedQuantity` are what the last
  // save sent (the form opens on no price and 1).
  const [savedPrice, setSavedPrice] = useState("");
  const [savedQuantity, setSavedQuantity] = useState("1");
  useUnsavedChangesGuard({
    dirty: overridePrice.trim() !== savedPrice.trim() || quantity.trim() !== savedQuantity.trim(),
    onRequestLeave: () => undefined,
    hardwareBack: false,
  });
  const [startTime, setStartTime] = useState("09:00");
  const [endTime, setEndTime] = useState("17:00");
  const [mode, setMode] = useState<StayPlaceScheduleMode>("fixed_slots");
  const currencyCode = selected?.currentPrice?.currency_code ?? null;

  const save = useMutation({
    mutationFn: async () => {
      if (!selected) throw new Error("stay_offering_not_found");
      if (selected.kind === "room") {
        const start = new Date(`${fromDate}T12:00:00Z`);
        const end = new Date(`${toDate}T12:00:00Z`);
        if (
          !Number.isFinite(start.getTime()) ||
          !Number.isFinite(end.getTime()) ||
          end < start
        ) {
          throw new Error("invalid_date_range");
        }
        const nights: Record<string, unknown>[] = [];
        for (
          let cursor = start;
          cursor <= end;
          cursor = new Date(cursor.getTime() + 86400000)
        ) {
          const row: Record<string, unknown> = {
            localDate: cursor.toISOString().slice(0, 10),
            sellableQuantity: asPositiveInteger(quantity),
            stopSell,
            minimumNights: 1,
          };
          const existing = (selected.roomNights ?? []).find(
            (night) => night.local_date === row.localDate,
          );
          if (existing) row.expectedVersion = existing.version;
          if (overridePrice && currencyCode) {
            row.priceOverrideMinor = minorFromMajor(
              Number(overridePrice),
              currencyCode,
            );
            row.currencyCode = currencyCode;
          }
          nights.push(row);
        }
        return upsertStayRoomNights({
          venueId,
          offeringId: selected.id,
          nights,
        });
      }
      const existingWindows = (selected.placeWindows ?? []).filter(
        (windowRow) =>
          windowRow.local_date >= fromDate && windowRow.local_date <= toDate,
      );
      if (existingWindows.length > 0) {
        return upsertStayPlaceWindows({
          venueId,
          windows: existingWindows.map((windowRow) => ({
            windowId: windowRow.id,
            expectedVersion: windowRow.version,
            stopSell,
            ...(overridePrice && currencyCode
              ? {
                  priceOverrideMinor: minorFromMajor(
                    Number(overridePrice),
                    currencyCode,
                  ),
                  currencyCode,
                }
              : {}),
          })),
        });
      }
      const scheduled = await upsertStayPlaceSchedule({
        venueId,
        offeringId: selected.id,
        schedule: buildStayPlaceSchedule({
          mode,
          timezone,
          fromDate,
          toDate,
          startTime,
          endTime,
          stopSell,
        }),
      });
      if (stopSell) return scheduled;
      const updated = scheduled.inventory.offerings.find(
        (offering) => offering.id === selected.id,
      );
      const rule = [...(updated?.placeScheduleRules ?? [])]
        .sort((left, right) => left.id.localeCompare(right.id))
        .at(-1);
      if (!rule) throw new Error("stay_schedule_rule_not_found");
      const materialized = await materializeStayPlaceWindows({
        venueId,
        scheduleRuleId: rule.id,
        fromDate,
        toDate: mode === "fixed_slots" ? fromDate : toDate,
      });
      const created =
        materialized.inventory.offerings
          .find((offering) => offering.id === selected.id)
          ?.placeWindows?.filter(
            (windowRow) =>
              windowRow.local_date >= fromDate &&
              windowRow.local_date <= toDate,
          ) ?? [];
      if (!overridePrice || !currencyCode || created.length === 0) {
        return materialized;
      }
      return upsertStayPlaceWindows({
        venueId,
        windows: created.map((windowRow) => ({
          windowId: windowRow.id,
          expectedVersion: windowRow.version,
          priceOverrideMinor: minorFromMajor(
            Number(overridePrice),
            currencyCode,
          ),
          currencyCode,
          stopSell: false,
        })),
      });
    },
    onSuccess: ({ inventory }) => {
      setSavedPrice(overridePrice);
      setSavedQuantity(quantity);
      queryClient.setQueryData(stayInventoryKeys.detail(venueId), inventory);
    },
  });

  if (!selected) {
    return (
      <Text style={styles.helper}>
        Add a Room or Place before setting availability.
      </Text>
    );
  }
  return (
    <View style={styles.availability}>
      <Text style={styles.label}>Offering</Text>
      <View style={styles.choices}>
        {offerings.map((offering) => (
          <Choice
            key={offering.id}
            label={offering.name}
            selected={offering.id === selected.id}
            onPress={() => setSelectedId(offering.id)}
            testID={`stay-availability-${offering.id}`}
          />
        ))}
      </View>
      <View style={styles.row}>
        <View style={styles.fieldPair}>
          <DateField
            label={selected.kind === "room" ? "First night" : "Start date"}
            accessibilityLabel={selected.kind === "room" ? "First night" : "Start date"}
            value={fromDate}
            onChangeValue={setFromDate}
            timeZone={timezone}
            testID="stay-availability-from"
          />
        </View>
        <View style={styles.fieldPair}>
          <DateField
            label={selected.kind === "room" ? "Last night" : "End date"}
            accessibilityLabel={selected.kind === "room" ? "Last night" : "End date"}
            value={toDate}
            onChangeValue={setToDate}
            min={fromDate === "" ? undefined : fromDate}
            timeZone={timezone}
            testID="stay-availability-to"
          />
        </View>
      </View>
      {selected.kind === "room" ? (
        <View style={styles.row}>
          <LabeledInput
            span="num"
            // #1532 §5 — "Sellable rooms" is trade jargon, and it arrived on
            // the screen an operator reaches straight after learning #1501's
            // plain-English vocabulary. It also had NO helper, on a form where
            // every other field has one.
            label={STAY_AVAILABILITY_COPY.openRooms.label}
            helper={STAY_AVAILABILITY_COPY.openRooms.helper}
            value={quantity}
            onChangeText={setQuantity}
            placeholder="1"
            keyboardType="numeric"
            testID="stay-night-quantity"
          />
          {canManageFinance ? (
            <LabeledInput
              span="num"
              label={`${STAY_AVAILABILITY_COPY.price.label}${currencyCode ? ` (${currencyCode})` : ""}`}
              helper={STAY_AVAILABILITY_COPY.price.helper}
              value={overridePrice}
              onChangeText={setOverridePrice}
              placeholder="Optional"
              keyboardType="decimal-pad"
              testID="stay-night-price"
            />
          ) : null}
        </View>
      ) : (
        <>
          <View style={styles.choices}>
            <Choice
              label="Fixed"
              selected={mode === "fixed_slots"}
              onPress={() => setMode("fixed_slots")}
              testID="stay-place-fixed"
            />
            <Choice
              label="Repeating"
              selected={mode === "repeating_windows"}
              onPress={() => setMode("repeating_windows")}
              testID="stay-place-repeating"
            />
            <Choice
              label="Full day"
              selected={mode === "full_day"}
              onPress={() => setMode("full_day")}
              testID="stay-place-full-day"
            />
          </View>
          <View style={styles.row}>
            <LabeledInput
              span="num"
              label="Starts"
              value={startTime}
              onChangeText={setStartTime}
              placeholder="09:00"
              testID="stay-place-start-time"
            />
            <LabeledInput
              span="num"
              label="Ends"
              value={endTime}
              onChangeText={setEndTime}
              placeholder="17:00"
              testID="stay-place-end-time"
            />
            {canManageFinance ? (
              <LabeledInput
                span="num"
                label={`${STAY_AVAILABILITY_COPY.price.label}${currencyCode ? ` (${currencyCode})` : ""}`}
                helper={STAY_AVAILABILITY_COPY.price.helper}
                value={overridePrice}
                onChangeText={setOverridePrice}
                placeholder="Optional"
                keyboardType="decimal-pad"
                testID="stay-place-price"
              />
            ) : null}
          </View>
        </>
      )}
      {/* #1532 §5 — "Stop sell / blackout" was a single unexplained toggle
          using two terms this product defines NOWHERE. It is now the same
          explained-choice grammar as the rest of the manager: two cards, one
          selected, each saying what it does to a guest. */}
      <View style={styles.choices}>
        <OptionCard
          label={STAY_AVAILABILITY_COPY.open.label}
          helper={STAY_AVAILABILITY_COPY.open.helper}
          icon="globe"
          selected={!stopSell}
          onPress={() => setStopSell(false)}
          testID="stay-availability-open"
        />
        <OptionCard
          label={STAY_AVAILABILITY_COPY.closed.label}
          // The second sentence is the one an operator actually needs BEFORE
          // tapping, and it is VERIFIED rather than assumed: `upsert_room_nights`
          // and `upsert_place_windows` contain zero references to
          // `stay_reservations`, `stay_reservation_lines`,
          // `stay_inventory_commitments`, `cancel`, `refund` or `DELETE`, and
          // `stop_sell` is read ONLY as a precondition on CREATING a booking
          // (`20270131013808_issue_1387_stay_inventory_management.sql:792-804`).
          helper={STAY_AVAILABILITY_COPY.closed.helper}
          icon="shield"
          selected={stopSell}
          onPress={() => setStopSell(true)}
          testID="stay-stop-sell"
        />
      </View>
      {save.isError ? (
        <Text style={styles.error}>{mutationCopy(save.error)}</Text>
      ) : null}
      <Button
        label={stopSell ? "Close these dates" : "Open these dates"}
        onPress={() => save.mutate()}
        loading={save.isPending}
        fullWidth
        testID="stay-availability-save"
      />
      {!canManageFinance ? (
        <Text style={styles.warning} testID="stay-availability-finance-copy">
          Your inventory changes will use the saved base price. Price overrides
          require Stay finance permission.
        </Text>
      ) : null}
      <View style={styles.calendarList}>
        <Text style={styles.label}>Current calendar</Text>
        {selected.kind === "room" ? (
          (selected.roomNights ?? []).length > 0 ? (
            (selected.roomNights ?? []).slice(0, 40).map((night) => (
              <View
                key={stayRoomNightCalendarKey(selected.id, night.local_date)}
                style={styles.calendarRow}
              >
                <Text style={styles.calendarDate}>{night.local_date}</Text>
                <Text style={styles.helper}>
                  {night.stop_sell
                    ? "Closed"
                    : `${night.sellable_quantity} room${night.sellable_quantity === 1 ? "" : "s"}`}
                  {night.price_override_minor && night.currency_code
                    ? ` · ${formatCurrency(
                        night.price_override_minor,
                        night.currency_code,
                        true,
                      )}`
                    : ""}
                </Text>
              </View>
            ))
          ) : (
            <Text style={styles.helper}>No Room nights saved yet.</Text>
          )
        ) : (selected.placeWindows ?? []).length > 0 ? (
          (selected.placeWindows ?? []).slice(0, 40).map((windowRow) => (
            <View key={windowRow.id} style={styles.calendarRow}>
              <Text style={styles.calendarDate}>{windowRow.local_date}</Text>
              <Text style={styles.helper}>
                {windowRow.stop_sell
                  ? "Closed"
                  : `${new Date(windowRow.starts_at).toLocaleTimeString([], {
                      hour: "2-digit",
                      minute: "2-digit",
                    })}–${new Date(windowRow.ends_at).toLocaleTimeString([], {
                      hour: "2-digit",
                      minute: "2-digit",
                    })}`}
                {windowRow.price_override_minor && windowRow.currency_code
                  ? ` · ${formatCurrency(
                      windowRow.price_override_minor,
                      windowRow.currency_code,
                      true,
                    )}`
                  : ""}
              </Text>
            </View>
          ))
        ) : (
          <Text style={styles.helper}>No Place windows saved yet.</Text>
        )}
      </View>
    </View>
  );
}

export function StayInventoryManager({
  brandId,
  venueId,
  mode,
}: {
  brandId: string;
  venueId: string;
  mode: "inventory" | "availability";
}): React.ReactElement {
  // #1484 — desktop gate ONLY via the canonical hook (I-DESKTOP-GATE-VIA-HOOK).
  const { isWideDesktop } = useResponsiveLayout();
  const inventory = useStayInventory(venueId);
  const [filter, setFilter] = useState<StayInventoryFilter>("all");
  const [search, setSearch] = useState("");
  const [editor, setEditor] = useState<StayOfferingRecord | "new" | null>(null);
  // #4691 — "Edit Room 101" opens the room type with that room found.
  const [editorRoomQuery, setEditorRoomQuery] = useState("");
  // #1532 §3 — the two halves of the ONE dismissal funnel.
  const [editorDirty, setEditorDirty] = useState(false);
  // #4453 — an unsaved Room or Place holds a brand switch (on a wide screen
  // the editor sits in the page, under the switcher). Its own close and
  // discard confirm are unchanged.
  useUnsavedChangesGuard({
    dirty: editor !== null && editorDirty,
    onRequestLeave: () => undefined,
    hardwareBack: false,
  });
  const [discardOpen, setDiscardOpen] = useState(false);
  const offerings = useMemo(
    () => inventory.data?.offerings ?? [],
    [inventory.data?.offerings],
  );
  const canManageInventory =
    inventory.data?.permissions.canManageInventory ?? false;
  const canManageFinance =
    inventory.data?.permissions.canManageFinance ?? false;
  const filtered = useMemo(
    () =>
      offerings.filter((offering) =>
        matchesStayInventoryFilter({ offering, filter, search }),
      ),
    [filter, offerings, search],
  );

  if (inventory.isPending) {
    return (
      <View style={styles.center}>
        <ActivityIndicator color={color.accent} />
        <Text style={styles.helper}>Loading Stay inventory…</Text>
      </View>
    );
  }
  if (inventory.isError && !inventory.data) {
    return (
      <View style={styles.center}>
        <Text style={styles.cardTitle}>Rooms & Places could not load</Text>
        <Text style={styles.helper}>
          Your saved data is safe. Check your connection and retry.
        </Text>
        <Button
          label="Retry"
          onPress={async () => {
            await inventory.refetch();
          }}
          testID="stay-inventory-retry"
        />
      </View>
    );
  }
  /**
   * #1532 §3 — THE EDITOR IS A COMMITTED TASK, AND THIS IS ITS ONE EXIT.
   *
   * Every affordance — the header Cancel, a scrim tap, a drag-dismiss, Android
   * hardware back — lands here. A clean draft leaves at once; a dirty one
   * raises `ConfirmDialog`. `Alert.alert` was NOT used and must not be: it is a
   * documented no-op on web, which is exactly how a guard becomes a dead Back
   * button on the surface that has no second chance.
   */
  const closeEditor = (): void => {
    // #4718 — every deliberate close (discarded, nothing changed, or saved)
    // ends the kept draft. A crash, a reload or the app being killed never
    // reaches here, which is exactly when the draft must survive. Ending it
    // first means the unmounting editor does not flush its pending write
    // back into it.
    if (editor !== null) {
      void endStayDraft(
        stayOfferingDraftKey(venueId, editor === "new" ? null : editor.id),
      );
    }
    setEditor(null);
    setEditorDirty(false);
    setDiscardOpen(false);
  };
  const requestClose = (source: StayEditorCloseSource): void => {
    if (resolveStayEditorClose({ dirty: editorDirty, source }) === "close") {
      closeEditor();
      return;
    }
    setDiscardOpen(true);
  };

  const editorElement =
    editor === null ? null : (
      <OfferingEditor
        brandId={brandId}
        venueId={venueId}
        existing={editor === "new" ? null : editor}
        canManageInventory={canManageInventory}
        canManageFinance={canManageFinance}
        onClose={() => requestClose("saved")}
        onRequestClose={requestClose}
        onDirtyChange={setEditorDirty}
        initialRoomQuery={editorRoomQuery}
      />
    );

  const discardDialog = (
    <ConfirmDialog
      visible={discardOpen}
      onClose={() => setDiscardOpen(false)}
      onConfirm={closeEditor}
      title={STAY_EDITOR_DISCARD_COPY.title}
      // The photo sentence is HONEST, not soft: photos upload to storage the
      // moment they are picked and `stayMediaService` has no delete path for an
      // unattached upload, so a discarded draft really does leave objects
      // behind. Cleaning them up is #1539; saying so is this issue's job.
      description={STAY_EDITOR_DISCARD_COPY.description}
      cancelLabel={STAY_EDITOR_DISCARD_COPY.cancelLabel}
      confirmLabel={STAY_EDITOR_DISCARD_COPY.confirmLabel}
      destructive
      cancelTestID="stay-offering-discard-cancel"
      confirmTestID="stay-offering-discard-confirm"
      testID="stay-offering-discard-dialog"
    />
  );

  /**
   * WIDE DESKTOP keeps #1501's in-workspace split column: the editor REPLACES
   * the list in place, beside its summary rail. Same behaviour, different
   * container — a bottom sheet on a 1440px monitor would be theatre.
   */
  if (isWideDesktop && editorElement !== null) {
    return (
      <>
        {editorElement}
        {discardDialog}
      </>
    );
  }
  return (
    <>
    <ScrollView
      contentContainerStyle={isWideDesktop ? styles.pageDesktop : styles.page}
      keyboardShouldPersistTaps="handled"
      testID="stay-inventory-list-scroll"
    >
      {inventory.isError ? (
        <View style={styles.offlineBanner}>
          <Text style={styles.warning}>
            You’re seeing saved inventory while offline. Reconnect before
            changing it.
          </Text>
        </View>
      ) : null}
      <View style={styles.titleRow}>
        <View style={styles.flex}>
          <Text style={styles.title}>
            {mode === "inventory" ? "Rooms & Places" : "Availability & pricing"}
          </Text>
          <Text style={styles.helper}>
            {mode === "inventory"
              ? "Rooms and reservable Places share one Stay manager."
              : "Manage Room nights and scheduled Place windows together."}
          </Text>
        </View>
        {mode === "inventory" ? (
          <Button
            label="Add"
            onPress={() => setEditor("new")}
            disabled={!canManageInventory}
            size="sm"
            testID="stay-inventory-add"
          />
        ) : null}
      </View>
      {mode === "inventory" ? (
        <>
          {!canManageInventory ? (
            <Text
              style={styles.warning}
              testID="stay-inventory-permission-copy"
            >
              Your role can view Rooms and Places, but Stay inventory permission
              is required to add or change them.
            </Text>
          ) : null}
          {/* #4691 — a room number finds its room type ("101"). */}
          <Input
            accessibilityLabel="Search rooms"
            value={search}
            onChangeText={setSearch}
            variant="search"
            placeholder="Room type or room number"
            clearable
            testID="stay-inventory-search"
          />
          {/* #1532 defect 4 — was a `SmartScrollView`, i.e. a
              KeyboardAwareScrollView, so tapping the search box above injected
              a keyboard-height spacer as a ROW ITEM and stretched every filter
              chip to ~324pt tall. `StayChipRow` is a bare RN scroller with no
              keyboard plumbing at all. */}
          <StayChipRow testID="stay-inventory-filters">
            {FILTERS.map((item) => (
              <Choice
                key={item.id}
                label={item.label}
                selected={filter === item.id}
                onPress={() => setFilter(item.id)}
                testID={`stay-filter-${item.id}`}
              />
            ))}
          </StayChipRow>
          {filtered.length === 0 ? (
            <GlassCard variant="base" contentStyle={styles.empty}>
              <BedDouble size={30} color={color.accent} />
              <Text style={styles.cardTitle}>
                {offerings.length === 0
                  ? "No Rooms or Places yet"
                  : search.trim().length > 0
                    ? `No room type or room matches "${search.trim()}"`
                    : "No matching inventory"}
              </Text>
              <Text style={styles.helper}>
                {offerings.length > 0 && search.trim().length > 0
                  ? "Clear the search to see every room type."
                  : "Add one Room or Place, or create several drafts in bulk."}
              </Text>
              <Button
                label="Add Room or Place"
                onPress={() => setEditor("new")}
                disabled={!canManageInventory}
                testID="stay-inventory-empty-add"
              />
            </GlassCard>
          ) : (
            filtered.map((offering) => (
              <OfferingRow
                key={offering.id}
                offering={offering}
                venueId={venueId}
                onEdit={(room) => {
                  setEditorRoomQuery(room ?? "");
                  setEditor(offering);
                }}
                canManageInventory={canManageInventory}
                canManageFinance={canManageFinance}
                search={search}
              />
            ))
          )}
        </>
      ) : (
        <GlassCard variant="base" contentStyle={styles.form}>
          <CalendarDays size={26} color={color.accent} />
          {canManageInventory ? (
            <AvailabilityManager
              venueId={venueId}
              offerings={offerings}
              timezone={inventory.data?.settings?.timezone ?? "UTC"}
              canManageFinance={canManageFinance}
            />
          ) : (
            <Text
              style={styles.warning}
              testID="stay-availability-permission-copy"
            >
              Stay inventory permission is required to open Room nights or Place
              windows.
            </Text>
          )}
        </GlassCard>
      )}
    </ScrollView>
    {/* #1532 §3 — PHONE / WEB-PHONE: the editor is a committed task in a
        full-height sheet. Behind its scrim the module pill row is PHYSICALLY
        untappable, so defect 3 — the tab that turns orange while the content
        stays on the Add form — becomes impossible rather than unlikely. The
        sheet's own `onRequestClose` IS Android hardware back, so back finally
        means "leave the editor" instead of "pop the whole manager and destroy
        23 fields with no prompt". */}
    <Sheet
      visible={editorElement !== null}
      onClose={() => requestClose("sheet-dismiss")}
      snapPoint="full"
      testID="stay-offering-editor-sheet"
    >
      {editorElement}
      {/*
        #1532 P0 — THE GUARD LIVES INSIDE THE SHEET, AND THAT IS NOT A STYLE
        CHOICE.

        `Sheet` and `ConfirmDialog` are both React Native `Modal`s. On iOS a
        `Modal` is a presented UIKit view controller, and a view controller
        presents exactly ONE thing at a time — so a dialog rendered as a SIBLING
        of an already-presented sheet never gets a window. It mounts, it renders,
        it is simply never on screen.

        Shipped as a sibling, that made the discard guard unreachable on iOS:
        a dirty Cancel did nothing, a scrim tap did nothing, and a drag parked
        the sheet off-screen behind a still-live full-screen scrim that swallowed
        every tap — the operator's only exit was force-quitting the app and
        losing all 23 fields. Android was unaffected, because RN `Modal` is a
        Dialog there and Dialogs stack, which is exactly why the Android leg
        passed and hid it.

        Nesting is also the established pattern, not a workaround:
        `VenueTableSheet.tsx` and `MenuItemSheet.tsx:134/220/239` both close
        `</Sheet>` AFTER their `ConfirmDialog`. This was the only Sheet +
        ConfirmDialog pair in the codebase that was not nested.

        `stayGuardReachability.issue1532.tester.render.test.tsx` A-1b/A-1c own
        this contract: every visible `Modal` beyond the outermost must be
        CONTAINED by it. Do not hoist this back out.
      */}
      {discardDialog}
    </Sheet>
    </>
  );
}

/** Geometry shared by every page measure below (see the note on `page`). */
const PAGE_BASE = {
  padding: space[4],
  // #1532 §4 — was `space[9] * 3` (144pt) of dead scroll sized for a bottom
  // nav that this route does not render. Now exactly the pinned action bar plus
  // one gutter: +44pt of real workspace back. (It does NOT offset the wrapped
  // module band, which MEASURED 142.0pt against a designed 96 — see
  // `STAY_PAGE_BOTTOM_PAD`.)
  paddingBottom: STAY_PAGE_BOTTOM_PAD,
  gap: STAY_SPACING.sectionToSection,
  width: "100%",
} as const;

const styles = StyleSheet.create({
  // #1484 — COMPLETE, MUTUALLY EXCLUSIVE measures; exactly ONE is selected.
  // NEVER layered as `[page, <override setting maxWidth to undefined>]` — on
  // react-native-web such an override does not clear the base declaration (the
  // base's atomic `r-maxWidth-*` class survives into the DOM), so the cap
  // silently persists. Omitting the KEY is the only form the web resolver
  // honours. (ORCH-1184 did exactly this for `desktopCentered`, which is why
  // the venue suite was never affected.)
  page: {
    ...PAGE_BASE,
    // Phone / web-phone readable measure (unchanged; tokenised).
    maxWidth: stayInventoryMaxWidth,
    alignSelf: "center",
  },
  // WIDE DESKTOP, the Rooms & Places / Availability LIST: no `maxWidth` key at
  // all — the shared SuiteDesktopShell workspace owns the gutters and the left
  // anchor, so the list fills the workspace instead of leaving a dead gutter.
  pageDesktop: {
    ...PAGE_BASE,
    alignSelf: "flex-start",
  },
  // WIDE DESKTOP, the embedded `OfferingEditor` EDITABLE FORM. "Fill the
  // screen" is right for tables and wrong for forms: a text field stretched
  // across a 2,000px monitor is unusable. The editor keeps the same readable
  // measure as Stay Settings (`suiteFormMaxWidth`), left-anchored — while the
  // surrounding LIST stays uncapped. That distinction is the point.
  pageForm: {
    ...PAGE_BASE,
    maxWidth: suiteFormMaxWidth,
    alignSelf: "flex-start",
  },
  // #1501 §5 — WIDE DESKTOP *with room for the summary rail*. The PAGE releases
  // its cap here and the measure discipline moves onto the form COLUMN
  // (`formColumnInRow`, capped at `stayEditorFormMaxWidth`), because a page
  // capped at 720 cannot hold 760 + 32 + 320. This is what unlocks the rail and
  // answers "it doesn't fill the space" WITHOUT producing a 1,400pt-wide text
  // input. Below the container threshold the editor keeps `pageForm` exactly as
  // it shipped. Complete objects, selected — never an override.
  pageEditorSplit: {
    ...PAGE_BASE,
    alignSelf: "flex-start",
  },
  // The editor body: form column beside the rail, or one stacked column.
  editorSplitRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    columnGap: space[7],
    width: "100%",
  },
  // #1532 §4 — section -> section is 32pt, the widest boundary on the page.
  editorStack: {
    width: "100%",
    minWidth: 0,
    gap: STAY_SPACING.sectionToSection,
  },
  // STACK measure — no flex-axis key (I-AXIS-SCOPED-FLEX).
  formColumn: {
    width: "100%",
    minWidth: 0,
    gap: STAY_SPACING.sectionToSection,
  },
  // ROW-ONLY: the readable measure of the form column itself. `flexShrink: 1`
  // + `flexBasis: 0` + `flexGrow: 1` means it takes everything the rail leaves,
  // up to its own cap.
  formColumnInRow: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 0,
    minWidth: 0,
    maxWidth: stayEditorFormMaxWidth,
    gap: STAY_SPACING.sectionToSection,
  },
  // ROW-ONLY: fixed rail. `position: "sticky"` is deliberately NOT used — RN
  // has no such value and RN-web support is unverified; a non-sticky rail is
  // correct without it.
  summaryRailInRow: {
    flexGrow: 0,
    flexShrink: 0,
    flexBasis: stayEditorSummaryWidth,
    width: stayEditorSummaryWidth,
  },
  // #1532 §4 — caption -> card is 8pt; title -> caption is 2pt and lives on
  // `sectionHead`. The `marginBottom` the caption used to carry is deleted: it
  // was a second, competing spacing source for the same boundary.
  // #1532 D5 — see the note at the phone return: absolute inset-0, so the host
  // carries NO flex-axis key and NO height while still filling the sheet body.
  editorRoot: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
  },
  section: { gap: STAY_SPACING.captionToCard },
  sectionHead: { gap: STAY_SPACING.sectionTitleToCaption },
  sectionTitle: { ...type.h1, color: color.text1 },
  sectionCaption: {
    ...type.small,
    color: color.text2,
    maxWidth: stayProseMaxWidth,
  },
  // ROW-ONLY (I-AXIS-SCOPED-FLEX) — the editor's Cancel / readiness strip.
  editorHeaderTop: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    columnGap: STAY_SPACING.fieldToFieldInRow,
  },
  headerCancel: {
    minHeight: 44,
    justifyContent: "center",
    paddingRight: space[4],
  },
  headerCancelText: {
    ...type.body,
    color: color.accent,
    fontWeight: "600",
  },
  pressedChrome: { opacity: 0.6 },
  // COMPLETE, MUTUALLY EXCLUSIVE pill measures — selected, never layered with
  // an override, so neither can silently keep the other's colour on web.
  pillReady: {
    borderRadius: radius.full,
    backgroundColor: color.successTint,
    paddingHorizontal: space[4],
    paddingVertical: space[1],
  },
  pillPending: {
    borderRadius: radius.full,
    backgroundColor: color.fill.inset,
    paddingHorizontal: space[4],
    paddingVertical: space[1],
  },
  pillReadyText: {
    ...type.caption,
    color: color.success,
    fontWeight: "700",
  },
  pillPendingText: {
    ...type.caption,
    color: color.text2,
    fontWeight: "700",
  },
  summaryBody: { gap: space[2] },
  summaryEyebrow: {
    ...type.label,
    color: color.text3,
    textTransform: "uppercase",
  },
  summaryHeadline: { ...type.h1, color: color.text1 },
  summaryNames: {
    ...type.small,
    color: color.text2,
    maxWidth: stayProseMaxWidth,
  },
  summaryFacts: { gap: 2 },
  summaryFact: { ...type.small, color: color.text2 },
  summaryChecks: { gap: 2 },
  // NEVER red on either branch: an unfinished draft is not an error.
  checkDone: { ...type.small, color: color.success },
  checkPending: { ...type.small, color: color.text3 },
  chipStrip: { flexDirection: "row", flexWrap: "wrap", gap: space[2] },
  chipStripText: {
    ...type.caption,
    color: color.text2,
    borderRadius: radius.full,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
    paddingHorizontal: space[4],
    paddingVertical: space[1],
  },
  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: space[6],
    gap: space[4],
  },
  titleRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space[4],
  },
  title: { ...type.h1, color: color.text1 },
  cardTitle: { ...type.h1, color: color.text1 },
  helper: { ...type.small, color: color.text2 },
  label: { ...type.small, color: color.text1, fontWeight: "700" },
  // #1501 §1 field anatomy — the helper sits between the LABEL and the INPUT,
  // never between an input and the next label (that ambiguity is what made the
  // old stack read as chaos). Capped at the prose measure so it wraps like
  // prose rather than running the width of a desktop column.
  fieldHelper: {
    ...type.caption,
    color: color.text2,
    maxWidth: stayProseMaxWidth,
  },
  flex: { flex: 1, minWidth: 0 },
  // #1532 §4 — CONTENT-node measure, passed as `contentStyle`. 24pt is the
  // stacked field-to-field boundary; on the card's `style` prop this rendered
  // as 0.0pt on a real device.
  form: { gap: STAY_SPACING.fieldToFieldStacked },
  /** label + helper are ONE unit at 2pt. */
  fieldLabelBlock: { gap: STAY_SPACING.labelToHelper },
  // ── #1501 §1 — AXIS-SCOPED FIELD MEASURES (I-AXIS-SCOPED-FLEX) ───────────
  // The deleted `field: { flex: 1, minWidth: 140, gap: space[1] }` carried a
  // flex-axis key and was applied under TWO different `flexDirection` contexts.
  // In `styles.form` (a column) `flex: 1` told every field to take an equal
  // share of the container HEIGHT; a field whose input carries `minHeight: 96`
  // then rendered taller than its allotted box, overflowed its own `View`, and
  // the next field's label painted on top. Same bug class as #1484's
  // `flexBasis: 320`. Each entry below is legal under exactly ONE
  // `flexDirection`, and its NAME says which.
  //
  // STACK — column context. NO flex-axis key at all, so nothing can ever
  // resolve against the cross axis again.
  fieldStack: {
    width: "100%",
    minWidth: 0,
    gap: STAY_SPACING.helperToInput,
  },
  // PAIR — a TEXT field inside `styles.row`. Grows into whatever the numeric
  // siblings leave behind (`flexBasis: 0` + `flexGrow: 1`).
  fieldPair: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 0,
    minWidth: stayFieldPairMinWidth,
    gap: STAY_SPACING.helperToInput,
  },
  // NUM — a NUMERIC field inside `styles.row`. It shares the line and grows
  // into it, CAPPED at the desktop measure — it does not demand that measure up
  // front. A `flexBasis: 220` here read correctly on desktop and wrapped both
  // numeric pairs onto separate rows on every phone (#1501 P2-2), because
  // `flexWrap` decides on the flex BASE size before any shrinking and a wrapped
  // item then owns its whole line, so `flexShrink` never engaged. Zero basis +
  // `maxWidth` gives the same desktop box and keeps the pair side by side at
  // 390pt and 320pt.
  fieldNum: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 0,
    minWidth: stayFieldNumMinWidth,
    maxWidth: stayFieldNumMaxWidth,
    gap: STAY_SPACING.helperToInput,
  },
  input: {
    minHeight: 46,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
    backgroundColor: color.fill.inset,
    paddingHorizontal: space[4],
    paddingVertical: space[2],
    ...type.body,
    color: color.text1,
  },
  // PROSE inputs are capped at a readable measure. Without the cap a
  // description box on a wide desktop column becomes a single unreadable line.
  multiline: {
    minHeight: 96,
    maxWidth: stayProseMaxWidth,
    textAlignVertical: "top",
    paddingTop: space[2],
  },
  inputDisabled: { opacity: 0.55 },
  // #1501 §1 — `twoCol` renamed to `row` because it is not always two columns;
  // it is THE row context, and it is the only place a `fieldPair`/`fieldNum`
  // measure is legal. `alignItems: "flex-start"` is LOAD-BEARING: RN's default
  // `stretch` makes every child as tall as the tallest sibling, which is the
  // second-order version of the same overlap bug.
  row: {
    flexDirection: "row",
    flexWrap: "wrap",
    columnGap: STAY_SPACING.fieldToFieldInRow,
    rowGap: STAY_SPACING.fieldToFieldInRow,
    alignItems: "flex-start",
  },
  choices: { flexDirection: "row", flexWrap: "wrap", gap: space[2] },
  choice: {
    borderRadius: radius.full,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
    paddingHorizontal: space[4],
    paddingVertical: space[2],
    backgroundColor: color.fill.inset,
  },
  choiceActive: {
    borderColor: color.accent,
    backgroundColor: color.accentTint,
  },
  choiceDisabled: { opacity: 0.55 },
  choiceText: { ...type.small, color: color.text2 },
  choiceTextActive: { color: color.accent, fontWeight: "700" },
  // #1501 §3 — an EXPLAINED choice is a card, not a pill: it has to hold a
  // label, a helper sentence and an example without truncating any of them.
  // ROW-ONLY (I-AXIS-SCOPED-FLEX): the name says `Row` because the flex-axis
  // keys below are only meaningful inside `styles.choices`
  // (`flexDirection: "row"`). Never apply this in a column.
  choiceRowCard: {
    borderRadius: radius.lg,
    minHeight: optionCardMinHeight,
    minWidth: optionCardMinWidth,
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 0,
    gap: 2,
    paddingVertical: space[4],
  },
  choiceHelper: { ...type.caption, color: color.text2 },
  choiceExample: { ...type.caption, color: color.text3 },
  photoBlock: { gap: space[2] },
  mediaStrip: { flexDirection: "row", flexWrap: "wrap", gap: space[2] },
  mediaThumbWrap: { position: "relative" },
  mediaThumb: {
    width: 76,
    height: 76,
    borderRadius: radius.md,
    backgroundColor: color.fill.inset,
  },
  mediaRemove: {
    position: "absolute",
    right: 4,
    top: 4,
    width: 24,
    height: 24,
    borderRadius: radius.full,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: scrim.modal,
  },
  mediaRemoveLocked: { opacity: 0.4 },
  error: { ...type.small, color: color.danger },
  warning: { ...type.small, color: color.warning },
  // #4718 — the character counter under a limited text field.
  charCounter: { textAlign: "right" },
  // #4718 — "We kept what you typed" above the form.
  draftNote: {
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.line,
    padding: space[3],
    gap: space[2],
  },
  draftNoteActions: { flexDirection: "row", gap: space[2] },
  ready: {
    ...type.small,
    color: color.success,
    flexDirection: "row",
    alignItems: "center",
  },
  empty: {
    minHeight: 240,
    alignItems: "center",
    justifyContent: "center",
    gap: space[4],
  },
  // CONTENT-node measure (#1532 §4) — passed as `contentStyle`.
  rowCard: { gap: space[4] },
  rowTop: { flexDirection: "row", gap: space[4] },
  rowTitleLine: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space[2],
  },
  cover: {
    width: 104,
    height: 104,
    borderRadius: radius.md,
    backgroundColor: color.fill.inset,
  },
  coverFallback: {
    width: 104,
    height: 104,
    borderRadius: radius.md,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: color.fill.inset,
  },
  status: { ...type.caption, color: color.accent, fontWeight: "800" },
  price: { ...type.body, color: color.text1, fontWeight: "700" },
  readiness: { gap: space[1] },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: space[2] },
  roomChips: { flexDirection: "row", flexWrap: "wrap", gap: space[1] },
  roomChip: {
    borderRadius: radius.full,
    borderWidth: 1,
    borderColor: color.lineStrong,
    backgroundColor: color.fill.tile,
    paddingHorizontal: space[2],
    paddingVertical: 2,
  },
  roomChipText: { ...type.caption, color: color.text1 },
  availability: { gap: space[4] },
  offlineBanner: {
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: color.warning,
    backgroundColor: color.warningTint,
    padding: space[4],
  },
  calendarList: { gap: space[2], marginTop: space[4] },
  calendarRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space[4],
    paddingVertical: space[2],
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: color.line,
  },
  calendarDate: {
    ...type.small,
    color: color.text1,
    fontWeight: "700",
  },
});

export default StayInventoryManager;
