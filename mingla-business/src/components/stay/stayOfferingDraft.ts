/**
 * #4718 — what the Room / Place editor keeps on this device while a host types.
 *
 * The editor held ~20 fields only in React state, so anything that unmounted it
 * (the phone killing the app while the host copied text from elsewhere, a web
 * reload, resizing across the 1024px breakpoint, the auth gate) wiped the work.
 * This module is the pure half of the fix: the draft's shape, its key, how a
 * stored blob is read back (defensively: it is device storage, it can be old,
 * partial or corrupt) and the database's text limits.
 *
 * NOT kept: removed photo ids. Removing a saved photo is already a server
 * mutation, so the saved room no longer has it. New photos ARE kept: they are
 * uploaded the moment they are picked, so a draft only holds their storage ids.
 */
import type {
  StayBookingMode,
  StayMediaInput,
  StayOfferingKind,
} from "../../types/stayInventory";
import { STAY_OFFERING_DRAFT_KEY_PREFIX } from "../../utils/stayOfferingDraftStorageKey";
// Type only: erased at build time, so this pure module pulls in no UI code.
import type { NameBuilderPending } from "../ui/NameBuilder";

export interface StayOfferingDraftFields {
  kind: StayOfferingKind;
  bulk: boolean;
  name: string;
  bulkNames: string[];
  description: string;
  quantity: string;
  capacity: string;
  maxGuests: string;
  price: string;
  feeLabel: string;
  feeAmount: string;
  policy: string;
  noShowPercent: string;
  amenities: string[];
  unitNames: string[];
  confirmationMode: StayBookingMode;
  namedUnits: boolean;
  sharedCapacity: boolean;
  overnightOnly: boolean;
  media: StayMediaInput[];
  /** Text typed into a builder or the amenity box but not added yet. */
  pending: StayPendingText;
}

/**
 * #4718 — what a name builder holds before the host adds it (the builder's own
 * shape: one definition). `prefix: null` means untouched: the builder shows its
 * default ("Room" / "Cabana"), which follows the kind. An emptied prefix is
 * `""`, never `null`, so the host can clear it.
 */
export type StayNamePending = NameBuilderPending;

export interface StayPendingText {
  bulkNames: StayNamePending;
  unitNames: StayNamePending;
  amenity: string;
}

export const emptyStayNamePending = (): StayNamePending => ({
  prefix: null,
  from: "",
  to: "",
  draft: "",
});

export const emptyStayPendingText = (): StayPendingText => ({
  bulkNames: emptyStayNamePending(),
  unitNames: emptyStayNamePending(),
  amenity: "",
});

/**
 * Generous caps for what a stored draft may bring back. They guard against a
 * corrupt blob, not the host: over-long text is cut, never refused, because
 * refusing would drop the whole draft (a saved amenity longer than the box's
 * own limit can be pulled back into it with Backspace).
 */
export const STAY_PENDING_LIMITS = {
  prefix: 120,
  number: 12,
  draft: 120,
  amenity: 200,
} as const;

/** The first `max` characters, counting code points (an emoji is one). */
function clip(value: string, max: number): string {
  const points = Array.from(value);
  return points.length > max ? points.slice(0, max).join("") : value;
}

function parseNamePending(value: unknown): StayNamePending | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const raw = value as Record<string, unknown>;
  if (
    (raw.prefix !== null && typeof raw.prefix !== "string") ||
    typeof raw.from !== "string" ||
    typeof raw.to !== "string" ||
    typeof raw.draft !== "string"
  ) {
    return null;
  }
  return {
    prefix: raw.prefix === null ? null : clip(raw.prefix, STAY_PENDING_LIMITS.prefix),
    from: clip(raw.from, STAY_PENDING_LIMITS.number),
    to: clip(raw.to, STAY_PENDING_LIMITS.number),
    draft: clip(raw.draft, STAY_PENDING_LIMITS.draft),
  };
}

/**
 * The pending text of a stored draft. A draft written before this field
 * existed restores with nothing pending, and each part is read on its own: a
 * malformed one comes back empty, the others as typed. Losing half a typed
 * word must never cost the host every field they finished, and the amenity
 * box may hold the only copy of a saved amenity (Backspace pulls the last
 * chip back into it).
 */
export function parseStayPendingText(value: unknown): StayPendingText {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return emptyStayPendingText();
  }
  const raw = value as Record<string, unknown>;
  return {
    bulkNames: parseNamePending(raw.bulkNames) ?? emptyStayNamePending(),
    unitNames: parseNamePending(raw.unitNames) ?? emptyStayNamePending(),
    amenity:
      typeof raw.amenity === "string"
        ? clip(raw.amenity, STAY_PENDING_LIMITS.amenity)
        : "",
  };
}

