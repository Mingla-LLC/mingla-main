// #4734 Hand to a teammate: support-claim's request parsing and error
// mapping (pure, no I/O). The database function issue_4734_hand_support_ticket
// owns the rules; this module shapes the request and turns its refusals into
// clear HTTP answers.

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ClaimRequest =
  | { kind: "teammates" }
  | { kind: "hand"; ticketId: string; handTo: string }
  | { kind: "claim"; ticketId: string; takeOver: boolean };

export type ClaimParse =
  | { ok: true; value: ClaimRequest }
  | { ok: false; status: number; error: string };

/**
 * `{action:"teammates"}` lists the rota; `{ticketId, handTo}` hands the
 * conversation on; anything else is today's claim body, unchanged.
 */
export function parseClaimRequest(body: unknown): ClaimParse {
  const b = body && typeof body === "object"
    ? body as Record<string, unknown>
    : null;
  if (b?.action === "teammates") {
    return { ok: true, value: { kind: "teammates" } };
  }
  const ticketId = b?.ticketId;
  if (typeof ticketId !== "string" || !UUID_RE.test(ticketId)) {
    return { ok: false, status: 400, error: "ticketId_required" };
  }
  if (b?.handTo !== undefined) {
    if (typeof b.handTo !== "string" || !UUID_RE.test(b.handTo)) {
      return { ok: false, status: 400, error: "handTo_invalid" };
    }
    if (b.takeOver !== undefined) {
      return { ok: false, status: 400, error: "bad_request" };
    }
    return {
      ok: true,
      value: { kind: "hand", ticketId, handTo: b.handTo.toLowerCase() },
    };
  }
  return {
    ok: true,
    value: { kind: "claim", ticketId, takeOver: b?.takeOver === true },
  };
}

/** A staff name for display: never an email address. */
export function safeStaffName(raw: unknown): string {
  const name = String(raw ?? "").trim();
  return name.length > 0 && !name.includes("@") ? name : "Someone else";
}

export interface HandOffRefusal {
  status: number;
  body: { error: string; message?: string; holder_name?: string };
}

/** Map issue_4734_hand_support_ticket's refusal to an HTTP answer. */
export function mapHandOffError(
  err:
    | { code?: string | null; message?: string | null; details?: string | null }
    | null,
): HandOffRefusal {
  const code = err?.code ?? "";
  const message = String(err?.message ?? "").trim();
  if (code === "PT409" && message === "claimed_by_other") {
    const holder = safeStaffName(err?.details);
    return {
      status: 409,
      body: {
        error: "claimed_by_other",
        message: `${holder} has this.`,
        holder_name: holder,
      },
    };
  }
  if (code === "PT409" && message === "ticket_closed") {
    return { status: 409, body: { error: "ticket_closed" } };
  }
  if (
    code === "22023" &&
    (message === "cannot_hand_to_self" || message === "teammate_unavailable")
  ) {
    return { status: 400, body: { error: message } };
  }
  if (code === "P0002") {
    return { status: 404, body: { error: "ticket_not_found" } };
  }
  if (code === "42501") return { status: 403, body: { error: "Forbidden" } };
  return { status: 500, body: { error: "hand_off_failed" } };
}

export interface Teammate {
  user_id: string;
  name: string;
  available: boolean;
}

/** The teammates list as the sheet reads it; malformed rows are dropped. */
export function toTeammates(rows: unknown): Teammate[] {
  if (!Array.isArray(rows)) return [];
  const out: Teammate[] = [];
  for (const row of rows) {
    const r = row as Record<string, unknown> | null;
    if (!r || typeof r.user_id !== "string" || !UUID_RE.test(r.user_id)) {
      continue;
    }
    out.push({
      user_id: r.user_id,
      name: safeStaffName(r.name),
      available: r.available === true,
    });
  }
  return out;
}

/**
 * The hand-off answer the client trusts: only `handed_off` or
 * `already_theirs` with the target as the new holder counts.
 */
export function handOffResult(
  data: unknown,
  ticketId: string,
  handTo: string,
): {
  ok: true;
  ticket_id: string;
  assigned_staff_id: string;
  status: "handed_off" | "already_theirs";
  handed_to_name: string;
} | null {
  const r = data as Record<string, unknown> | null;
  if (!r || (r.status !== "handed_off" && r.status !== "already_theirs")) {
    return null;
  }
  if (String(r.assigned_staff_id ?? "").toLowerCase() !== handTo) return null;
  return {
    ok: true,
    ticket_id: ticketId,
    assigned_staff_id: handTo,
    status: r.status,
    handed_to_name: safeStaffName(r.handed_to_name),
  };
}
