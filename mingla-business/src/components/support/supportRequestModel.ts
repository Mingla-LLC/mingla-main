/**
 * #4382 Wave 4 — the Host app's support request rules, kept free of React
 * Native and Supabase so they can be tested directly.
 *
 *   - the six Host topics and the image limits the backend enforces
 *     (issue_4382_register_support_attachment: 10 images, 10 MB each,
 *     png / jpeg / webp / heic);
 *   - client_meta: app version, OS, OS version, device model and source
 *     screen, nothing else (the database refuses any other key, and Mingla
 *     never sends a location);
 *   - the exact issue_4382_create_customer_ticket arguments (p_app 'host');
 *   - "My requests" keeps only tickets the signed-in person asked for;
 *   - the status banner and the closed-state composer.
 */

import copy from "../../i18n/locales/en/hostSupport.json";
import { newUuid } from "../../lib/secureId";

export const HOST_SUPPORT_TOPICS = [
  "payouts",
  "tickets_checkin",
  "events",
  "venue",
  "account",
  "other",
] as const;
export type HostSupportTopic = (typeof HOST_SUPPORT_TOPICS)[number];

export const MAX_SUPPORT_IMAGES = 10;
export const MAX_SUPPORT_IMAGE_BYTES = 10 * 1024 * 1024;
export const SUPPORT_ATTACHMENTS_BUCKET = "support-attachments";
export const SUPPORT_SIGNED_URL_SECONDS = 3600;
export const SUPPORT_SUMMARY_MAX = 200;
export const SUPPORT_DETAILS_MAX = 8000;

export type SupportImageMime = "image/png" | "image/jpeg" | "image/webp" | "image/heic";

const EXTENSION_MIME: Record<string, SupportImageMime> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  heic: "image/heic",
  heif: "image/heic",
};

/** The upload MIME the backend accepts for this file, or null when it is refused. */
export function supportImageMime(
  mimeType: string | null | undefined,
  fileName: string | null | undefined,
): SupportImageMime | null {
  const mime = (mimeType ?? "").trim().toLowerCase();
  if (mime === "image/png" || mime === "image/jpeg" || mime === "image/webp" || mime === "image/heic") {
    return mime;
  }
  if (mime === "image/jpg") return "image/jpeg";
  if (mime === "image/heif") return "image/heic";
  if (mime !== "" && !mime.startsWith("image/")) return null;
  const ext = (fileName ?? "").toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? "";
  return EXTENSION_MIME[ext] ?? null;
}

export interface SupportPickedImage {
  uri: string;
  name: string;
  mimeType: string | null;
  size: number | null;
  width?: number | null;
  height?: number | null;
  /** Browser builds carry the File to upload. */
  webFile?: File;
}

export type SupportImageRefusal = "too_many" | "too_large" | "wrong_type";

/**
 * Add picked images to the ones already chosen, keeping the backend limits:
 * at most 10, each a supported type and at most 10 MB.
 */
export function addSupportImages<T extends SupportPickedImage>(
  existing: readonly T[],
  incoming: readonly T[],
): { images: T[]; refusals: SupportImageRefusal[] } {
  const images = [...existing];
  const refusals = new Set<SupportImageRefusal>();
  for (const image of incoming) {
    if (supportImageMime(image.mimeType, image.name) === null) {
      refusals.add("wrong_type");
      continue;
    }
    if (typeof image.size === "number" && image.size > MAX_SUPPORT_IMAGE_BYTES) {
      refusals.add("too_large");
      continue;
    }
    if (images.length >= MAX_SUPPORT_IMAGES) {
      refusals.add("too_many");
      continue;
    }
    images.push(image);
  }
  return { images, refusals: [...refusals] };
}

export const CLIENT_META_KEYS = [
  "app_version",
  "os",
  "os_version",
  "device_model",
  "source_screen",
] as const;
export type ClientMetaKey = (typeof CLIENT_META_KEYS)[number];
export type SupportClientMeta = Partial<Record<ClientMetaKey, string>>;

/**
 * App and device facts for the ticket. Only the five allowed keys survive;
 * anything else (a location included) is dropped before it leaves the phone.
 */
