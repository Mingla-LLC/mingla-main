// Issue #4931 — an alert and a sound on this computer while Admin is open. Pure: the page's own
// Notification, storage and audio objects are passed in, so it is tested without a browser.
//
// The browser is asked for permission only from a click (askDesktopAlerts), the choice is kept per
// person on this browser, and nothing that was already waiting when Admin opened ever alerts.
import { mentionGroup, notificationGroups } from "./messagesModel.js";
import { alertIsNew } from "./notificationsInbox.js";

export const DESKTOP_MOMENT = "staff_desktop_alerts";
export const DESKTOP_HIDDEN_MS = 60_000;
const SEEN_MAX = 200;
const choiceKey = (userId) => `mingla:desktop-alerts:${userId}`;
const seenKey = (userId) => `mingla:desktop-alerts-seen:${userId}`;

/** "on" | "off" (said no here) | null (never answered). */
export function desktopChoice(userId, storage = globalThis.localStorage) {
  try { const v = storage?.getItem(choiceKey(userId)); return v === "on" || v === "off" ? v : null; } catch { return null; }
}
export function saveDesktopChoice(userId, choice, storage = globalThis.localStorage) {
  try { storage?.setItem(choiceKey(userId), choice); return true; } catch { return false; }
}

/** What this computer can do now: "unsupported" | "blocked" | "on" | "off". */
export function desktopState(userId, { api = globalThis.Notification, storage = globalThis.localStorage } = {}) {
  if (!api || typeof api.requestPermission !== "function") return "unsupported";
  if (api.permission === "denied") return "blocked";
  return api.permission === "granted" && desktopChoice(userId, storage) === "on" ? "on" : "off";
}

/** Call this from a click only. Resolves to the new desktopState. */
export async function askDesktopAlerts(userId, { api = globalThis.Notification, storage = globalThis.localStorage } = {}) {
  if (!api || typeof api.requestPermission !== "function") return "unsupported";
  const answer = api.permission === "granted" ? "granted" : await api.requestPermission();
  if (answer === "granted") saveDesktopChoice(userId, "on", storage);
  return desktopState(userId, { api, storage });
}

/** Everything unread for this person that may alert: { key, title, body, hash }. */
export function alertable(messages) {
  const inbox = messages?.inbox || {};
  const unread = {
    mentions: (inbox.mentions || []).filter((m) => !m.read_at && mentionGroup(m) !== "status"),
    alerts: (inbox.alerts || []).filter(alertIsNew),
  };
  return notificationGroups(unread, "you").flatMap((g) => g.rows).flatMap((r) => [r, ...r.more])
    .map((r) => ({ key: r.key, title: r.title, body: r.detail, hash: "#/messages" }));
}

/**
 * What is new since the last look. `prev` is null the first time: that look only
 * remembers. Returns { next, news }.
 */
export function desktopNews(prev, messages) {
  const items = messages?.inbox ? alertable(messages) : null;
  const chats = messages?.badge ? Number(messages.badge.messages || 0) : null;
  const next = {
    keys: items ? new Set([...(prev?.keys || []), ...items.map((i) => i.key)]) : prev?.keys || null,
    chats: chats ?? prev?.chats ?? null,
  };
  const news = prev?.keys && items ? items.filter((i) => !prev.keys.has(i.key)) : [];
  if (prev && prev.chats != null && chats != null && chats > prev.chats) {
    const n = chats - prev.chats;
    news.push({ key: `chats-${chats}`, title: n === 1 ? "New team message" : `${n} new team messages`, body: "Open Messages to read it.", hash: "#/messages?tab=chats" });
  }
  return { next, news };
}

/** Two Admin tabs share this list, so one of them alerts. Returns only what no tab has shown. */
export function claimNews(userId, news, storage = globalThis.localStorage) {
  const keyed = news.filter((n) => !n.key.startsWith("chats-"));
  const chats = news.filter((n) => n.key.startsWith("chats-"));
  if (!keyed.length) return chats;
  let seen = [];
  try { seen = JSON.parse(storage?.getItem(seenKey(userId)) || "[]"); } catch { seen = []; }
  if (!Array.isArray(seen)) seen = [];
  const mine = keyed.filter((n) => !seen.includes(n.key));
  try { if (mine.length) storage?.setItem(seenKey(userId), JSON.stringify([...seen, ...mine.map((n) => n.key)].slice(-SEEN_MAX))); } catch { /* shown in each tab */ }
  return [...mine, ...chats];
}

/** Several at once are one alert, never a burst. */
export function oneAlert(news) {
  if (!news.length) return null;
  if (news.length === 1) return news[0];
  return { key: "several", title: `${news.length} new in Mingla Admin`, body: news.slice(0, 3).map((n) => n.title).join(" · "), hash: "#/messages" };
}

/** A short two-note sound. A browser that refuses sound still shows the alert. */
export function playAlertSound(Ctx = globalThis.AudioContext || globalThis.webkitAudioContext) {
  if (!Ctx) return false;
  try {
    const ctx = new Ctx();
    const at = ctx.currentTime;
    [[660, 0], [880, 0.13]].forEach(([hz, wait]) => {
      const tone = ctx.createOscillator();
      const gain = ctx.createGain();
      tone.frequency.value = hz;
      gain.gain.setValueAtTime(0.0001, at + wait);
      gain.gain.exponentialRampToValueAtTime(0.12, at + wait + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + wait + 0.22);
      tone.connect(gain).connect(ctx.destination);
      tone.start(at + wait);
      tone.stop(at + wait + 0.24);
    });
    setTimeout(() => { ctx.close?.().catch?.(() => {}); }, 800);
    return true;
  } catch { return false; }
}
