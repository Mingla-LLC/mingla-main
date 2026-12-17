// Issue #4847 M41/M42 — the next-action engine, as Admin shows it (pure; node tests read it).
//
// Every open host card has one next action from the server (crm_next_actions): what, when it is due,
// who owns it, and what closes it. These helpers turn that into words: the due chip ("Overdue 2 days",
// "Due today 18:00", "Tue 15 Dec, 12:00"), the one button's verb, the Coming up days, the stand-up
// grouping, the closed rows that fade out, the call schedule's timeline and the conversion rows.

/** The one button on a row or the Next line: the action's own verb. */
export const VERB_WORDS = Object.freeze({
  call: "Call", grade: "Grade", reply: "Reply", whatsapp: "Reply", send_setup: "Send setup", set_outcome: "Log the demo",
  confirm_demo: "Confirm", review_setup: "Review", suggest_lost: "Mark Lost?", pick_up: "Pick up", ask_again: "Ask again", unpark: "Unpark",
  follow_up: "Open", open: "Open", pick_icp: "Pick ICP",
});
export function verbWords(verb) {
  return VERB_WORDS[verb] || "Open";
}

/** A moment's local day ("2026-12-13") and time ("18:00") in a zone. */
export function zoned(iso, zone) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const opts = { timeZone: zone || "Africa/Lagos", hour12: false };
  const day = new Intl.DateTimeFormat("en-CA", { ...opts, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
  const time = new Intl.DateTimeFormat("en-GB", { ...opts, hour: "2-digit", minute: "2-digit" }).format(d);
  const label = new Intl.DateTimeFormat("en-GB", { ...opts, weekday: "short", day: "numeric", month: "short" }).format(d);
  return { day, time: time === "24:00" ? "00:00" : time, label };
}

function dayDiff(a, b) {
  return Math.round((Date.parse(`${a}T12:00:00Z`) - Date.parse(`${b}T12:00:00Z`)) / 86_400_000);
}

/**
 * The due chip's words and tone. Overdue counts days (or hours on the same day), never colour alone:
 * "Overdue 2 days", "Overdue 3 h", "Due today 18:00", "Tomorrow 09:00", "Tue 15 Dec, 12:00", "No date".
 */
export function dueWords(due, now = Date.now(), zone = "Africa/Lagos") {
  if (!due) return { words: "No date", tone: "due", overdue: false, today: false };
  const t = Date.parse(due);
  if (Number.isNaN(t)) return { words: "No date", tone: "due", overdue: false, today: false };
  const at = zoned(t, zone);
  const today = zoned(now, zone);
  if (t < now) {
    const days = dayDiff(today.day, at.day);
    if (days <= 0) {
      const h = Math.max(1, Math.floor((now - t) / 3_600_000));
      return { words: `Overdue ${h} h`, tone: "due", overdue: true, today: true };
    }
    return { words: `Overdue ${days} ${days === 1 ? "day" : "days"}`, tone: "due", overdue: true, today: false };
  }
  const ahead = dayDiff(at.day, today.day);
  if (ahead === 0) return { words: `Due today ${at.time}`, tone: "due", overdue: false, today: true };
  if (ahead === 1) return { words: `Tomorrow ${at.time}`, tone: "plain", overdue: false, today: false };
  return { words: `${at.label}, ${at.time}`, tone: "plain", overdue: false, today: false };
}

/** "Lead told 09:00" (or with the day when it was not today). */
export function leadToldWords(told, now = Date.now(), zone = "Africa/Lagos") {
  if (!told?.at) return "";
  const at = zoned(told.at, zone);
  const today = zoned(now, zone);
  return at.day === today.day ? `Lead told ${at.time}` : `Lead told ${at.label}`;
}

/** Coming up, folded by day: [{ day, label, items }] in day order. */
export function byDay(items, zone = "Africa/Lagos") {
  const days = new Map();
  for (const it of items || []) {
    const z = it.due ? zoned(it.due, it.zone || zone) : null;
    const key = z ? z.day : "none";
    if (!days.has(key)) days.set(key, { day: key, label: z ? z.label : "No date", items: [] });
    days.get(key).items.push(it);
  }
  return [...days.values()].sort((a, b) => a.day.localeCompare(b.day));
}

/** #4847 M47: Overdue, newest-overdue first; anything overdue more than `days` days folds into "Older (N)". */
export function overdueSplit(items, now = Date.now(), days = 14) {
  const cut = (typeof now === "number" ? now : Date.parse(now)) - days * 86_400_000;
  const at = (it) => Date.parse(it?.due) || 0;
  const sorted = [...(items || [])].sort((a, b) => at(b) - at(a));
  return { recent: sorted.filter((it) => !it?.due || at(it) >= cut), older: sorted.filter((it) => it?.due && at(it) < cut) };
}

/** Team › Overdue (the stand-up): grouped by person, most overdue first, the oldest row first in each. */
export function standupGroups(items) {
  const groups = new Map();
  for (const it of items || []) {
    const email = it.owner?.email || (Array.isArray(it.owners) && it.owners[0]?.email) || "";
    const name = it.owner?.name || (Array.isArray(it.owners) && it.owners[0]?.name) || "No owner";
    if (!groups.has(email)) groups.set(email, { email, name: email ? name : "No owner", rows: [] });
    groups.get(email).rows.push(it);
  }
  const oldest = (g) => Math.min(...g.rows.map((r) => Date.parse(r.due) || Infinity));
  for (const g of groups.values()) g.rows.sort((a, b) => (Date.parse(a.due) || 0) - (Date.parse(b.due) || 0));
  return [...groups.values()].sort((a, b) => b.rows.length - a.rows.length || oldest(a) - oldest(b) || (a.email === "" ? 1 : b.email === "" ? -1 : 0));
}

/** Rows that just left (closed by themselves): shown faded with "Closed: <reason>" for 4 seconds. */
export function closedRows(closed, now = Date.now(), windowMs = 4_000, seenAt = {}) {
  return (closed || []).filter((c) => {
    const first = seenAt[c.card_id] ?? now;
    return now - first < windowMs;
  }).map((c) => ({ ...c, words: `Closed: ${String(c.reason || "done").replace(/^Closed by: /, "")}` }));
}

/** Work › Settings › Call schedule: one card through the schedule. */
export function scheduleTimeline({ rounds = 6, gap = 2, park = 60 } = {}) {
  const out = [];
  let day = 0;
  for (let i = 1; i <= rounds; i += 1) {
    out.push({ day: `Day ${day}`, pips: [`Call ${i}`, `Email ${i}`] });
    day += gap;
  }
  out.push({ day: `Day ${day}`, pips: [`Park ${park} days`], kind: "park" });
  out.push({ day: `Day ${day + park}`, pips: ["One more round"] });
  out.push({ day: "Then", pips: ["Lost by hand only"], kind: "lost" });
  return out;
}

/** Bounds the settings steppers keep (the server refuses outside them too). */
export const SCHEDULE_LIMITS = Object.freeze({ rounds: [1, 10], gap_days: [1, 5], park_days: [15, 120], daily_calls: [1, 60], email_cap: [5, 200] });
export function stepSetting(key, value, delta) {
  const [lo, hi] = SCHEDULE_LIMITS[key] || [0, 999];
  const step = key === "park_days" || key === "email_cap" ? 5 : 1;
  return Math.min(hi, Math.max(lo, Number(value || 0) + delta * step));
}

/** "Last run" words for the call schedule: a stopped schedule is visible, never silent. */
export function lastRunWords(data, now = Date.now()) {
  const parts = [];
  const n = data?.nightly;
  if (n?.at) {
    const c = n.counts || {};
    parts.push(`Nightly: ${new Date(n.at).toLocaleString("en-GB", { weekday: "short", hour: "2-digit", minute: "2-digit" })}${n.dry_run ? " (dry run)" : ""} · ${c.advanced ?? 0} rounds dated, ${c.dated ?? 0} undated dated, ${c.parked ?? 0} parked · ${c.errors ?? 0} errors`);
  } else parts.push("Nightly: not run yet");
  const r = data?.runner;
  if (r?.at) {
    const c = r.counts || {};
    const made = Object.values(c.made || {}).reduce((a, b) => a + Number(b || 0), 0);
    const mins = Math.round((now - Date.parse(r.at)) / 60_000);
    parts.push(`Runner: ${new Date(r.at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })} · ${c.cards ?? 0} cards checked, ${made} tasks made, ${c.closed ?? 0} closed${mins > 15 ? ` · late: nothing for ${mins} min` : ""}`);
  } else parts.push(data?.runner_on ? "Runner: not run yet" : "Runner: off");
  return parts.join(". ") + ".";
}

/** Conversion rows with the slowest step marked Stuck here and bar widths. */
export function conversionRows(data) {
  const rows = Array.isArray(data?.stages) ? data.stages : [];
  const max = Math.max(1, ...rows.map((r) => Number(r.cards) || 0));
  return rows.map((r) => ({
    ...r,
    bar: Math.round(((Number(r.cards) || 0) / max) * 100),
    days: r.median_days == null ? "—" : `${Number(r.median_days).toFixed(1)} d`,
    moves: r.moves_on == null ? "—" : `${r.moves_on}%`,
    stuck: data?.stuck === r.stage,
  }));
}

/**
 * #4847 M43 Work › Settings › Call schedule: the follow-up emails line (crm_call_schedule_get follow_up). They ship
 * waiting for approval; nothing sends until a person publishes them in Automations.
 */
export function followUpLine(fu) {
  if (!fu?.id) return { state: "missing", chip: "Not set up", tone: "due", words: "The follow-up emails are not set up.", button: null, href: null };
  const href = `#/automations?id=${fu.id}`;
  if (fu.waiting_approval) {
    return { state: "waiting", chip: "Waiting for approval", tone: "due", href, button: "Review and publish",
      words: "Six emails, one per round, are written and waiting. Nothing goes to a host until they are published." };
  }
  if (!fu.on) {
    return { state: "off", chip: `Off · v${fu.live_version}`, tone: "plain", href, button: "Open",
      words: "Switched off: no round email goes until they are switched on again." };
  }
  const n = (x) => Number(x || 0);
  const bits = [`${n(fu.sent_today)} sent today`, `${n(fu.waiting)} waiting`];
  if (n(fu.held) > 0) bits.push(`${n(fu.held)} held for a blank`);
  return { state: "on", chip: `On · v${fu.live_version}`, tone: "live", href, button: "Open",
    words: `After a round's call with no answer, round n's email goes from the card owner's Gmail in working hours. ${bits.join(" · ")}.` };
}

/**
 * #4847 final gate 4 P3-F5-3: the buttons a parked card's Next line offers. A card parked by the schedule whose six
 * touches made "mark Lost?" due offers that decision too (as Next up does), then Unpark; any other parked card, Unpark.
 */
export function parkedActions(n) {
  return n?.action === "suggest_lost" || n?.verb === "suggest_lost" ? ["suggest_lost", "unpark"] : ["unpark"];
}