export function buildSupportClientMeta(input: Record<string, unknown>): SupportClientMeta {
  const meta: SupportClientMeta = {};
  for (const key of CLIENT_META_KEYS) {
    const value = input[key];
    if (typeof value === "number" && Number.isFinite(value)) {
      meta[key] = String(value).slice(0, 120);
    } else if (typeof value === "string" && value.trim().length > 0 && value.trim() !== "unknown") {
      meta[key] = value.trim().slice(0, 120);
    }
  }
  return meta;
}

export interface HostCreateTicketInput {
  clientRequestId: string;
  topic: HostSupportTopic;
  summary: string;
  details: string;
  attachmentIds: readonly string[];
  clientMeta: SupportClientMeta;
  brandId: string | null;
}

export interface CreateCustomerTicketArgs {
  p_client_request_id: string;
  p_app: "host" | "explorer";
  p_topic: string;
  p_subject: string;
  p_message: string;
  p_attachment_ids: string[];
  p_client_meta: SupportClientMeta;
  p_brand_id: string | null;
  p_visibility: "person";
}

export function buildHostCreateTicketArgs(input: HostCreateTicketInput): CreateCustomerTicketArgs {
  if (!HOST_SUPPORT_TOPICS.includes(input.topic)) {
    throw new Error("invalid_topic");
  }
  return {
    p_client_request_id: input.clientRequestId,
    p_app: "host",
    p_topic: input.topic,
    p_subject: input.summary.trim().slice(0, SUPPORT_SUMMARY_MAX),
    p_message: input.details.trim().slice(0, SUPPORT_DETAILS_MAX),
    p_attachment_ids: [...input.attachmentIds],
    p_client_meta: buildSupportClientMeta(input.clientMeta),
    p_brand_id: input.brandId,
    // The request belongs to the person who sent it. The brand is what it is
    // about, not who can read it.
    p_visibility: "person",
  };
}

export interface OwnTicketRow {
  requester_user_id: string | null;
  visibility?: string | null;
  brand_id?: string | null;
}

/**
 * "My requests": tickets this person asked for, plus tickets shared with the
 * team of a brand they belong to (staff can open those for a brand, with no
 * requester). Never an internal ticket, and never another person's
 * person-visibility ticket, so a host who is also Mingla staff never sees
 * the whole queue.
 */
export function keepOwnTickets<T extends OwnTicketRow>(
  rows: readonly T[],
  userId: string,
  brandIds: readonly string[] = [],
): T[] {
  const brands = new Set(brandIds);
  return rows.filter(
    (row) =>
      row.visibility !== "internal" &&
      (row.requester_user_id === userId ||
        (row.visibility === "brand" && typeof row.brand_id === "string" && brands.has(row.brand_id))),
  );
}

/** The PostgREST `or` filter for "mine, or shared with one of my brands". */
export function ownOrBrandTicketFilter(userId: string, brandIds: readonly string[]): string {
  const mine = `requester_user_id.eq.${userId}`;
  return brandIds.length === 0
    ? mine
    : `${mine},and(visibility.eq.brand,brand_id.in.(${brandIds.join(",")}))`;
}

export function formatTicketNumber(ticketNumber: number | null | undefined): string {
  return typeof ticketNumber === "number" && Number.isFinite(ticketNumber)
    ? `S-${ticketNumber}`
    : "";
}

export function isTicketClosed(status: string | null | undefined): boolean {
  return status === "closed";
}

/**
 * #4677 round 2 (Seth's walkthrough): the banner follows who spoke last, not
 * the internal status. After a Mingla reply: "Mingla replied. Reply if you
 * need anything else."; after the host's own message: "Waiting on Mingla".
 * There is no "Waiting on you".
 */
export type SupportBannerKind = "waiting_mingla" | "mingla_replied" | DisputeProofBanner | "resolved" | "closed";
/** What a payment dispute's own line can say. */
export type DisputeProofBanner =
  | "send_proof" | "send_proof_again" | "send_more_proof"
  | "dispute_review" | "dispute_late" | "dispute_won" | "dispute_lost" | "dispute_closed";

export interface SupportBanner {
  kind: SupportBannerKind;
  /** ISO time of the promised next update, shown while Mingla holds the request. */
  nextUpdateAt: string | null;
}

