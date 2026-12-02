/**
 * #4718 — the Room / Place editor keeps the host's work on this device.
 *
 * Read once when the editor opens, restore it, write while the form holds
 * unsaved changes, and stop writing for good once the save lands. The rules
 * that decide each step are pure (`stayOfferingDraft.ts`) and proved in the
 * required suite; this hook only connects them to React and storage.
 */
import { useCallback, useEffect, useRef, useState } from "react";

import {
  resolveStayDraftRestore,
  stayDraftAnnounceRestore,
  stayDraftKeysToPrune,
  stayDraftWriteDecision,
  stayOfferingDraftKey,
  type StayOfferingDraft,
  type StayOfferingDraftFields,
} from "./stayOfferingDraft";
import { stayDraftWipeCount } from "../../utils/stayOfferingDraftStorageKey";
import { stayOwnRunReaches } from "./stayOwnWrites";
import {
  listStayDrafts,
  readStayDraft,
  removeStayDraft,
  removeStayDrafts,
  reopenStayDraft,
  stayDraftEnded,
  writeStayDraft,
} from "./stayDraftStorage";

/** How long typing settles before the draft is written. */
export const STAY_DRAFT_WRITE_DELAY_MS = 300;
/** Typing that never pauses is still written at least this often. */
export const STAY_DRAFT_MAX_WAIT_MS = 2_000;

export type StayDraftNote =
  | { kind: "restored"; moneyDropped: boolean }
  | { kind: "stale" };

let prunedThisLaunch = false;

