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
import {
  listStayDrafts,
  readStayDraft,
  removeStayDraft,
  removeStayDrafts,
  writeStayDraft,
} from "./stayDraftStorage";

/** How long typing settles before the draft is written. */
export const STAY_DRAFT_WRITE_DELAY_MS = 300;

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
  /** Puts a draft's fields into the editor's state. */
  apply: (fields: StayOfferingDraftFields) => void;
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
  // Sign-out wiped the drafts after this editor opened: write nothing more.
  const wipesAtOpen = useRef(stayDraftWipeCount());
  const signedOutSinceOpen = (): boolean =>
    stayDraftWipeCount() !== wipesAtOpen.current;
  // What the editor showed when it opened: "Start over" goes back to it.
  const baselineRef = useRef<StayOfferingDraftFields>(fields);
  // Read inside the async restore without re-running it.
  const latest = useRef({ dirty, currentVersion, currencyCode, apply: input.apply });
  latest.current = { dirty, currentVersion, currencyCode, apply: input.apply };

  const cancelPendingWrite = (): void => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  // Restore once per open.
  useEffect(() => {
    let alive = true;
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
      });
      if (decision.kind === "restore") {
        // The host started typing before storage answered: what they are
        // typing now wins, and the next write replaces the old draft.
        if (!latest.current.dirty) {
          latest.current.apply(decision.draft.fields);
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
      cancelPendingWrite();
    };
    // `key` identifies the draft; it does not change while the editor is open.
  }, [key]);

  const serialized = JSON.stringify(fields);
  useEffect(() => {
    const decision = stayDraftWriteDecision({
      ready,
      committed: committedRef.current,
      dirty,
      wroteThisSession: wroteRef.current,
    });
    if (decision === "none") return;
    cancelPendingWrite();
    if (decision === "clear") {
      wroteRef.current = false;
      void removeStayDraft(key);
      return;
    }
    const baseMoved =
      writtenBaseRef.current !== undefined && writtenBaseRef.current !== baseVersion;
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      if (committedRef.current || signedOutSinceOpen()) return;
      wroteRef.current = true;
      writtenBaseRef.current = baseVersion;
      const draft: StayOfferingDraft = {
        savedAt: Date.now(),
        baseVersion,
        currencyCode,
        fields: JSON.parse(serialized) as StayOfferingDraftFields,
      };
      void writeStayDraft(key, JSON.stringify(draft));
    }, baseMoved ? 0 : STAY_DRAFT_WRITE_DELAY_MS);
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
    wroteRef.current = false;
    void removeStayDraft(key);
    latest.current.apply(baselineRef.current);
    setNote(null);
  }, [key]);

  const dismissNote = useCallback((): void => setNote(null), []);

  return { note, dismissNote, startOver, commit };
}
