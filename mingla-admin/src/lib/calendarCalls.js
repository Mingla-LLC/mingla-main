// Issue #4339 Creators and Locals calls (Seth approved, 9 Nov) — booked calls
// on the admin Calendar. Pure: no React, no Supabase.
//
// Every Book a call booking (Host from usemingla.com/schedule, Creator from
// /schedule/creators, Local from /schedule/locals) is read for the month on
// screen through admin_calendar_calls, beside #3980's ops_calendar. A call is
// an instant (`call_at`, timestamptz), so it is drawn on its LOCAL day and at
// its local time in the VIEWER's time zone (their device's zone), and the
// footnote names that zone. Events keep their own local day and time.
//
// #4339 calendar sync (Seth approved, 9 Nov): growth-tools-calendar-sync reads
// the booking calendar's changes back every 5 minutes. A moved call is drawn at
// its NEW time with a "Moved" note (the panel names the booked time); a
// cancelled or declined call stays on the Calendar, struck through, with a
// "Cancelled" / "Declined" badge, so the team sees what changed. The panel
// names the status and when it changed.

import { BOOKING_ICP_LABELS, CALL_STATUS_LABELS, SOCIAL_LABELS, callStatus } from "./inboundLeads.js";
import { formatPhoneHref, whatsappHref } from "./claimsPhone.js";
import { answerView, cleanSocialHandle, eventSourceLine, firstName, linkWords, pageName, panelConsentLine, phoneDigits, phoneDisplay, socialView, sourceLine } from "./leadsModel.js";

export { CALL_STATUS_LABELS, callStatus };

/** A cancelled or declined call: still shown, struck through. */
export function callIsOff(status) {
  const s = callStatus(status);
  return s === "cancelled" || s === "declined";
}

export const CALL_LABELS = Object.freeze({ host: "Host call", creator: "Creator call", local: "Local call" });
export const MAKES_LABELS = Object.freeze({ video: "Video", photo: "Photos", both: "Video and photos" });

/** The viewer's IANA time zone (their device's), or null when the browser cannot say. */
export function viewerTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  } catch {
    return null;
  }
}

function zoneOrUndefined(timeZone) {
  if (!timeZone) return undefined;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return timeZone;
  } catch {
    return undefined;
  }
}

