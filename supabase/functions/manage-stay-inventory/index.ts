import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-request-id",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const actions = new Set([
  "get",
  "save_settings",
  "publish_stay",
  "create_offering",
  "update_offering",
  "replace_units",
  "change_status",
  "set_policy",
  "set_price",
  "replace_fees",
  "attach_media",
  "reorder_media",
  "remove_media",
  "bulk_create",
  "upsert_room_nights",
  "upsert_place_schedule",
  "materialize_place_windows",
  "upsert_place_windows",
  "resolve_currency_reconciliation",
  // #4691: one room's lifecycle and which rooms are free for some dates.
  "room_action",
  "free_units",
]);
const MAX_REQUEST_BYTES = 1_048_576;

type RequestBody = {
  action?: string;
  venueId?: string;
  payload?: Record<string, unknown>;
  expectedVersion?: number | null;
};

type RpcError = { message?: string; code?: string };
type RpcClient = {
  rpc: (
    name: string,
    params: Record<string, unknown>,
  ) => Promise<{ data: unknown; error: RpcError | null }>;
};

function hasUnsafeNumber(value: unknown, depth = 0): boolean {
  if (depth > 12) return true;
  if (typeof value === "number") return !Number.isSafeInteger(value);
  if (Array.isArray(value)) {
    return value.some((item) => hasUnsafeNumber(item, depth + 1));
  }
  if (value && typeof value === "object") {
    return Object.values(value).some((item) =>
      hasUnsafeNumber(item, depth + 1)
    );
  }
  return false;
}

// #4490 R4J-N21 — payload fields the database reads as lists. A present value
// that is not a JSON array (an object, a string, null) is refused here as the
// plain invalid-payload answer (422) instead of reaching SQL, where it used to
// surface as "cannot extract elements from an object" (500). The database
// refuses the same shapes too (biz_manage_stay_inventory, J-16l..q).
const LIST_FIELDS = ["fees", "items", "nights", "windows", "units", "mediaIds"];

export function hasInvalidListShape(payload: unknown): boolean {
  // No payload is read as {} (unchanged).
  if (payload === undefined || payload === null) return false;
  if (typeof payload !== "object" || Array.isArray(payload)) return true;
  const record = payload as Record<string, unknown>;
  for (const field of LIST_FIELDS) {
    if (field in record && !Array.isArray(record[field])) return true;
  }
  for (const listField of ["items", "nights", "windows"]) {
    const list = record[listField];
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (item === null || typeof item !== "object" || Array.isArray(item)) {
        return true;
      }
      if (
        listField === "items" &&
        "fees" in (item as Record<string, unknown>) &&
        !Array.isArray((item as Record<string, unknown>).fees)
      ) {
        return true;
      }
    }
  }
  return false;
}

export type ManageStayInventoryDependencies = {
  createRpcClient?: (
    url: string,
    anonKey: string,
    authHeader: string,
  ) => RpcClient;
  createServiceRpcClient?: (
    url: string,
    serviceKey: string,
  ) => RpcClient;
};

async function captureMaterializationAlert(
  _error: RpcError,
  body: RequestBody,
  requestId: string,
  dependencies: ManageStayInventoryDependencies,
): Promise<void> {
  if (body.action !== "materialize_place_windows") return;
  const url = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (!url || !serviceKey) return;
  const service = dependencies.createServiceRpcClient?.(url, serviceKey) ??
    createClient(url, serviceKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    }) as unknown as RpcClient;
  const payload = body.payload ?? {};
  const offeringId =
    typeof payload.offeringId === "string" && UUID.test(payload.offeringId)
      ? payload.offeringId
      : null;
  const safeMetadata = {
    scheduleRuleId: typeof payload.scheduleRuleId === "string" &&
        UUID.test(payload.scheduleRuleId)
      ? payload.scheduleRuleId
      : null,
    fromDate:
      typeof payload.fromDate === "string" && ISO_DATE.test(payload.fromDate)
        ? payload.fromDate
        : null,
    toDate: typeof payload.toDate === "string" && ISO_DATE.test(payload.toDate)
      ? payload.toDate
      : null,
    expectedVersion: body.expectedVersion ?? null,
    errorCode: "materialization_failed",
  };
  const { error: alertError } = await service.rpc(
    "issue_1427_record_stay_operation_alert",
    {
      p_alert_key: `stay:materialization_failed:${requestId}`,
      p_alert_kind: "materialization_failed",
      p_severity: "warning",
      p_venue_id: body.venueId,
      p_group_id: null,
      p_offering_id: offeringId,
      p_request_id: requestId,
      p_safe_metadata: safeMetadata,
    },
  );
  if (alertError) {
    console.warn(JSON.stringify({
      event: "stay_operation_alert_capture_failed",
      kind: "materialization_failed",
      requestId,
    }));
  }
}

