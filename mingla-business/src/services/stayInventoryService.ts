import type {
  CreateStayOfferingInput,
  StayBulkJobResult,
  StayCurrencyReconciliationInput,
  StayFeeInput,
  StayInventoryAction,
  StayInventorySnapshot,
  StayMediaInput,
  StayPriceInput,
  StaySettingsInput,
} from "../types/stayInventory";
import { supabase } from "./supabase";

interface SuccessEnvelope<T> {
  kind: "success";
  data: T;
  requestId: string;
}

async function stayInventoryError(error: {
  message?: string;
  context?: unknown;
}): Promise<Error> {
  const context = error.context;
  if (
    context !== null &&
    context !== undefined &&
    typeof (context as Response).json === "function"
  ) {
    try {
      const body = (await (context as Response).json()) as {
        code?: string;
        field?: string;
        message?: string;
      };
      if (typeof body.code === "string") {
        // #4718 — a check-constraint refusal names its field
        // ("stay_value_out_of_range:description") so the editor can say which
        // field is too long. Callers match codes with `includes`, so the
        // suffix never hides the code.
        return new Error(
          typeof body.field === "string" && /^[a-z_]+$/.test(body.field)
            ? `${body.code}:${body.field}`
            : body.code,
        );
      }
    } catch {
      // Preserve the provider-safe fallback below.
    }
  }
  return new Error(error.message ?? "stay_inventory_request_failed");
}

export async function manageStayInventory<T>(input: {
  action: StayInventoryAction;
  venueId: string;
  payload?: Record<string, unknown>;
  expectedVersion?: number | null;
}): Promise<T> {
  const { data, error } = await supabase.functions.invoke<SuccessEnvelope<T>>(
    "manage-stay-inventory",
    {
      body: {
        action: input.action,
        venueId: input.venueId,
        payload: input.payload ?? {},
        expectedVersion: input.expectedVersion ?? null,
      },
    },
  );
  if (error) throw await stayInventoryError(error);
  if (!data || data.kind !== "success") {
    throw new Error("The Stay inventory service returned no result.");
  }
  return data.data;
}

export function getStayInventory(
  venueId: string,
): Promise<StayInventorySnapshot> {
  return manageStayInventory<StayInventorySnapshot>({
    action: "get",
    venueId,
  });
}

export function saveStaySettings(input: {
  venueId: string;
  settings: StaySettingsInput;
  expectedVersion?: number | null;
}): Promise<{ inventory: StayInventorySnapshot }> {
  return manageStayInventory({
    action: "save_settings",
    venueId: input.venueId,
    payload: input.settings as unknown as Record<string, unknown>,
    expectedVersion: input.expectedVersion,
  });
}

export function publishStay(input: {
  venueId: string;
  expectedVersion: number;
}): Promise<{ inventory: StayInventorySnapshot }> {
  return manageStayInventory({
    action: "publish_stay",
    venueId: input.venueId,
    expectedVersion: input.expectedVersion,
  });
}

export function createStayOffering(input: {
  venueId: string;
  offering: CreateStayOfferingInput;
}): Promise<{ inventory: StayInventorySnapshot; offeringId: string }> {
  return manageStayInventory({
    action: "create_offering",
    venueId: input.venueId,
    payload: input.offering as unknown as Record<string, unknown>,
  });
}

export function updateStayOffering(input: {
  venueId: string;
  offeringId: string;
  expectedVersion: number;
  patch: Partial<CreateStayOfferingInput>;
}): Promise<{ inventory: StayInventorySnapshot; offeringId: string }> {
  return manageStayInventory({
    action: "update_offering",
    venueId: input.venueId,
    expectedVersion: input.expectedVersion,
    payload: {
      offeringId: input.offeringId,
      ...input.patch,
    } as Record<string, unknown>,
  });
}

export function replaceStayUnits(input: {
  venueId: string;
  offeringId: string;
  expectedVersion: number;
  units: { name: string; externalReference?: string }[];
}): Promise<{ inventory: StayInventorySnapshot }> {
  return manageStayInventory({
    action: "replace_units",
    venueId: input.venueId,
    expectedVersion: input.expectedVersion,
    payload: { offeringId: input.offeringId, units: input.units },
  });
}

export function changeStayOfferingStatus(input: {
  venueId: string;
  offeringId: string;
  expectedVersion: number;
  status: "draft" | "live" | "paused" | "archived";
}): Promise<{ inventory: StayInventorySnapshot }> {
  return manageStayInventory({
    action: "change_status",
    venueId: input.venueId,
    expectedVersion: input.expectedVersion,
    payload: { offeringId: input.offeringId, status: input.status },
  });
}