/**
 * #4718 — Save adds a half-typed amenity, as Enter would, but whole: a saved
 * amenity pulled back into the box (Backspace) may be longer than what the box
 * lets a host type, and Save must never cut it. A duplicate is already there,
 * so the text goes. With the list full nothing is added and the text stays in
 * the box, where the host can see it was not saved.
 */
export function stayCommitPendingAmenity(
  amenities: readonly string[],
  pending: string,
  maxCount: number,
): { amenities: string[]; pending: string } {
  const trimmed = pending.trim();
  if (trimmed.length === 0) return { amenities: [...amenities], pending: "" };
  const lower = trimmed.toLowerCase();
  if (amenities.some((value) => value.toLowerCase() === lower)) {
    return { amenities: [...amenities], pending: "" };
  }
  if (amenities.length >= maxCount) {
    return { amenities: [...amenities], pending };
  }
  return { amenities: [...amenities, trimmed], pending: "" };
}

/** The `Error.name` of Save's local refusal when the amenity list is full. */
export const STAY_AMENITY_CAP_ERROR = "StayAmenityCap";

/**
 * #4718 — what Save says when the list is full and a typed amenity would be
 * lost. Save refuses instead of saving without it: the save closes the editor
 * and clears the device draft, so the text would be gone.
 */
export function stayAmenityCapCopy(text: string, maxCount: number): string {
  const chars = Array.from(text.trim());
  const shown = chars.length > 40 ? `${chars.slice(0, 39).join("")}…` : chars.join("");
  return `“${shown}” isn’t in your amenities: ${maxCount} is the most you can add. Remove one, then Save again.`;
}

/**
 * What the pending text adds to the editor's "unsaved changes" signature.
 * Whitespace alone is nothing. A builder the host cannot see (bulk off, named
 * rooms off or shared spots) adds nothing either: its text is kept while the
 * editor is open and goes into the draft with any other unsaved change, but on
 * its own it never asks the host to discard words they cannot see. A prefix
 * counts only when it differs from the builder's default.
 */
export function stayPendingSignature(
  pending: StayPendingText,
  visible: { bulkNames: boolean; unitNames: boolean; defaultPrefix: string },
): string {
  const names = (value: StayNamePending, shown: boolean): unknown =>
    shown
      ? [
          value.prefix === null || value.prefix === visible.defaultPrefix
            ? null
            : value.prefix,
          value.from.trim(),
          value.to.trim(),
          value.draft.trim(),
        ]
      : null;
  return JSON.stringify([
    names(pending.bulkNames, visible.bulkNames),
    names(pending.unitNames, visible.unitNames),
    pending.amenity.trim(),
  ]);
}

export interface StayOfferingDraft {
  /** Epoch ms of the last write. */
  savedAt: number;
  /**
   * The saved room's version the edits were made against; null for a new one.
   * A draft made against an older version is never restored over a newer one.
   */
  baseVersion: number | null;
  /**
   * The brand currency the price and fee were typed in. If the brand's
   * currency changed since, those amounts are dropped on restore: 50 typed as
   * pounds must never come back as 50 naira.
   */
  currencyCode: string | null;
  fields: StayOfferingDraftFields;
}

/** A draft older than this is dropped rather than restored. */
export const STAY_DRAFT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
/** At most this many drafts are kept on a device; the oldest go first. */
export const STAY_DRAFT_MAX_COUNT = 20;
/** At most this many photos per room or place (the editor's own cap). */
const STAY_DRAFT_MAX_MEDIA = 20;

/**
 * The storage key of one draft: per venue, and per room (the new one, or each
 * saved one).
 */
export function stayOfferingDraftKey(
  venueId: string,
  offeringId: string | null,
): string {
  return `${STAY_OFFERING_DRAFT_KEY_PREFIX}${venueId}:${offeringId ?? "new"}`;
}

const isString = (value: unknown): value is string => typeof value === "string";
const isBoolean = (value: unknown): value is boolean =>
  typeof value === "boolean";
const stringList = (value: unknown): string[] | null =>
  Array.isArray(value) && value.every(isString) ? [...value] : null;