function json(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

/**
 * #4718 — the Stay tables' CHECK constraints (a name of 1–120 characters, a
 * description of up to 5,000, a fee label of up to 80, counts in range) used to
 * reach the host as a 500 `internal_error`, which the editor could only explain
 * as a connection problem. A check violation is the host's input, not a server
 * fault: it is a 422 that names the field, and it never echoes database text.
 * Postgres names an inline column check `<table>_<column>_check`.
 */
const CHECK_CONSTRAINT_NAME = /violates check constraint "([a-z0-9_]+)"/;
const STAY_CHECK_FIELDS: ReadonlyArray<readonly [RegExp, string]> = [
  [/^stay_offerings_name_check$/, "name"],
  [/^stay_offerings_description_check$/, "description"],
  [/^stay_offerings_summary_check$/, "summary"],
  [/^stay_units_name_check$/, "unit_name"],
  [/^stay_fee_versions_label_check$/, "fee_label"],
  [/^stay_policy_versions_cancellation_policy_check$/, "policy"],
  [/^stay_offerings_quantity_check$/, "quantity"],
  [/^stay_offerings_capacity_check$/, "capacity"],
  [/^stay_offerings_min_guests_check$/, "max_guests"],
  // `max_guests BETWEEN min_guests AND 1000` names two columns, so Postgres
  // calls it `<table>_check`; it is the only such check on stay_offerings.
  [/^stay_offerings_check$/, "max_guests"],
];

/** The editor field a Stay check violation refers to, or null when unknown. */
export function stayCheckViolationField(
  message: string | undefined,
): string | null {
  const constraint = message?.match(CHECK_CONSTRAINT_NAME)?.[1] ?? null;
  if (constraint === null) return null;
  return STAY_CHECK_FIELDS.find(([pattern]) => pattern.test(constraint))?.[1] ??
    null;
}

function errorResponse(
  error: RpcError,
  requestId: string,
): Response {
  const raw = error.message ?? "internal_error";
  const known = [
    "unauthorized",
    "forbidden",
    "stay_venue_not_found",
    "stay_offering_not_found",
    "stay_room_not_found",
    "stay_place_not_found",
    "stay_media_not_found",
    "stay_schedule_rule_not_found",
    "reconciliation_not_found",
    "stay_version_conflict",
    "stay_media_set_changed",
    "stay_money_set_changed",
    "currency_reconciliation_required",
    "stay_currency_reconciliation_required",
    "paid_currency_not_ready",
    "stay_publish_incomplete",
    "stay_live_cover_required",
    "stay_currency_required",
    "currency_mismatch",
    "stay_invalid_offering_kind",
    "stay_invalid_inventory_mode",
    "stay_invalid_inventory_basis",
    "stay_media_object_invalid",
    "stay_named_unit_not_allowed",
    "stay_unit_quantity_exceeded",
    "stay_units_require_archive",
    // #4691: a room type cannot switch between pooled and named rooms while
    // it has live holds or bookings, nor drop below what is already booked.
    "stay_inventory_has_bookings",
    "stay_room_count_below_bookings",
    // #4691 room lifecycle: a room a guest holds cannot be removed or taken
    // out of service; a room type keeps at least one room; room names are
    // unique within a room type.
    "stay_room_booked",
    "stay_room_last_room",
    "stay_room_name_taken",
    "stay_settings_required",
    "stay_authoring_disabled",
    "stay_venue_not_approved",
    "stay_date_outside_horizon",
    "stay_place_window_not_found",
    "stay_idempotency_conflict",
    "stay_invalid_bulk_request",
    "stay_invalid_action",
    "stay_date_range_too_large",
    "stay_dst_gap",
    "stay_dst_fold",
    "fx_snapshot_stale",
    "fx_unavailable",
    // #4490: a row id the uuid type cannot read is refused as invalid input
    // (422), never a server error.
    "stay_invalid_payload",
    // issue #3645 — biz_publish_stay refuses a member who has not accepted the
    // current Organiser Terms. Last in the list so every older code keeps the
    // match it had; the Host app opens the acceptance sheet on this code.
    "mingla_tos_not_accepted",
  ].find((code) => raw.includes(code));
  // #4718 — named refusals above also use SQLSTATE 23514, so only a REAL
  // constraint violation (Postgres's own message) that matched no named code
  // becomes `stay_value_out_of_range`.
  if (
    known === undefined &&
    error.code === "23514" &&
    CHECK_CONSTRAINT_NAME.test(raw)
  ) {
    const field = stayCheckViolationField(raw);
    // The constraint NAME only (never the row text): a field-less refusal is
    // a check the editor cannot point at, which usually means our own bug.
    console.warn(JSON.stringify({
      event: "stay_inventory_refusal",
      code: "stay_value_out_of_range",
      field,
      constraint: raw.match(CHECK_CONSTRAINT_NAME)?.[1] ?? null,
      dbCode: error.code,
      requestId,
    }));
    return json(422, {
      kind: "error",
      code: "stay_value_out_of_range",
      ...(field === null ? {} : { field }),
      message: "stay value out of range",
      requestId,
    });
  }
  // #4718 — text Postgres cannot store (a NUL character, a lone half of an
  // emoji pasted from another app) is also the host's input, not our fault.
  if (
    known === undefined &&
    (error.code === "22P05" || error.code === "22021")
  ) {
    console.warn(JSON.stringify({
      event: "stay_inventory_refusal",
      code: "stay_text_unsupported_characters",
      dbCode: error.code,
      requestId,
    }));
    return json(422, {
      kind: "error",
      code: "stay_text_unsupported_characters",
      message: "stay text unsupported characters",
      requestId,
    });
  }
  const code = known ?? "internal_error";
  const status = code === "unauthorized"
    ? 401
    : code === "forbidden"
    ? 403
    : code.endsWith("_not_found")
    ? 404
    : [
        "stay_version_conflict",
        "stay_media_set_changed",
        "stay_money_set_changed",
        "stay_idempotency_conflict",
        "currency_reconciliation_required",
        "stay_currency_reconciliation_required",
        "paid_currency_not_ready",
        "stay_publish_incomplete",
        "stay_live_cover_required",
        "stay_authoring_disabled",
        "stay_venue_not_approved",
        "mingla_tos_not_accepted",
      ].includes(code)
    ? 409
    : code === "fx_unavailable"
    ? 503
    : code === "internal_error"
    ? 500
    : 422;

  if (status === 500) {
    console.error(JSON.stringify({
      event: "stay_inventory_failure",
      code,
      dbCode: error.code ?? null,
      requestId,
    }));
  }
  return json(status, {
    kind: "error",
    code,
    message: status === 500
      ? "We couldn’t update this Stay. Try again."
      : code === "mingla_tos_not_accepted"
      ? "Accept the Organiser Terms to publish this Stay."
      : code.replaceAll("_", " "),
    requestId,
  });
}

export async function handleManageStayInventory(
  req: Request,
  dependencies: ManageStayInventoryDependencies = {},
): Promise<Response> {
  const callerRequestId = req.headers.get("x-request-id") ?? "";
  const requestId = UUID.test(callerRequestId)
    ? callerRequestId
    : crypto.randomUUID();
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return json(405, {
      kind: "error",
      code: "method_not_allowed",
      requestId,
    });
  }
  const authHeader = req.headers.get("authorization") ?? "";
  if (!/^Bearer\s+.+$/i.test(authHeader)) {
    return json(401, {
      kind: "error",
      code: "unauthorized",
      message: "Sign in to manage this Stay.",
      requestId,
    });
  }

  let body: RequestBody;
  try {
    const rawBody = await req.text();
    if (new TextEncoder().encode(rawBody).byteLength > MAX_REQUEST_BYTES) {
      return json(413, {
        kind: "error",
        code: "request_too_large",
        message: "This Stay update is too large.",
        requestId,
      });
    }
    body = JSON.parse(rawBody) as RequestBody;
  } catch {
    return json(400, {
      kind: "error",
      code: "invalid_json",
      message: "The request could not be read.",
      requestId,
    });
  }
  if (
    !body.action ||
    !actions.has(body.action) ||
    !body.venueId ||
    !UUID.test(body.venueId) ||
    (
      body.expectedVersion !== undefined &&
      body.expectedVersion !== null &&
      (!Number.isSafeInteger(body.expectedVersion) || body.expectedVersion < 1)
    ) ||
    hasUnsafeNumber(body.payload)
  ) {
    return json(422, {
      kind: "error",
      code: "invalid_request",
      message: "Choose a valid Stay and action.",
      requestId,
    });
  }

  if (hasInvalidListShape(body.payload)) {
    return errorResponse({ message: "stay_invalid_payload" }, requestId);
  }

  const url = Deno.env.get("SUPABASE_URL") ?? "";
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
  if (!url || !anonKey) {
    return json(500, {
      kind: "error",
      code: "internal_error",
      message: "Stay management is unavailable.",
      requestId,
    });
  }
  const client = dependencies.createRpcClient?.(
    url,
    anonKey,
    authHeader,
  ) ?? createClient(url, anonKey, {
    global: { headers: { Authorization: authHeader } },
    auth: { autoRefreshToken: false, persistSession: false },
  }) as unknown as RpcClient;

  const { data, error } = body.action === "publish_stay"
    ? await client.rpc("biz_publish_stay", {
      p_venue_id: body.venueId,
      p_expected_version: body.expectedVersion ?? null,
      p_request_id: requestId,
    })
    : body.action === "save_settings"
    ? await client.rpc("biz_save_stay_settings_v2", {
      p_venue_id: body.venueId,
      p_payload: body.payload ?? {},
      p_expected_version: body.expectedVersion ?? null,
      p_request_id: requestId,
    })
    // #4691: room names are diffed (rooms whose name stays keep their QR
    // code) instead of every room being archived and re-made.
    : body.action === "replace_units"
    ? await client.rpc("issue_4691_set_room_names", {
      p_venue_id: body.venueId,
      p_payload: body.payload ?? {},
      p_expected_version: body.expectedVersion ?? null,
      p_request_id: requestId,
    })
    : body.action === "room_action"
    ? await client.rpc("issue_4691_stay_room_action", {
      p_venue_id: body.venueId,
      p_payload: body.payload ?? {},
      p_expected_version: body.expectedVersion ?? null,
      p_request_id: requestId,
    })
    : body.action === "free_units"
    ? await client.rpc("issue_4691_stay_free_units", {
      p_venue_id: body.venueId,
      p_payload: body.payload ?? {},
    })
    : await client.rpc("biz_manage_stay_inventory", {
      p_action: body.action,
      p_venue_id: body.venueId,
      p_payload: body.payload ?? {},
      p_expected_version: body.expectedVersion ?? null,
      p_request_id: requestId,
    });
  if (error) {
    await captureMaterializationAlert(error, body, requestId, dependencies);
    return errorResponse(error, requestId);
  }

  console.info(JSON.stringify({
    event: "stay_inventory_managed",
    action: body.action,
    venueId: body.venueId,
    requestId,
  }));
  return json(200, { kind: "success", data, requestId });
}

if (import.meta.main) {
  Deno.serve((req) => handleManageStayInventory(req));
}
