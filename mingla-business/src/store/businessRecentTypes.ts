export type BusinessRecentEntityType =
  "venue" | "event" | "rsvp" | "experience" | "trip";

/**
 * #4928 — how an item is selling, as the server sums it for the Hub card's
 * rules (biz_hydrate_recent_entities `metrics`). `kind` is the item's own type.
 * Venues and drafts carry none.
 */
export type BusinessRecentMetrics =
  | {
      kind: "event";
      soldCount: number;
      guestListCount: number;
      capacity: number | null;
      revenueCents: number;
      currency: string | null;
    }
  | { kind: "rsvp"; goingCount: number; rsvpCapacity: number | null }
  | {
      kind: "experience";
      spotsSold: number;
      revenueCents: number;
      currency: string | null;
    }
  | {
      kind: "trip";
      ticketsSoldCount: number;
      revenueCents: number;
      currency: string | null;
    };

export interface BusinessRecentPointer {
  entityType: BusinessRecentEntityType;
  entityId: string;
  lastOpenedAt: string;
  operationId: string;
  title?: string;
  coverUrl?: string | null;
  coverPosterUrl?: string | null;
  coverType?: "image" | "video" | "gif" | null;
  status?: string | null;
  destination?: "detail" | "edit";
  startsAt?: string | null;
  endsAt?: string | null;
  /** #4928 — sales figures from the server; null/absent shows no metric. */
  metrics?: BusinessRecentMetrics | null;
  pendingSync: boolean;
  localDraft: boolean;
}