function validDate(iso) {
  if (typeof iso !== "string") return null;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** "YYYY-MM-DD" of an instant on the calendar of `timeZone` (default: the device's). */
export function callDayKey(iso, timeZone) {
  const date = validDate(iso);
  if (!date) return null;
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: zoneOrUndefined(timeZone), year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(date);
  const get = (type) => parts.find((p) => p.type === type)?.value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** "4:30 PM" in `timeZone` (default: the device's). */
export function callTime(iso, timeZone) {
  const date = validDate(iso);
  if (!date) return "";
  return new Intl.DateTimeFormat("en-US", { timeZone: zoneOrUndefined(timeZone), hour: "numeric", minute: "2-digit" }).format(date);
}

/** "Tuesday 11 March 2031, 4:30 PM PDT" in `timeZone` (default: the device's). */
export function callWhen(iso, timeZone) {
  const date = validDate(iso);
  if (!date) return "";
  const zone = zoneOrUndefined(timeZone);
  const day = new Intl.DateTimeFormat("en-GB", { timeZone: zone, weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(date);
  const time = new Intl.DateTimeFormat("en-US", { timeZone: zone, hour: "numeric", minute: "2-digit", timeZoneName: "short" }).format(date);
  return `${day}, ${time}`;
}

/** The zone's short name at an instant ("WAT", "PST"), or "" when unknown. */
export function zoneShortName(timeZone, at = new Date()) {
  const zone = zoneOrUndefined(timeZone);
  if (!zone) return "";
  return new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "short" }).formatToParts(at).find((p) => p.type === "timeZoneName")?.value || "";
}

/** The Calendar footnote, naming the viewer's zone. */
export function calendarZoneNote(timeZone = viewerTimeZone(), at = new Date()) {
  const zone = timeZone ? `${timeZone} ${zoneShortName(timeZone, at)}`.trim() : "local time";
  return `Calls and post times are in your time zone (${zone}). Events stay on their own local day and time.`;
}

/** Only a real https link is ever rendered. */
function httpsLink(url) {
  if (typeof url !== "string") return null;
  const value = url.trim();
  return /^https:\/\/[^\s]+$/i.test(value) ? value : null;
}

/** The calls drawn on one day of the viewer's calendar, in time order. */
export function callEntriesOn(dayKey, calls, timeZone) {
  const out = [];
  for (const call of Array.isArray(calls) ? calls : []) {
    if (!call || !CALL_LABELS[call.audience] || callDayKey(call.call_at, timeZone) !== dayKey) continue;
    const status = callStatus(call.status);
    out.push({
      type: "call",
      id: `call-${call.id}`,
      callId: call.id,
      title: call.name || "Booked call",
      time: callTime(call.call_at, timeZone),
      badge: CALL_LABELS[call.audience],
      audience: call.audience,
      at: call.call_at,
      status,
      // "Moved", "Cancelled" or "Declined"; null for a call still as booked.
      statusLabel: status === "booked" ? null : CALL_STATUS_LABELS[status],
      off: callIsOff(status),
      // #4571 W4: a host booking not linked to a card yet (crm_demo_needs_linking).
      needsLinking: call.needs_linking === true,
      // #4571 W5: the host card a demo is linked to, for the Week view.
      record: call.record && typeof call.record.id === "string" ? { id: call.record.id, name: call.record.name || "Host card" } : null,
    });
  }
  return out.sort((a, b) => String(a.at).localeCompare(String(b.at)));
}

/** "11:40 AM their time, Lagos"; "Wednesday 12:30 AM their time, Lagos" when their day differs. */
export function theirTimeLine(iso, bookerZone, timeZone) {
  const time = callTime(iso, bookerZone);
  if (!time) return null;
  const place = String(bookerZone).split("/").pop().replace(/_/g, " ");
  const theirDay = callDayKey(iso, bookerZone);
  const day = theirDay !== callDayKey(iso, timeZone)
    ? `${new Intl.DateTimeFormat("en-GB", { timeZone: zoneOrUndefined(bookerZone), weekday: "long" }).format(new Date(iso))} `
    : "";
  return `${day}${time} their time, ${place}`;
}

/** What the call panel shows. */
export function callView(call, timeZone) {
  if (!call || !CALL_LABELS[call.audience]) return null;
  const bookerZone = typeof call.booker_time_zone === "string" && zoneOrUndefined(call.booker_time_zone) ? call.booker_time_zone : null;
  const what =
    call.audience === "host" ? (BOOKING_ICP_LABELS[call.icp] ? `Runs: ${BOOKING_ICP_LABELS[call.icp]}` : null)
      : call.audience === "creator" ? (MAKES_LABELS[call.makes] ? `Makes: ${MAKES_LABELS[call.makes]}` : null)
        : call.first_place ? `First place: ${call.first_place}` : null;
  return {
    id: call.id,
    badge: CALL_LABELS[call.audience],
    name: call.name || "Booked call",
    when: callWhen(call.call_at, timeZone),
    // The booker's own clock, when their zone is known and differs from the viewer's.
    bookerWhen: bookerZone && bookerZone !== (timeZone || viewerTimeZone()) ? `${callWhen(call.call_at, bookerZone)} (${bookerZone})` : null,
    // #4810: the same, as its own line: "11:40 AM their time, Lagos" (the day too when it differs).
    bookerLine: bookerZone && bookerZone !== (timeZone || viewerTimeZone()) ? theirTimeLine(call.call_at, bookerZone, timeZone) : null,
    what,
    venue: call.audience === "host" && call.venue ? call.venue : null,
    city: call.city || null,
    socialLabel: SOCIAL_LABELS[call.social_platform] || "Social",
    socialPlatform: SOCIAL_LABELS[call.social_platform] ? call.social_platform : null,
    socialHandle: typeof call.social_handle === "string" && call.social_handle.trim() ? call.social_handle.trim() : null,
    socialUrl: httpsLink(call.social_url),
    workUrl: httpsLink(call.work_url),
    meetUrl: httpsLink(call.meet_url),
    eventUrl: httpsLink(call.event_url),
    // #4810: the person's lead (leads.id) behind this booking, or null.
    personId: typeof call.person_id === "string" && call.person_id ? call.person_id : null,
    leadHash: typeof call.person_id === "string" && call.person_id ? `#/inbound?lead=${encodeURIComponent(call.person_id)}` : "#/inbound",
    website: typeof call.website === "string" && call.website.trim() ? call.website.trim() : null,
    status: callStatus(call.status),
    statusLabel: CALL_STATUS_LABELS[callStatus(call.status)],
    off: callIsOff(call.status),
    // When Google Calendar said it changed, in the viewer's zone.
    statusChangedWhen: callStatus(call.status) !== "booked" ? callWhen(call.status_changed_at, timeZone) || null : null,
    // A moved call's booked time, in the viewer's zone.
    originalWhen: callStatus(call.status) === "moved" ? callWhen(call.original_call_at, timeZone) || null : null,
    isTest: !!call.is_test,
    // #4571 W4: the host card this demo is linked to, or whether it still needs linking.
    record: call.record && typeof call.record.id === "string" ? { id: call.record.id, name: call.record.name || "Host card" } : null,
    needsLinking: call.needs_linking === true,
    ...demoTaker(call),
  };
}

// #4743: who takes a booked Host demo. The server sends a name (never an
// address), whether it is the viewer, and the assigned_at stamp that Hand to
// sends back unchanged so a change made meanwhile is refused, not overwritten.
function demoTaker(call) {
  const isDemo = call.audience === "host" && !callIsOff(call.status);
  const name = typeof call.assigned_name === "string" && call.assigned_name.trim() ? call.assigned_name.trim() : null;
  return {
    isDemo,
    assignedName: call.audience === "host" ? name : null,
    assignedToMe: call.audience === "host" && !!name && call.assigned_to_me === true,
    assignedAt: typeof call.assigned_at === "string" && call.assigned_at ? call.assigned_at : null,
    needsSomeone: isDemo && !name,
  };
}

// #4743: refusals from admin_demo_pick_up / admin_demo_hand_to whose server
// words are written for the person on screen ("Ade is taking this call.").
const DEMO_REFUSALS = new Set(["taken", "changed_since", "not_active", "not_a_demo", "not_found", "not_a_teammate", "cannot_see_calls", "needs_a_person", "too_many_people"]);

/** The server's own words for a demo refusal, or null (the screen words it). */
export function demoRefusalWords(error) {
  const token = typeof error?.token === "string" ? error.token : "";
  const message = typeof error?.message === "string" ? error.message.trim() : "";
  return DEMO_REFUSALS.has(token) && /\s/.test(message) ? message : null;
}

/** The [from, to) instants for the days on screen, from the viewer's local midnight. */
export function callRange(firstDay, lastDay) {
  const from = new Date(firstDay.getFullYear(), firstDay.getMonth(), firstDay.getDate());
  const to = new Date(lastDay.getFullYear(), lastDay.getMonth(), lastDay.getDate() + 1);
  return { from: from.toISOString(), to: to.toISOString() };
}

// ---------------------------------------------------------------------------
// #4810: everything needed to reach the person, from their lead.
// ---------------------------------------------------------------------------

/**
 * Load one person's lead for the panel, tagged with whose it is, so a panel
 * that moved to another call never shows the previous person's details (or
 * error) while the new read is on its way. `getLead` is admin_lead_get.
 */
export function loadPersonLead(personId, getLead) {
  return Promise.resolve()
    .then(() => getLead(personId))
    .then(
      (data) => ({ personId, data }),
      (error) => {
        throw Object.assign(new Error(error?.message || "The lead did not load."), { code: error?.code, details: error?.details, personId });
      },
    );
}

/** The lead read's state for the panel: loading, none, no_access, error or ready. */
export function leadReadState(personId, read) {
  if (!personId) return "none";
  if (read?.status === "error" && read.error?.personId === personId) {
    const text = `${read.error?.code || ""} ${read.error?.message || ""}`;
    return /42501|not_authorized/.test(text) ? "no_access" : "error";
  }
  if (read?.data?.personId === personId && read.status !== "loading") return read.data.data?.lead ? "ready" : "none";
  return "loading";
}

const lower = (s) => String(s ?? "").trim().toLowerCase();
const theePage = (page) => (page === "the website" ? page : `the ${page}`);

/**
 * The call panel's lead sections, pure. `v` is callView(); `read` is the
 * admin_lead_get read ({ status, data, error }). Social and website come from
 * the booking itself, so they show in every state; phone, email, the forms and
 * where they came from come only from the lead.
 */
export function callLeadView(v, read) {
  const state = leadReadState(v?.personId, read);
  const social = v?.socialUrl ? socialView(v.socialUrl, v.socialPlatform, v.socialHandle) : null;
  const websiteHref = typeof v?.website === "string" && /^https:\/\//i.test(v.website) ? v.website : null;
  const website = v?.website ? { text: linkWords(v.website), href: websiteHref } : null;
  const out = {
    state,
    social,
    website,
    phones: [],
    email: null,
    consent: null,
    forms: [],
    cameFrom: null,
    actions: { join: v?.meetUrl && !v?.off ? v.meetUrl : null, call: null, whatsapp: null, email: null },
  };
  if (state !== "ready") return out;

  const data = read.data.data;
  const lead = data.lead;
  const events = Array.isArray(data.events) ? data.events : [];
  const booking = events.find((e) => e?.source_table === "book_call_leads" && e?.source_id === v.id) || null;
  const forms = events.filter((e) => e?.source === "form");

  // Phones: the booking's, then each form's (newest first); one row per number.
  const seen = new Set();
  const addPhone = (raw, tag) => {
    const digits = phoneDigits(raw);
    if (digits.length < 7 || seen.has(digits)) return;
    seen.add(digits);
    out.phones.push({ text: phoneDisplay(raw), value: String(raw).trim(), digits, tag, tel: formatPhoneHref(String(raw).trim()), whatsapp: whatsappHref(raw) });
  };
  if (booking?.booking?.phone) addPhone(booking.booking.phone, "from the booking");
  for (const f of forms) if (f?.answers?.phone) addPhone(f.answers.phone, "from the form");

  if (typeof lead.email === "string" && lead.email) {
    out.email = { text: lead.email, href: `mailto:${lead.email}` };
    out.consent = panelConsentLine(lead);
    out.actions.email = { hash: `#/email?lead=${encodeURIComponent(lead.id)}`, label: `Email ${firstName(lead.name || v.name)}` };
  }
  const first = out.phones[0] || null;
  out.actions.call = first?.tel || null;
  out.actions.whatsapp = first?.whatsapp || null;

  // What is already on screen, so the form cards do not repeat it.
  const shown = new Set([
    lead.email, social?.text, v.socialUrl && linkWords(v.socialUrl), v.socialHandle && `@${cleanSocialHandle(v.socialUrl, v.socialHandle)}`, website?.text,
    v.what && v.what.replace(/^[^:]+: /, ""), v.venue, v.city, v.workUrl && linkWords(v.workUrl),
  ].filter(Boolean).map(lower));
  out.forms = forms.map((f) => ({
    id: f.id,
    name: (typeof f.summary?.form_name === "string" && f.summary.form_name.trim()) || "A form",
    at: f.occurred_at || null,
    answers: (Array.isArray(f.answers?.values) ? f.answers.values : [])
      .filter((a) => a && a.type !== "consent")
      .map((a) => ({ key: a.key, label: a.label || "Answer", ...answerView(a) }))
      .filter((a) => {
        if (!a.text) return false;
        if (a.kind === "phone") return !seen.has(phoneDigits(a.text));
        if (shown.has(lower(a.text))) return false;
        return !(a.href && shown.has(lower(linkWords(a.href))));
      }),
  }));

  // Where they came from: the booking's page, the form before it, the source.
  if (booking) {
    const bookedAt = Date.parse(booking.occurred_at);
    const before = forms.find((f) => !(Date.parse(f.occurred_at) > bookedAt)) || null;
    const formName = before && typeof before.summary?.form_name === "string" && before.summary.form_name.trim();
    let src = sourceLine(booking);
    if (src === "Came straight to the site" && before && sourceLine(before) !== src) src = sourceLine(before);
    out.cameFrom = `Booked on ${theePage(pageName(booking.page_path, booking.summary?.form_name))}${before ? (formName ? ` after the form "${formName}"` : " after a form") : ""} · ${src}`;
  } else if (events[0]) {
    out.cameFrom = eventSourceLine(events[0]);
  }
  return out;
}

/**
 * #4810: where the Join video call window goes. On a desktop (a fine pointer
 * and a screen at least 1024 wide) Meet opens as a pop-up on the left half of
 * the screen and Admin tries to take the right half. Anything else (a phone
 * or tablet, a narrow screen, unknown numbers) returns null: the plain link,
 * a new tab.
 */
export const MEET_WINDOW_NAME = "mingla-meet";
export function meetWindowPlan({ availWidth, availHeight, availLeft = 0, availTop = 0, coarse = false } = {}) {
  if (coarse || !Number.isFinite(availWidth) || !Number.isFinite(availHeight) || availWidth < 1024) return null;
  const left = Number.isFinite(availLeft) ? availLeft : 0;
  const top = Number.isFinite(availTop) ? availTop : 0;
  const half = Math.floor(availWidth / 2);
  return {
    half,
    features: `popup,left=${left},top=${top},width=${half},height=${availHeight}`,
    admin: { left: left + half, top, width: half, height: availHeight },
  };
}

/**
 * #4820: the call panel's "Invited at booking" section from the call's
 * guest_count and the admin_book_call_guests read.
 *   - no guests: not shown;
 *   - loading, error (with Try again), ready (each address);
 *   - count_only: the reader cannot see Leads (42501), so only the number.
 */
export function guestCountLine(n) {
  return n === 1
    ? "1 guest invited. Their emails are for teammates who can see Leads."
    : `${n} guests invited. Their emails are for teammates who can see Leads.`;
}

export function callGuestsView(count, read) {
  const n = Number(count) || 0;
  if (n <= 0) return { show: false, state: "none", guests: [], countLine: "" };
  const base = { show: true, guests: [], countLine: guestCountLine(n) };
  if (read?.status === "error") {
    const text = `${read.error?.code || ""} ${read.error?.message || ""}`;
    return { ...base, state: /42501|not_authorized/.test(text) ? "count_only" : "error" };
  }
  if (read?.status === "ready" || read?.status === "refreshing") {
    const guests = Array.isArray(read.data) ? read.data.filter((g) => typeof g === "string" && g) : [];
    return guests.length ? { ...base, state: "ready", guests } : { ...base, state: "count_only" };
  }
  return { ...base, state: "loading" };
}
