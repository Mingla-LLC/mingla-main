// Issue #4931 — the new staff notices Admin shows this person. Each one has its own switch on the
// server and starts off; while all are off this is one small read when Admin opens, and nothing on
// screen changes. An older server (no such function) reads as "all off".
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { fetchMyMoments, fetchTextReplies } from "../services/teamChatService";
import { DESKTOP_HIDDEN_MS, DESKTOP_MOMENT, claimNews, desktopNews, desktopState, oneAlert, playAlertSound } from "../lib/desktopAlerts";
import { createPoller } from "../lib/pollGate";
import { refreshMessages, useMessages } from "./useMessages";
import { useOpsPoll } from "./useOpsWork";

const NONE = Object.freeze([]);
const MOMENTS_MS = 10 * 60_000;
let store = { owner: null, on: NONE, at: 0 };
const listeners = new Set();
const subscribe = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
const emit = (next) => { store = next; for (const fn of listeners) fn(); };

/** The names of the moments switched on for the signed-in person. */
export function useStaffMoments(userId) {
  useEffect(() => {
    if (!userId || (store.owner === userId && Date.now() - store.at < MOMENTS_MS)) return;
    emit({ owner: userId, on: store.owner === userId ? store.on : NONE, at: Date.now() });
    fetchMyMoments().then((r) => {
      if (store.owner === userId) emit({ ...store, on: Array.isArray(r?.on) ? r.on : NONE });
    }).catch((error) => console.warn("[#4931] new notices stay off:", error?.message || error));
  }, [userId]);
  const snap = useSyncExternalStore(subscribe, () => store, () => store);
  return userId && snap.owner === userId ? snap.on : NONE;
}

/** Replies to our texts, read only while that is switched on for this person. */
export function useTextReplies(userId, intervalMs = 60_000) {
  const live = useStaffMoments(userId).includes("staff_text_replies");
  const read = useOpsPoll(() => fetchTextReplies(), { key: "text-replies", intervalMs, enabled: live });
  return { live, read, unread: live ? Number(read.data?.unread || 0) : 0 };
}

const changed = new Set();
/** This computer's own switch: "on" | "off" | "blocked" | "unsupported", and a way to look again. */
export function useDesktopState(userId) {
  const [, bump] = useState(0);
  useEffect(() => { const fn = () => bump((n) => n + 1); changed.add(fn); return () => changed.delete(fn); }, []);
  const again = useCallback(() => { for (const fn of changed) fn(); }, []);
  return [userId ? desktopState(userId) : "off", again];
}

/** Mounted once, with the Messages button: alerts on this computer when something new arrives. */
export function useDesktopAlerts() {
  const messages = useMessages();
  const { userId, inbox, badge } = messages;
  const live = useStaffMoments(userId).includes(DESKTOP_MOMENT);
  const [state] = useDesktopState(userId);
  const on = live && state === "on";
  const seen = useRef({ userId: null, prev: null });

  useEffect(() => {
    if (!on) { seen.current = { userId: null, prev: null }; return; }
    if (seen.current.userId !== userId) seen.current = { userId, prev: null };
    const { next, news } = desktopNews(seen.current.prev, { inbox, badge });
    seen.current.prev = next;
    const alert = oneAlert(claimNews(userId, news));
    if (!alert) return;
    playAlertSound();
    if (typeof document !== "undefined" && document.hasFocus?.()) return; // already looking at Admin
    try {
      const shown = new Notification(alert.title, { body: alert.body || "", tag: `mingla-${alert.key}`, icon: "/mingla-icon.png", silent: true });
      shown.onclick = () => { window.focus(); window.location.hash = alert.hash; shown.close(); };
    } catch (error) { console.warn("[#4931] this browser refused the alert:", error?.message || error); }
  }, [on, userId, inbox, badge]);

  // A tab in the background reads nothing (#4423). Someone who asked for alerts here gets one light
  // read a minute, through the same gate; a tab on screen keeps its own timer.
  useEffect(() => {
    if (!on) return undefined;
    const poller = createPoller({ refresh: (o) => refreshMessages(o), intervalMs: DESKTOP_HIDDEN_MS, initial: false, isVisible: () => document.visibilityState !== "visible" });
    poller.start();
    return () => poller.stop();
  }, [on]);
}