function mediaList(value: unknown): StayMediaInput[] | null {
  if (!Array.isArray(value) || value.length > STAY_DRAFT_MAX_MEDIA) return null;
  const media: StayMediaInput[] = [];
  for (const item of value) {
    if (typeof item !== "object" || item === null) return null;
    const raw = item as Record<string, unknown>;
    if (!isString(raw.storageObjectId) || raw.storageObjectId.length === 0) {
      return null;
    }
    const entry: StayMediaInput = { storageObjectId: raw.storageObjectId };
    if (isString(raw.altText)) entry.altText = raw.altText;
    if (isString(raw.checksumSha256)) entry.checksumSha256 = raw.checksumSha256;
    if (isBoolean(raw.isCover)) entry.isCover = raw.isCover;
    media.push(entry);
  }
  return media;
}

/**
 * The fields of a stored draft, or null when anything is missing or of the
 * wrong type. All or nothing: half a draft restored into the editor would be a
 * form the host never typed.
 */
export function parseStayOfferingDraftFields(
  value: unknown,
): StayOfferingDraftFields | null {
  if (typeof value !== "object" || value === null) return null;
  const raw = value as Record<string, unknown>;
  const bulkNames = stringList(raw.bulkNames);
  const amenities = stringList(raw.amenities);
  const unitNames = stringList(raw.unitNames);
  const media = mediaList(raw.media);
  if (
    (raw.kind !== "room" && raw.kind !== "place") ||
    (raw.confirmationMode !== "request" && raw.confirmationMode !== "instant") ||
    !isBoolean(raw.bulk) ||
    !isBoolean(raw.namedUnits) ||
    !isBoolean(raw.sharedCapacity) ||
    !isBoolean(raw.overnightOnly) ||
    !isString(raw.name) ||
    !isString(raw.description) ||
    !isString(raw.quantity) ||
    !isString(raw.capacity) ||
    !isString(raw.maxGuests) ||
    !isString(raw.price) ||
    !isString(raw.feeLabel) ||
    !isString(raw.feeAmount) ||
    !isString(raw.policy) ||
    !isString(raw.noShowPercent) ||
    bulkNames === null ||
    amenities === null ||
    unitNames === null ||
    media === null
  ) {
    return null;
  }
  return {
    kind: raw.kind,
    bulk: raw.bulk,
    name: raw.name,
    bulkNames,
    description: raw.description,
    quantity: raw.quantity,
    capacity: raw.capacity,
    maxGuests: raw.maxGuests,
    price: raw.price,
    feeLabel: raw.feeLabel,
    feeAmount: raw.feeAmount,
    policy: raw.policy,
    noShowPercent: raw.noShowPercent,
    amenities,
    unitNames,
    confirmationMode: raw.confirmationMode,
    namedUnits: raw.namedUnits,
    sharedCapacity: raw.sharedCapacity,
    overnightOnly: raw.overnightOnly,
    media,
    pending: parseStayPendingText(raw.pending),
  };
}

export type StayDraftRestore =
  | { kind: "none" }
  | { kind: "restore"; draft: StayOfferingDraft; moneyDropped: boolean }
  /** There was a draft, but the saved room changed since: not restored. */
  | { kind: "stale" };

/**
 * What the editor should do with a stored draft when it opens.
 *
 * - Nothing stored, unreadable, from the future or older than 30 days: none.
 * - Made for a saved room whose version has moved on since (a change on
 *   another device, a room action, a removed photo): stale. Restoring it would
 *   write old values over newer ones, and the save would be refused anyway.
 * - Otherwise: restore.
 */