/** Where the request stands, for the banner at the top of the thread. */
export function supportStatusBanner(
  ticket: { status: string; next_update_at?: string | null; last_sender_kind?: string | null },
  nowMs: number = Date.now(),
  proof: DisputeProofBanner | null = null,
): SupportBanner {
  const next =
    typeof ticket.next_update_at === "string" && Date.parse(ticket.next_update_at) > nowMs
      ? ticket.next_update_at
      : null;
  switch (ticket.status) {
    case "closed":
      return { kind: "closed", nextUpdateAt: null };
    case "resolved":
      return { kind: "resolved", nextUpdateAt: null };
    default:
      return {
        // Only "send more" follows who spoke last: the host has answered the ask.
        kind: proof !== null && proof !== "send_more_proof" ? proof
          : ticket.last_sender_kind !== "staff" ? "waiting_mingla" : proof ?? "mingla_replied",
        nextUpdateAt: next,
      };
  }
}

/** #4931: where a payment dispute stands, as the server keeps it on its request. */
export interface SupportDisputeProof {
  wanted: boolean;
  /** Until when an answer can be sent (null: no deadline). */
  before: string | null;
  state: "needs_answer" | "review" | "late" | "won" | "lost" | "closed";
  /** The `created_at` of the latest ask's own line. */
  asked_at: string | null;
}

/** What the dispute's line needs to know of a message: whose it is, and when. */
export interface SupportSpokenLine {
  sender_id: string | null;
  sender_role_snapshot: string | null;
  is_internal: boolean;
  created_at: string;
}

/**
 * #4931: what a payment dispute's request says to the host, or null when it says
 * nothing. The server's field decides, never the words or the order of lines. An
 * ask stands until the host's side writes after it. Mingla's replies carry a
 * role, the host's do not, and the server's own lines have no sender.
 */
export function disputeProofBanner(
  asked: SupportDisputeProof | null | undefined,
  messages: readonly SupportSpokenLine[],
  nowMs: number = Date.now(),
): DisputeProofBanner | null {
  if (!asked) return null;
  if (asked.state !== "needs_answer") return `dispute_${asked.state}`;
  if (!asked.wanted) return null;
  if (asked.before !== null && Date.parse(asked.before) <= nowMs) return "dispute_late";
  const fromHost = messages.filter((m) => !m.is_internal && m.sender_id !== null && !m.sender_role_snapshot);
  if (fromHost.length === 0) return "send_proof";
  const askedAt = asked.asked_at === null ? Infinity : Date.parse(asked.asked_at);
  return fromHost.some((m) => Date.parse(m.created_at) > askedAt) ? "send_more_proof" : "send_proof_again";
}

/** The banner's words for each kind. */
export function supportBannerTitle(kind: SupportBannerKind): string {
  switch (kind) {
    case "waiting_mingla":
      return supportCopy("thread.banner_waiting_mingla");
    case "mingla_replied":
      return supportCopy("thread.banner_mingla_replied");
    case "send_proof":
      return supportCopy("thread.banner_send_proof");
    case "send_more_proof":
      return supportCopy("thread.banner_send_more_proof");
    case "send_proof_again":
      return supportCopy("thread.banner_send_proof_again");
    case "dispute_review":
    case "dispute_late":
    case "dispute_won":
    case "dispute_lost":
    case "dispute_closed":
      return supportCopy(`thread.banner_${kind}`);
    case "resolved":
      return supportCopy("thread.banner_resolved");
    case "closed":
      return supportCopy("thread.banner_closed");
    default: {
      const unreachable: never = kind;
      return unreachable;
    }
  }
}

/**
 * The host's request list label. The banner decides it, so the list and the chat
 * never disagree: a payment dispute says the chat's own line, and every other
 * request its short form.
 */
export function supportListStatusKey(
  ticket: {
    status: string;
    last_sender_kind?: string | null;
    dispute_proof?: SupportDisputeProof | null;
    dispute_messages?: readonly SupportSpokenLine[];
  },
  nowMs: number = Date.now(),
): string {
  const { kind } = supportStatusBanner(ticket, nowMs, disputeProofBanner(ticket.dispute_proof, ticket.dispute_messages ?? [], nowMs));
  switch (kind) {
    case "closed":
    case "resolved":
    case "mingla_replied":
      return `status.${kind}`;
    case "waiting_mingla":
      return "status.open";
    default:
      return `thread.banner_${kind}`;
  }
}

/** The words of that label. */
export const supportListLabel = (ticket: Parameters<typeof supportListStatusKey>[0]): string => supportCopy(supportListStatusKey(ticket));

/**
 * #4677 round 2: system lines the host never sees. "Reopened automatically"
 * is a note for the team (the server stores it internal, so RLS already
 * hides it; this also covers a line read before that change). "{name} from
 * Mingla joined" stays visible.
 */