export function setStayOfferingPolicy(input: {
  venueId: string;
  offeringId: string;
  expectedVersion: number;
  policy: NonNullable<CreateStayOfferingInput["policy"]>;
}): Promise<{ inventory: StayInventorySnapshot }> {
  return manageStayInventory({
    action: "set_policy",
    venueId: input.venueId,
    expectedVersion: input.expectedVersion,
    payload: { offeringId: input.offeringId, ...input.policy },
  });
}

export function setStayOfferingPrice(input: {
  venueId: string;
  offeringId: string;
  expectedVersion: number;
  price: StayPriceInput;
}): Promise<{ inventory: StayInventorySnapshot }> {
  return manageStayInventory({
    action: "set_price",
    venueId: input.venueId,
    expectedVersion: input.expectedVersion,
    payload: { offeringId: input.offeringId, ...input.price },
  });
}

export function replaceStayOfferingFees(input: {
  venueId: string;
  offeringId: string;
  expectedVersion: number;
  fees: StayFeeInput[];
}): Promise<{ inventory: StayInventorySnapshot }> {
  return manageStayInventory({
    action: "replace_fees",
    venueId: input.venueId,
    expectedVersion: input.expectedVersion,
    payload: { offeringId: input.offeringId, fees: input.fees },
  });
}

export function attachStayOfferingMedia(input: {
  venueId: string;
  offeringId: string;
  expectedVersion: number;
  media: StayMediaInput;
}): Promise<{ inventory: StayInventorySnapshot }> {
  return manageStayInventory({
    action: "attach_media",
    venueId: input.venueId,
    expectedVersion: input.expectedVersion,
    payload: { offeringId: input.offeringId, ...input.media },
  });
}

export function reorderStayOfferingMedia(input: {
  venueId: string;
  offeringId: string;
  expectedVersion: number;
  mediaIds: string[];
}): Promise<{ inventory: StayInventorySnapshot }> {
  return manageStayInventory({
    action: "reorder_media",
    venueId: input.venueId,
    expectedVersion: input.expectedVersion,
    payload: {
      offeringId: input.offeringId,
      mediaIds: input.mediaIds,
    },
  });
}

export function removeStayOfferingMedia(input: {
  venueId: string;
  mediaId: string;
  expectedVersion: number;
}): Promise<{ inventory: StayInventorySnapshot }> {
  return manageStayInventory({
    action: "remove_media",
    venueId: input.venueId,
    expectedVersion: input.expectedVersion,
    payload: { mediaId: input.mediaId },
  });
}

export function upsertStayRoomNights(input: {
  venueId: string;
  offeringId: string;
  nights: Record<string, unknown>[];
}): Promise<{ inventory: StayInventorySnapshot }> {
  return manageStayInventory({
    action: "upsert_room_nights",
    venueId: input.venueId,
    payload: { offeringId: input.offeringId, nights: input.nights },
  });
}

export function upsertStayPlaceSchedule(input: {
  venueId: string;
  offeringId: string;
  expectedVersion?: number | null;
  schedule: Record<string, unknown>;
}): Promise<{ inventory: StayInventorySnapshot }> {
  return manageStayInventory({
    action: "upsert_place_schedule",
    venueId: input.venueId,
    expectedVersion: input.expectedVersion,
    payload: { offeringId: input.offeringId, ...input.schedule },
  });
}

export function materializeStayPlaceWindows(input: {
  venueId: string;
  scheduleRuleId: string;
  fromDate: string;
  toDate: string;
}): Promise<{ inventory: StayInventorySnapshot }> {
  return manageStayInventory({
    action: "materialize_place_windows",
    venueId: input.venueId,
    payload: {
      scheduleRuleId: input.scheduleRuleId,
      fromDate: input.fromDate,
      toDate: input.toDate,
    },
  });
}

export function upsertStayPlaceWindows(input: {
  venueId: string;
  windows: Record<string, unknown>[];
}): Promise<{ inventory: StayInventorySnapshot }> {
  return manageStayInventory({
    action: "upsert_place_windows",
    venueId: input.venueId,
    payload: { windows: input.windows },
  });
}

export function bulkCreateStayOfferings(input: {
  venueId: string;
  idempotencyKey: string;
  items: CreateStayOfferingInput[];
}): Promise<StayBulkJobResult> {
  return manageStayInventory({
    action: "bulk_create",
    venueId: input.venueId,
    payload: {
      idempotencyKey: input.idempotencyKey,
      items: input.items,
    },
  });
}

export function resolveStayCurrencyReconciliation(input: {
  venueId: string;
  reconciliation: StayCurrencyReconciliationInput;
}): Promise<Record<string, unknown>> {
  return manageStayInventory({
    action: "resolve_currency_reconciliation",
    venueId: input.venueId,
    payload: input.reconciliation as unknown as Record<string, unknown>,
  });
}