export function useStayOfferingDraft(input: {
  venueId: string;
  offeringId: string | null;
  fields: StayOfferingDraftFields;
  /** The form differs from what is saved. */
  dirty: boolean;
  /**
   * The newest version of the saved room this device knows of, from anyone;
   * null when new. A draft written on an older one is stale.
   */
  currentVersion: number | null;
  /**
   * The version the host's own work sits on: what the editor opened with,
   * moved on only by this editor's own writes. Never someone else's newer
   * version, or a restore would quietly overwrite their change.
   */
  baseVersion: number | null;
  currencyCode: string | null;
  /**
   * Puts a draft's fields into the editor's state. A restore also passes the
   * version the draft sits on (validated equal to `currentVersion`), so the
   * editor continues the host's own work from it.
   */
  apply: (
    fields: StayOfferingDraftFields,
    restored?: { baseVersion: number | null },
  ) => void;
  /**
   * The form as it is saved now ("Start over" returns to it). Without it,
   * the fields the editor opened with.
   */
  savedFields?: () => StayOfferingDraftFields;
}): {
  note: StayDraftNote | null;
  dismissNote: () => void;
  /** Back to what is saved: the draft is deleted and the form reset. */
  startOver: () => void;
  /** The save landed: delete the draft and never write again. */
  commit: () => void;
} {
  const {
    venueId,
    offeringId,
    fields,
    dirty,
    currentVersion,
    baseVersion,
    currencyCode,
  } = input;
  const key = stayOfferingDraftKey(venueId, offeringId);
  const [ready, setReady] = useState(false);
  const [note, setNote] = useState<StayDraftNote | null>(null);
  const committedRef = useRef(false);
  const wroteRef = useRef(false);
  // The base the last write used: when the host's own write moves it, the
  // draft is rewritten at once, so an app killed in the next moment never
  // leaves it on the old version (judged stale on the next open).
  const writtenBaseRef = useRef<number | null | undefined>(undefined);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The write the timer will make, so an unmount can make it now instead.
  const pendingWriteRef = useRef<(() => void) | null>(null);
  // When the oldest unwritten change was made (bounds the debounce).
  const pendingSinceRef = useRef<number | null>(null);
  // Sign-out wiped the drafts after this editor opened: write nothing more.
  const wipesAtOpen = useRef(stayDraftWipeCount());
  const signedOutSinceOpen = (): boolean =>
    stayDraftWipeCount() !== wipesAtOpen.current;
  // What the editor showed when it opened: "Start over" goes back to it.
  const baselineRef = useRef<StayOfferingDraftFields>(fields);
  // A restored draft's money whose currency could not be checked yet (the
  // brand's was still loading): the currency it was typed in. Until the
  // brand's resolves, the draft keeps recording that currency; then the
  // amounts stay if it matches and are cleared if it does not. Money typed
  // or loaded in this session is never touched here.
  const restoredMoneyCurrencyRef = useRef<string | null>(null);
  // Read inside the async restore without re-running it.
  const latest = useRef({
    dirty,
    currentVersion,
    currencyCode,
    fields,
    apply: input.apply,
    savedFields: input.savedFields,
  });
  latest.current = {
    dirty,
    currentVersion,
    currencyCode,
    fields,
    apply: input.apply,
    savedFields: input.savedFields,
  };

  const cancelPendingWrite = (): void => {
    pendingWriteRef.current = null;
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  // Restore once per open.
  useEffect(() => {
    let alive = true;
    reopenStayDraft(key);
    void (async () => {
      const text = await readStayDraft(key);
      if (!alive) return;
      let stored: unknown = null;
      try {
        stored = text === null ? null : JSON.parse(text);
      } catch {
        stored = undefined;
      }
      const now = Date.now();
      const decision = resolveStayDraftRestore({
        stored,
        now,
        currentVersion: latest.current.currentVersion,
        currencyCode: latest.current.currencyCode,
        ownRun: (from, to) =>
          offeringId !== null && stayOwnRunReaches(offeringId, from, to),
      });
      if (decision.kind === "restore") {
        // The host started typing before storage answered: what they are
        // typing now wins, and the next write replaces the old draft.
        if (!latest.current.dirty) {
          latest.current.apply(decision.draft.fields, {
            baseVersion: decision.draft.baseVersion,
          });
          restoredMoneyCurrencyRef.current =
            latest.current.currencyCode === null ? decision.draft.currencyCode : null;
          if (
            decision.moneyDropped ||
            stayDraftAnnounceRestore(decision.draft.savedAt, now)
          ) {
            setNote({ kind: "restored", moneyDropped: decision.moneyDropped });
          }
        }
      } else if (decision.kind === "stale") {
        void removeStayDraft(key);
        setNote({ kind: "stale" });
      } else if (text !== null) {
        // Unreadable, expired or for the other kind of editor: remove it.
        void removeStayDraft(key);
      }
      setReady(true);
      if (!prunedThisLaunch) {
        prunedThisLaunch = true;
        void listStayDrafts().then((entries) =>
          removeStayDrafts(stayDraftKeysToPrune(entries, Date.now())),
        );
      }
    })();
    return () => {
      alive = false;
      // An unmount the host did not choose (a resize between the page and a
      // sheet, navigating away) keeps the last keystrokes. A deliberate close
      // ended the draft first, a landed save committed it, sign-out wiped it:
      // the write itself checks the last two.
      const pending = pendingWriteRef.current;
      cancelPendingWrite();
      if (pending && !stayDraftEnded(key)) pending();
    };
    // `key` (from the venue and `offeringId`) identifies the draft; neither
    // changes while the editor is open.
  }, [key, offeringId]);

  // Before the write below, so a write in the same render already carries
  // the reconciled money.
  useEffect(() => {
    if (currencyCode === null) return;
    const held = restoredMoneyCurrencyRef.current;
    restoredMoneyCurrencyRef.current = null;
    const { price, feeAmount } = latest.current.fields;
    if (
      held === null ||
      held === currencyCode ||
      (price.trim() === "" && feeAmount.trim() === "")
    ) {
      return;
    }
    latest.current.apply({ ...latest.current.fields, price: "", feeAmount: "" });
    setNote({ kind: "restored", moneyDropped: true });
  }, [currencyCode]);

  const serialized = JSON.stringify(fields);
  useEffect(() => {
    const decision = stayDraftWriteDecision({
      ready,
      committed: committedRef.current,
      dirty,
      wroteThisSession: wroteRef.current,
    });
    // Any change settles the pending write first: an edit undone before it
    // fired must not store the undone text.
    cancelPendingWrite();
    if (decision === "none") {
      pendingSinceRef.current = null;
      return;
    }
    if (decision === "clear") {
      pendingSinceRef.current = null;
      wroteRef.current = false;
      void removeStayDraft(key);
      return;
    }
    const baseMoved =
      writtenBaseRef.current !== undefined && writtenBaseRef.current !== baseVersion;
    const now = Date.now();
    if (pendingSinceRef.current === null) pendingSinceRef.current = now;
    const delay = baseMoved
      ? 0
      : Math.max(
          0,
          Math.min(
            STAY_DRAFT_WRITE_DELAY_MS,
            pendingSinceRef.current + STAY_DRAFT_MAX_WAIT_MS - now,
          ),
        );
    const write = (): void => {
      pendingWriteRef.current = null;
      timerRef.current = null;
      pendingSinceRef.current = null;
      if (committedRef.current || signedOutSinceOpen()) return;
      wroteRef.current = true;
      writtenBaseRef.current = baseVersion;
      const draft: StayOfferingDraft = {
        savedAt: Date.now(),
        baseVersion,
        currencyCode: restoredMoneyCurrencyRef.current ?? currencyCode,
        fields: JSON.parse(serialized) as StayOfferingDraftFields,
      };
      void writeStayDraft(key, JSON.stringify(draft));
    };
    pendingWriteRef.current = write;
    timerRef.current = setTimeout(write, delay);
    // The host's own write (a save that half landed, a removed photo) moves
    // `baseVersion` and rewrites the draft against it, so their own change
    // never makes it "stale"; someone else's change never moves it.
  }, [ready, dirty, serialized, baseVersion, currencyCode, key]);

  const commit = useCallback((): void => {
    committedRef.current = true;
    cancelPendingWrite();
    void removeStayDraft(key);
  }, [key]);

  const startOver = useCallback((): void => {
    cancelPendingWrite();
    restoredMoneyCurrencyRef.current = null;
    wroteRef.current = false;
    void removeStayDraft(key);
    latest.current.apply(latest.current.savedFields?.() ?? baselineRef.current);
    setNote(null);
  }, [key]);

  const dismissNote = useCallback((): void => setNote(null), []);

  return { note, dismissNote, startOver, commit };
}
