/**
 * #4928 S1 — save the buyer's details as they type on checkout Your details.
 *
 * Rules (spec §4.3, copied from #4682 forms):
 *  - a field saves on blur, or 1.5 s after the last keystroke, and never more than once per 1.5 s;
 *  - name saves at 2+ trimmed characters, email only when valid, phone only when valid E.164;
 *    a half-typed value is never sent;
 *  - the record starts on the first saved field (choosing tickets alone saves nothing);
 *  - the cart goes with every save;
 *  - a failure shows "Not saved yet", retries in the background (3 times with backoff, and again
 *    when the network comes back) and never blocks Continue.
 *
 * The timing logic lives in `createUnfinishedSaveController` (framework-free, unit tested); the
 * hook only wires it to React state and the service.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
  isUnfinishedCheckoutEnabled,
  saveUnfinished,
  type UnfinishedSaveAnswer,
} from "../services/unfinishedCheckoutService";
import {
  getStoredAdMatchData,
  getStoredClickAttribution,
} from "../analytics/webAnalytics";

export type UnfinishedField = "name" | "email" | "phone";
export type UnfinishedFieldStatus = "idle" | "saved" | "failed";
export type UnfinishedStatuses = Record<UnfinishedField, UnfinishedFieldStatus>;

export const UNFINISHED_IDLE_MS = 1500;
export const UNFINISHED_RETRY_MS: readonly number[] = [2000, 4000, 8000];
const FIELDS: readonly UnfinishedField[] = ["name", "email", "phone"];

export const IDLE_STATUSES: UnfinishedStatuses = {
  name: "idle",
  email: "idle",
  phone: "idle",
};

export interface UnfinishedFieldValues {
  name: string | null;
  email: string | null;
  phone: string | null;
}

interface Timers {
  set: (fn: () => void, ms: number) => unknown;
  clear: (handle: unknown) => void;
  now: () => number;
}

const defaultTimers: Timers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  now: () => Date.now(),
};

export interface UnfinishedSaveController {
  /** A field changed. `value` is null while the field is not valid (never sent). */
  change: (field: UnfinishedField, value: string | null) => void;
  /** The field lost focus: save now (subject to the 1.5 s spacing). */
  blur: (field: UnfinishedField) => void;
  /** The network came back: retry anything not saved. */
  online: () => void;
  /**
   * Fields typed before saving became active (the switch read was still in flight): take them
   * all and save once now. Null fields are not sent.
   */
  prime: (initial: UnfinishedFieldValues) => void;
  dispose: () => void;
}

/**
 * `send` receives every currently valid field and must reject on failure. `onStatus` receives
 * the per-field status after each change.
 */
export const createUnfinishedSaveController = (
  send: (values: UnfinishedFieldValues) => Promise<void>,
  onStatus: (statuses: UnfinishedStatuses) => void,
  timers: Timers = defaultTimers,
): UnfinishedSaveController => {
  const values: UnfinishedFieldValues = { name: null, email: null, phone: null };
  const savedValues: UnfinishedFieldValues = { name: null, email: null, phone: null };
  let statuses: UnfinishedStatuses = { ...IDLE_STATUSES };
  let idleTimer: unknown = null;
  let retryTimer: unknown = null;
  let retryIndex = 0;
  let inFlight = false;
  let queued = false;
  let lastSentAt = Number.NEGATIVE_INFINITY;
  let disposed = false;

  const setStatuses = (next: UnfinishedStatuses): void => {
    if (FIELDS.every((field) => next[field] === statuses[field])) return;
    statuses = next;
    onStatus({ ...statuses });
  };

  const unsaved = (): boolean =>
    FIELDS.some((field) => values[field] !== null && values[field] !== savedValues[field]);

  const flush = (): void => {
    if (disposed) return;
    if (idleTimer !== null) {
      timers.clear(idleTimer);
      idleTimer = null;
    }
    if (!unsaved()) return;
    if (inFlight) {
      queued = true;
      return;
    }
    const wait = lastSentAt + UNFINISHED_IDLE_MS - timers.now();
    if (wait > 0) {
      idleTimer = timers.set(flush, wait);
      return;
    }
    const snapshot: UnfinishedFieldValues = { ...values };
    inFlight = true;
    lastSentAt = timers.now();
    send(snapshot).then(
      () => {
        inFlight = false;
        if (disposed) return;
        retryIndex = 0;
        const next = { ...statuses };
        for (const field of FIELDS) {
          if (snapshot[field] !== null) savedValues[field] = snapshot[field];
          if (values[field] !== null && values[field] === savedValues[field]) {
            next[field] = "saved";
          }
        }
        setStatuses(next);
        if (queued || unsaved()) {
          queued = false;
          flush();
        }
      },
      () => {
        inFlight = false;
        if (disposed) return;
        const next = { ...statuses };
        for (const field of FIELDS) {
          if (snapshot[field] !== null && values[field] !== savedValues[field]) {
            next[field] = "failed";
          }
        }
        setStatuses(next);
        if (retryIndex < UNFINISHED_RETRY_MS.length) {
          const delay = UNFINISHED_RETRY_MS[retryIndex] ?? 8000;
          retryIndex += 1;
          retryTimer = timers.set(() => {
            retryTimer = null;
            flush();
          }, delay);
        }
      },
    );
  };

  return {
    change: (field, value) => {
      if (disposed) return;
      values[field] = value;
      // An edited field is no longer "Saved" until its new value is.
      if (value === null || value !== savedValues[field]) {
        setStatuses({
          ...statuses,
          [field]: statuses[field] === "failed" && value !== null ? "failed" : "idle",
        });
      } else {
        setStatuses({ ...statuses, [field]: "saved" });
      }
      if (idleTimer !== null) timers.clear(idleTimer);
      idleTimer = value === null ? null : timers.set(flush, UNFINISHED_IDLE_MS);
    },
    blur: (field) => {
      if (values[field] === null) return;
      flush();
    },
    prime: (initial) => {
      if (disposed) return;
      for (const field of FIELDS) values[field] = initial[field];
      flush();
    },
    online: () => {
      if (retryTimer !== null) {
        timers.clear(retryTimer);
        retryTimer = null;
      }
      retryIndex = 0;
      flush();
    },
    dispose: () => {
      disposed = true;
      if (idleTimer !== null) timers.clear(idleTimer);
      if (retryTimer !== null) timers.clear(retryTimer);
    },
  };
};