/**
 * #4691 — one action on one named room. `expectedVersion` is the ROOM TYPE's
 * (offering's) version; the answer is the same snapshot `replace_units` gives.
 *  - out_of_service / back_in_service: off sale for a while; the QR code is kept.
 *  - remove: the room goes for good, the room type's count drops by one, and
 *    every other room keeps its QR code.
 *  - rename: same room, same QR code, new name.
 */
export type StayRoomActionOp = "out_of_service" | "back_in_service" | "remove" | "rename";

export function stayRoomAction(input: {
  venueId: string;
  unitId: string;
  op: StayRoomActionOp;
  expectedVersion: number;
  name?: string;
}): Promise<{ inventory: StayInventorySnapshot }> {
  return manageStayInventory({
    action: "room_action",
    venueId: input.venueId,
    expectedVersion: input.expectedVersion,
    payload: {
      unitId: input.unitId,
      op: input.op,
      ...(input.op === "rename" ? { name: (input.name ?? "").trim() } : {}),
    },
  });
}

export type StayFreeUnitReason = "booked" | "in_house" | "out_of_service";

/** One named room and whether it is free for every night of the dates asked. */
export interface StayFreeUnit {
  unitId: string;
  offeringId: string;
  offeringName: string;
  name: string;
  status: string;
  free: boolean;
  reason: StayFreeUnitReason | null;
  /** Only for staff the front desk allows; null otherwise. */
  guestName: string | null;
}

const FREE_UNIT_REASONS: readonly StayFreeUnitReason[] = ["booked", "in_house", "out_of_service"];

/** The server's `{ units: [...] }`, read defensively: a row without ids is dropped. */
export function parseStayFreeUnits(raw: unknown): StayFreeUnit[] {
  const units = (raw !== null && typeof raw === "object" ? (raw as { units?: unknown }).units : null) ?? [];
  if (!Array.isArray(units)) return [];
  const out: StayFreeUnit[] = [];
  for (const row of units) {
    if (row === null || typeof row !== "object") continue;
    const r = row as Record<string, unknown>;
    const s = (v: unknown): string | null => (typeof v === "string" && v.trim().length > 0 ? v.trim() : null);
    const unitId = s(r.unitId);
    const offeringId = s(r.offeringId);
    if (unitId === null || offeringId === null) continue;
    const reason = FREE_UNIT_REASONS.find((x) => x === r.reason) ?? null;
    const free = r.free === true;
    out.push({
      unitId,
      offeringId,
      offeringName: s(r.offeringName) ?? "Room",
      name: s(r.name) ?? "Room",
      status: s(r.status) ?? "active",
      free,
      // A room that is not free always says why (the server's own word, else "booked").
      reason: free ? null : (reason ?? "booked"),
      guestName: s(r.guestName),
    });
  }
  return out;
}

/** Which named rooms are free for [checkIn, checkOut). Optional: one room type only. */
export async function fetchStayFreeUnits(input: {
  venueId: string;
  checkIn: string;
  checkOut: string;
  offeringId?: string | null;
}): Promise<StayFreeUnit[]> {
  const data = await manageStayInventory<unknown>({
    action: "free_units",
    venueId: input.venueId,
    payload: {
      checkIn: input.checkIn,
      checkOut: input.checkOut,
      ...(input.offeringId ? { offeringId: input.offeringId } : {}),
    },
  });
  return parseStayFreeUnits(data);
}

/**
 * #4691 — plain words for the room lifecycle refusals (never the raw token).
 * `room` is the room's display name ("Room 104"); null when the refusal is
 * about the room type.
 */
export function stayRoomErrorCopy(error: unknown, op: StayRoomActionOp | "remove_type", room: string | null): string {
  const code = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  const name = room ?? "This room";
  if (code.includes("stay_room_booked")) {
    if (op === "out_of_service") {
      return `${name} can't go out of service yet. A guest is booked into it. Try again after the stay ends, or give the guest another room at the front desk.`;
    }
    return `${name} can't be removed yet. A guest is booked into it. Remove it after the stay ends, or set it out of service.`;
  }
  if (code.includes("stay_room_last_room")) {
    return `${name} is the last room of this type. Remove the room type instead.`;
  }
  if (code.includes("stay_room_name_taken")) {
    return "Another room of this type already has that name. Pick a different name.";
  }
  if (code.includes("stay_inventory_has_bookings")) {
    return "This room type has upcoming bookings, so it can't be removed. Pause it instead.";
  }
  if (code.includes("stay_version_conflict")) {
    return "This room type changed elsewhere. It's been refreshed, so try again.";
  }
  if (code.includes("forbidden")) {
    return "Your staff permission does not allow this change.";
  }
  return "That change did not save. Check your connection and try again.";
}