export function resolveStayDraftRestore(input: {
  stored: unknown;
  now: number;
  /**
   * The saved room's latest known version (the react-query cache, the same
   * source the draft's `baseVersion` is written from); null for a new one.
   */
  currentVersion: number | null;
  /** The brand's currency now, or null while it is unknown. */
  currencyCode: string | null;
  /**
   * Whether `to` was reached from `from` only through this device's own
   * writes (a save still landing after a remount). Such a draft is not stale.
   */
  ownRun?: (from: number | null, to: number | null) => boolean;
}): StayDraftRestore {
  const { stored, now, currentVersion } = input;
  if (typeof stored !== "object" || stored === null) return { kind: "none" };
  const raw = stored as Record<string, unknown>;
  const savedAt = raw.savedAt;
  if (
    typeof savedAt !== "number" ||
    !Number.isFinite(savedAt) ||
    savedAt > now + 60_000 ||
    now - savedAt > STAY_DRAFT_MAX_AGE_MS
  ) {
    return { kind: "none" };
  }
  const baseVersion = raw.baseVersion;
  if (
    baseVersion !== null &&
    (typeof baseVersion !== "number" || !Number.isInteger(baseVersion))
  ) {
    return { kind: "none" };
  }
  const draftCurrency = raw.currencyCode;
  if (draftCurrency !== null && typeof draftCurrency !== "string") {
    return { kind: "none" };
  }
  const fields = parseStayOfferingDraftFields(raw.fields);
  if (fields === null) return { kind: "none" };
  // A draft for a new room carries no version; one for a saved room must match.
  if ((baseVersion === null) !== (currentVersion === null)) {
    return { kind: "none" };
  }
  if (
    currentVersion !== null &&
    baseVersion !== currentVersion &&
    !(input.ownRun?.(baseVersion, currentVersion) ?? false)
  ) {
    return { kind: "stale" };
  }
  const typedMoney = fields.price.trim() !== "" || fields.feeAmount.trim() !== "";
  // Only a KNOWN change of currency drops the amounts: while either side is
  // unknown (the brand's currency was still loading) the amounts are kept.
  const moneyDropped =
    typedMoney &&
    draftCurrency !== null &&
    input.currencyCode !== null &&
    draftCurrency !== input.currencyCode;
  return {
    kind: "restore",
    moneyDropped,
    draft: {
      savedAt,
      baseVersion,
      currencyCode: draftCurrency,
      fields: moneyDropped ? { ...fields, price: "", feeAmount: "" } : fields,
    },
  };
}

/**
 * Which stored drafts to delete: expired ones, unreadable ones, and all but the
 * newest `STAY_DRAFT_MAX_COUNT`. Each draft is its own storage key, so two web
 * tabs editing different rooms never overwrite each other's work.
 */
export function stayDraftKeysToPrune(
  entries: readonly { key: string; savedAt: number | null }[],
  now: number,
): string[] {
  const readable = entries
    .filter(
      (entry): entry is { key: string; savedAt: number } =>
        entry.savedAt !== null && now - entry.savedAt <= STAY_DRAFT_MAX_AGE_MS,
    )
    .sort((a, b) => b.savedAt - a.savedAt);
  const keep = new Set(
    readable.slice(0, STAY_DRAFT_MAX_COUNT).map((entry) => entry.key),
  );
  return entries.map((entry) => entry.key).filter((key) => !keep.has(key));
}

/**
 * After a bulk create that partly failed, the names still to create: the
 * failed items, by their index in the request. The created ones must leave
 * the form, or the next "Create drafts" (or a restored draft) makes them twice.
 * When the response cannot be read item by item, every name stays: a
 * duplicate the host can delete beats a room they typed and lost.
 */
export function stayBulkNamesStillToCreate(
  names: readonly string[],
  /** `StayBulkJobResult.items`; the RPC's `jsonb_agg` can also return null. */
  items: unknown,
): string[] {
  if (!Array.isArray(items)) return [...names];
  const created = new Set<number>();
  for (const item of items as unknown[]) {
    if (typeof item !== "object" || item === null) continue;
    const row = item as { status?: unknown; item_index?: unknown };
    if (
      row.status === "succeeded" &&
      typeof row.item_index === "number" &&
      Number.isInteger(row.item_index)
    ) {
      created.add(row.item_index);
    }
  }
  return names.filter((_, index) => !created.has(index));
}

// ── Text limits ─────────────────────────────────────────────────────────────
// The database's CHECK constraints (20270131013807_issue_1387_stay_inventory
// _schema.sql). Postgres counts characters (code points), and trims the name
// and labels with btrim; JavaScript's `.length` counts UTF-16 units, which
// would call an emoji two characters. Count the way the database does.

export const STAY_TEXT_LIMITS = {
  name: 120,
  description: 5000,
  feeLabel: 80,
  unitName: 120,
} as const;

/** Characters as Postgres's `char_length` counts them. */
export function stayCharCount(value: string): number {
  return Array.from(value).length;
}

export type StayLengthProblem =
  | { field: "name"; over: number }
  | { field: "description"; over: number }
  | { field: "feeLabel"; over: number }
  | { field: "unitName"; value: string; over: number }
  | { field: "bulkName"; value: string; over: number };

/**
 * Every text the save would send that the database would refuse as too long.
 * Mirrors what the save sends: every text trimmed (`makeOffering` sends
 * `description.trim()`), so a trailing newline never counts.
 */