const STAFF_ONLY_SYSTEM_LINES: readonly string[] = ["Reopened automatically"];

export function visibleSupportMessages<T extends { message_type?: string | null; content: string; is_internal: boolean }>(
  messages: readonly T[],
  staffMode: boolean,
): T[] {
  if (staffMode) return [...messages];
  return messages.filter(
    (m) =>
      !m.is_internal &&
      !(m.message_type === "system" && STAFF_ONLY_SYSTEM_LINES.includes(String(m.content ?? "").trim())),
  );
}

/**
 * #4677 round 2: on desktop web Enter sends and Shift+Enter starts a new
 * line. Phones (native, or a touch browser) keep the keyboard's own Return
 * (a new line). `event` is react-native-web's key event (key, shiftKey, and
 * the DOM event for IME composition).
 */
export function composerEnterSends(
  event: {
    key?: string;
    shiftKey?: boolean;
    altKey?: boolean;
    ctrlKey?: boolean;
    metaKey?: boolean;
    nativeEvent?: { key?: string; shiftKey?: boolean; isComposing?: boolean; keyCode?: number };
  },
  desktopWeb: boolean,
): boolean {
  if (!desktopWeb) return false;
  const native = event.nativeEvent ?? {};
  const key = event.key ?? native.key;
  if (key !== "Enter") return false;
  if (event.shiftKey ?? native.shiftKey) return false;
  if (event.altKey || event.ctrlKey || event.metaKey) return false;
  if (native.isComposing || native.keyCode === 229) return false;
  return true;
}

/** Desktop web: a web page with a fine pointer that can hover (not a phone browser). */
export function isDesktopWebPointer(
  os: string,
  matchMedia: ((query: string) => { matches: boolean }) | undefined,
): boolean {
  if (os !== "web" || typeof matchMedia !== "function") return false;
  try {
    return matchMedia("(hover: hover) and (pointer: fine)").matches;
  } catch {
    return false;
  }
}

/**
 * #4677 polish, #4931: the name over a message that is not the signed-in
 * person's own (their own carry no name). The message itself says which side it
 * is from: Mingla's carry a role, a host's never do. A host's reads with the
 * host's name, or "Your team" to hosts and "Host team" to Mingla ("The host" for
 * the one who asked), never "You" and never as Mingla.
 */
export function supportMessageSenderLabel(input: {
  senderName: string | null;
  senderRole: string | null;
  senderId: string | null;
  requesterId: string | null;
  /** Shared with the whole brand: any of the host's teammates may write. */
  shared: boolean;
  /** Names by user id, for the messages with no saved name. */
  hostNames: Readonly<Record<string, string>>;
  staffMode: boolean;
  agentLabel: string;
}): string {
  const name = (input.senderName ?? "").trim();
  const role = (input.senderRole ?? "").trim();
  if (role) return name && name !== role ? `${name} · ${role}` : role;
  if (name) return name;
  if (input.senderId === null) return input.agentLabel;
  // Only the requester writes on a request that is not shared. Mingla's oldest replies there carry no role.
  if (!input.shared && input.requesterId !== null && input.senderId !== input.requesterId) {
    return input.staffMode ? "A teammate" : input.agentLabel;
  }
  const known = (input.hostNames[input.senderId] ?? "").trim();
  if (known) return known;
  if (!input.staffMode) return supportCopy("thread.your_team");
  return input.senderId === input.requesterId ? "The host" : supportCopy("thread.host_team");
}

/** One label–value line of the desktop Ticket details pane. */
export interface SupportTicketDetail {
  key: string;
  label: string;
  value: string;
}

/**
 * #4420 — the desktop "Ticket" side pane (mockup support-ticket__thread).
 * Only data the thread already has: number, topic, who it is shared with,
 * opened / updated dates, status and the promised next update.
 */