export interface UseUnfinishedCheckoutSaveArgs {
  /** False for free carts, private ticket links and anything else that must never save. */
  eligible: boolean;
  eventId: string | null;
  unfinishedKey: string;
  eventDateId: string | null;
  eventDateIds: readonly string[];
  lines: readonly { ticketTypeId: string; quantity: number }[];
  phoneCountry: string;
  /**
   * #4928 S5: called after each accepted save with the server's answer and the values that save
   * sent (buyer.tsx fires the early checkout start from it). Read at save time, so the latest
   * callback is used. A throw is logged and never marks the save as failed.
   */
  onSaved?: (answer: UnfinishedSaveAnswer, sent: UnfinishedFieldValues) => void;
}

export interface UseUnfinishedCheckoutSave {
  /** True once the Mingla switch is known to be on and this cart is eligible. */
  active: boolean;
  statuses: UnfinishedStatuses;
  change: (field: UnfinishedField, value: string | null) => void;
  blur: (field: UnfinishedField) => void;
}

export const useUnfinishedCheckoutSave = (
  args: UseUnfinishedCheckoutSaveArgs,
): UseUnfinishedCheckoutSave => {
  const [enabled, setEnabled] = useState<boolean>(false);
  const [statuses, setStatuses] = useState<UnfinishedStatuses>(IDLE_STATUSES);
  const argsRef = useRef(args);
  argsRef.current = args;
  const active = enabled && args.eligible && args.eventId !== null;

  useEffect(() => {
    if (!args.eligible) return;
    let cancelled = false;
    void isUnfinishedCheckoutEnabled().then((on) => {
      if (!cancelled) setEnabled(on);
    });
    return (): void => {
      cancelled = true;
    };
  }, [args.eligible]);

  const controllerRef = useRef<UnfinishedSaveController | null>(null);
  // The latest valid value of each field, kept even before saving is active, so what the buyer
  // typed while the switch read was in flight is saved once it resolves on.
  const latestRef = useRef<UnfinishedFieldValues>({ name: null, email: null, phone: null });
  useEffect(() => {
    if (!active) return;
    const controller = createUnfinishedSaveController(async (values) => {
      const current = argsRef.current;
      if (current.eventId === null) return;
      // The same stored ad context the paid create forwards (none when opted out).
      const match = getStoredAdMatchData();
      const answer = await saveUnfinished({
        eventId: current.eventId,
        unfinishedKey: current.unfinishedKey,
        eventDateId: current.eventDateId,
        eventDateIds: current.eventDateIds,
        lines: current.lines,
        ...(values.name !== null ? { name: values.name } : {}),
        ...(values.email !== null ? { email: values.email } : {}),
        ...(values.phone !== null
          ? { phone: values.phone, phoneCountry: current.phoneCountry }
          : {}),
        step: "details",
        attributionClickId: getStoredClickAttribution().clickId,
        fbp: match.fbp,
        fbc: match.fbc,
        ttp: typeof match.ttp === "string" ? match.ttp : null,
        scid: match.scid,
        adTrackingOptOut: match.trackingOptOut === true,
      });
      try {
        argsRef.current.onSaved?.(answer, values);
      } catch (error) {
        console.warn("[unfinishedCheckout] after-save callback failed:", error);
      }
    }, setStatuses);
    controllerRef.current = controller;
    controller.prime({ ...latestRef.current });
    const target = globalThis as unknown as {
      addEventListener?: (name: string, fn: () => void) => void;
      removeEventListener?: (name: string, fn: () => void) => void;
    };
    const onOnline = (): void => controller.online();
    target.addEventListener?.("online", onOnline);
    return (): void => {
      target.removeEventListener?.("online", onOnline);
      controller.dispose();
      controllerRef.current = null;
    };
  }, [active, args.unfinishedKey]);

  const change = useCallback((field: UnfinishedField, value: string | null): void => {
    latestRef.current = { ...latestRef.current, [field]: value };
    controllerRef.current?.change(field, value);
  }, []);
  const blur = useCallback((field: UnfinishedField): void => {
    controllerRef.current?.blur(field);
  }, []);

  return { active, statuses: active ? statuses : IDLE_STATUSES, change, blur };
};