export function stayDraftLengthProblems(input: {
  bulk: boolean;
  name: string;
  bulkNames: readonly string[];
  description: string;
  feeLabel: string;
  unitNames: readonly string[];
  /** Fee label and room names are only sent when the host may set them. */
  sendsFeeLabel: boolean;
  sendsUnitNames: boolean;
}): StayLengthProblem[] {
  const problems: StayLengthProblem[] = [];
  const over = (value: string, limit: number): number =>
    stayCharCount(value) - limit;
  if (input.bulk) {
    for (const value of input.bulkNames) {
      const by = over(value.trim(), STAY_TEXT_LIMITS.name);
      if (by > 0) problems.push({ field: "bulkName", value: value.trim(), over: by });
    }
  } else {
    const by = over(input.name.trim(), STAY_TEXT_LIMITS.name);
    if (by > 0) problems.push({ field: "name", over: by });
  }
  const description = over(
    input.description.trim(),
    STAY_TEXT_LIMITS.description,
  );
  if (description > 0) problems.push({ field: "description", over: description });
  if (input.sendsFeeLabel) {
    const by = over(input.feeLabel.trim(), STAY_TEXT_LIMITS.feeLabel);
    if (by > 0) problems.push({ field: "feeLabel", over: by });
  }
  if (input.sendsUnitNames) {
    for (const value of input.unitNames) {
      const by = over(value.trim(), STAY_TEXT_LIMITS.unitName);
      if (by > 0) problems.push({ field: "unitName", value: value.trim(), over: by });
    }
  }
  return problems;
}

const characters = (count: number): string =>
  `${count.toLocaleString("en-US")} character${count === 1 ? "" : "s"}`;

/** The start of a long value, cut on a character, never inside an emoji. */
const snippet = (value: string): string => {
  const chars = Array.from(value);
  return chars.length > 40 ? `${chars.slice(0, 40).join("")}…` : value;
};

/** One plain sentence for the first problem, saying exactly what to cut. */
export function stayLengthProblemCopy(problem: StayLengthProblem): string {
  switch (problem.field) {
    case "name":
      return `The name is ${characters(problem.over)} too long. Keep it to ${STAY_TEXT_LIMITS.name} characters.`;
    case "bulkName":
      return `“${snippet(problem.value)}” is ${characters(problem.over)} too long. Keep each name to ${STAY_TEXT_LIMITS.name} characters.`;
    case "description":
      return `The description is ${characters(problem.over)} too long. Keep it to ${STAY_TEXT_LIMITS.description.toLocaleString("en-US")} characters.`;
    case "feeLabel":
      return `The fee name is ${characters(problem.over)} too long. Keep it to ${STAY_TEXT_LIMITS.feeLabel} characters.`;
    case "unitName":
      return `The room name “${snippet(problem.value)}” is ${characters(problem.over)} too long. Keep each to ${STAY_TEXT_LIMITS.unitName} characters.`;
  }
}

/**
 * The counter under a limited field: shown from 80% of the limit, so a host
 * typing a long description sees it coming instead of finding out on save.
 */
export function stayCharCounter(
  value: string,
  limit: number,
): { label: string; over: boolean } | null {
  const count = stayCharCount(value);
  if (count < Math.floor(limit * 0.8)) return null;
  return {
    label: `${count.toLocaleString("en-US")} / ${limit.toLocaleString("en-US")}`,
    over: count > limit,
  };
}

// ── When to write ──────────────────────────────────────────────────────────

export type StayDraftWrite = "write" | "clear" | "none";

/**
 * What the editor does with storage after a render. Pure, so the rules that
 * decide whether a host's work survives are proved in the required suite.
 *
 * - Before the stored draft has been read (`ready` false): nothing. Writing
 *   the still-empty form would replace the draft about to be restored.
 * - After the save landed or the draft was cleared (`committed`): nothing,
 *   so a late write can never bring back a draft the host is done with.
 * - Unsaved changes: write.
 * - No unsaved changes, but this editor wrote a draft earlier (the host
 *   undid their edits): clear. A draft is only cleared by the editor that
 *   wrote it, never on the render between a restore and its state landing.
 */
export function stayDraftWriteDecision(input: {
  ready: boolean;
  committed: boolean;
  dirty: boolean;
  wroteThisSession: boolean;
}): StayDraftWrite {
  if (!input.ready || input.committed) return "none";
  if (input.dirty) return "write";
  return input.wroteThisSession ? "clear" : "none";
}

/**
 * Whether to say "We kept what you typed". A draft written seconds ago is the
 * same editing session coming back (the editor moved between the page and a
 * sheet when the window was resized): restore it without a note.
 */
export const STAY_DRAFT_QUIET_RESTORE_MS = 10_000;

export function stayDraftAnnounceRestore(savedAt: number, now: number): boolean {
  return now - savedAt >= STAY_DRAFT_QUIET_RESTORE_MS;
}