export function supportTicketDetails(
  ticket: {
    ticket_number: number | null;
    topic: string | null;
    visibility: "internal" | "person" | "brand" | null;
    status: string;
    last_sender_kind?: string | null;
    created_at: string;
    last_message_at: string;
    next_update_at?: string | null;
  },
  options: { staffMode?: boolean; nowMs?: number; proof?: DisputeProofBanner | null } = {},
): SupportTicketDetail[] {
  const date = (iso: string): string => {
    const ms = Date.parse(iso);
    return Number.isFinite(ms) ? new Date(ms).toLocaleDateString() : "";
  };
  const banner = supportStatusBanner(ticket, options.nowMs, options.proof);
  // #4734: staff see the plain ticket status (as in Manage), never the host-facing sentence.
  const staffStatusKey = ticket.status === "new" ? "open" : ticket.status;
  const status = options.staffMode
    ? supportCopy(`staff.status_${staffStatusKey}`)
    : banner.kind === "closed"
      ? supportCopy("details.status_closed")
      : supportBannerTitle(banner.kind);
  const shared = options.staffMode
    ? supportCopy(`staff.visibility_${ticket.visibility ?? "person"}`)
    : ticket.visibility === "brand"
      ? supportCopy("details.shared_brand")
      : supportCopy("details.shared_person");
  const rows: SupportTicketDetail[] = [
    { key: "ticket", label: supportCopy("details.ticket"), value: formatTicketNumber(ticket.ticket_number) },
    {
      key: "topic",
      label: supportCopy("details.topic"),
      value: ticket.topic ? supportCopy(`topic.${ticket.topic}`) : "",
    },
    { key: "shared", label: supportCopy("details.shared"), value: shared },
    { key: "opened", label: supportCopy("details.opened"), value: date(ticket.created_at) },
    { key: "updated", label: supportCopy("details.updated"), value: date(ticket.last_message_at) },
    { key: "status", label: supportCopy("details.status"), value: status },
    {
      key: "next_update",
      label: supportCopy("details.next_update"),
      value: banner.nextUpdateAt !== null ? new Date(banner.nextUpdateAt).toLocaleString() : "",
    },
  ];
  return rows.filter((row) => row.value.length > 0);
}

/**
 * The customer-safe Product stage of a request (from
 * issue_4382_ticket_product_stage). Shipped, told and won't-do have no stage:
 * the Told message or Support's own reply says it.
 */
export type SupportProductStage = "passed_to_product" | "being_built" | "final_checks";

const SUPPORT_PRODUCT_STAGES: readonly SupportProductStage[] = [
  "passed_to_product",
  "being_built",
  "final_checks",
];

/** Reads the RPC result; anything unexpected is "no banner", never a crash. */
export function parseSupportProductStage(raw: unknown): SupportProductStage | null {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const stage = (raw as { stage?: unknown }).stage;
  return typeof stage === "string" && (SUPPORT_PRODUCT_STAGES as readonly string[]).includes(stage)
    ? (stage as SupportProductStage)
    : null;
}

/** A sender-less system line in the thread, in the app's words when known. */
export function supportSystemLine(content: string | null | undefined): string {
  const text = String(content ?? "").trim();
  return text === "Reopened automatically" ? supportCopy("thread.reopened_marker") : text;
}

/** Copy keys for the Product banner under the status banner. */
export function supportProductBannerKeys(stage: SupportProductStage): { title: string; body: string } {
  switch (stage) {
    case "passed_to_product":
      return { title: "thread.product_passed", body: "thread.product_passed_body" };
    case "being_built":
      return { title: "thread.product_being_built", body: "thread.product_auto_body" };
    case "final_checks":
      return { title: "thread.product_final_checks", body: "thread.product_auto_body" };
    default: {
      const unreachable: never = stage;
      return unreachable;
    }
  }
}

/** What sits where the reply box is: the composer, or "Start a new request". */
export function supportComposerMode(status: string | null | undefined): "composer" | "start_new" {
  return isTicketClosed(status) ? "start_new" : "composer";
}

type CopyTree = { [key: string]: string | CopyTree };

/**
 * Host support copy. Every string lives in locales/en/hostSupport.json; the
 * Host app's other locales cover the brand group media only, so support
 * reads English until its translations land.
 */
export function supportCopy(key: string, variables: Record<string, string | number> = {}): string {
  let current: string | CopyTree = copy as CopyTree;
  for (const part of key.split(".")) {
    if (typeof current === "string" || !(part in current)) return key;
    current = current[part];
  }
  if (typeof current !== "string") return key;
  return current.replace(/{{\s*([A-Za-z0-9_]+)\s*}}/g, (token, name: string) =>
    Object.prototype.hasOwnProperty.call(variables, name) ? String(variables[name]) : token,
  );
}

export function createSupportRequestId(): string {
  return newUuid();
}
