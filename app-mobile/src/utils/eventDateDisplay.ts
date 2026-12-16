/**
 * Centralised consumer-side event date/time display helpers.
 *
 * ORCH-0877 — replaces 4 ad-hoc formatters that previously lived in
 * `BusinessEventCard.tsx` (formatDateChip), `ExpandedBusinessEventSheet.tsx`
 * (formatDateLine), `BusinessEventCalendarRow.tsx` (formatLocalDate), and
 * the canonical Purchases ticket detail. I-14 — single source.
 *
 * The consumer-mobile schema (BusinessEventCard payload from
 * `discover-merged-events`) carries `masterDateUtc` + `masterEndAtUtc` +
 * `timezone`. This helper renders cross-midnight events correctly:
 *
 *   - Compact chip ("Mon 12 May")                — `formatEventDateChip`
 *   - Sheet date line with range                  — `formatEventDateLine`
 *   - Calendar row range ("21:00 → 02:00")        — `formatEventLocalRange`
 *
 * NEVER fabricates end-time (Constitution #9). When masterEndAtUtc is null
 * the helpers gracefully degrade to start-only.
 */

export interface ConsumerEventTimeFields {
  masterDateUtc: string | null;
  /** ORCH-0877 — populated by discover-merged-events from event_dates.end_at. */
  masterEndAtUtc?: string | null;
  timezone: string;
}

export interface ConsumerOccurrenceDateLike {
  startAt: string;
  endAt?: string | null;
  /** issue #3281 — the host cancelled this date; summaries skip it. */
  cancelled?: boolean | null;
}

const isValidIso = (iso: string | null | undefined): iso is string => {
  if (!iso) return false;
  const d = new Date(iso);
  return !Number.isNaN(d.getTime());
};

const calendarDayInTz = (iso: string, tz: string): string =>
  new Intl.DateTimeFormat("en-CA", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    timeZone: tz,
  }).format(new Date(iso));

const formatShortDateInTz = (iso: string, tz: string): string =>
  new Intl.DateTimeFormat("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: tz,
  }).format(new Date(iso));

// ORCH-1162 Bug 1 — restore the meridiem. en-GB has NO am/pm; a `.replace(/am/)`
// on en-GB output is dead post-processing and a tell-tale latent 24h bug (the
// file's doc-comment promised "10 PM" but the en-GB code could only emit "22:00").
// Mirror the repo's canonical 12h discipline (mingla-business formatTimeLabelInTz):
// read the hour via an h23 `formatToParts` in the supplied tz, then convert to
// "10 PM" / "2:30 AM" with the minute suppressed on the hour. The `timeZone: tz`
// argument is PRESERVED exactly. Keep the 24h sites (format24hTimeInTz,
// formatEventLocalRange) untouched — those are intentional.
const formatTimeInTz = (iso: string, tz: string): string => {
  const parts = new Intl.DateTimeFormat("en-CA", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: tz,
  }).formatToParts(new Date(iso));
  // #4656 — a missing part is undefined, so Number() gives NaN and the guard
  // below returns "" (this function's failure contract) — never "12 AM".
  const get = (type: string): string | undefined =>
    parts.find((p) => p.type === type)?.value;
  const rawHour = get("hour");
  const minute = get("minute");
  const h = Number(rawHour === "24" ? "0" : rawHour);
  const m = Number(minute);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return "";
  const isPm = h >= 12;
  const h12 = h === 0 ? 12 : h > 12 ? h - 12 : h;
  const minuteSuffix = m === 0 ? "" : `:${String(m).padStart(2, "0")}`;
  return `${h12}${minuteSuffix} ${isPm ? "PM" : "AM"}`;
};

const format24hTimeInTz = (iso: string, tz: string): string =>
  new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: tz,
    hour12: false,
  }).format(new Date(iso));

/**
 * Compact chip — "Mon 12 May". Renders start date only (no time, no end).
 * Used for tight grid surfaces (discover feed cards).
 */
export const formatEventDateChip = (fields: ConsumerEventTimeFields): string => {
  if (!isValidIso(fields.masterDateUtc)) return "Soon";
  const tz = fields.timezone && fields.timezone.length > 0
    ? fields.timezone
    : "UTC";
  try {
    return formatShortDateInTz(fields.masterDateUtc, tz);
  } catch {
    return "Soon";
  }
};

/**
 * issue #3281 PR7 — card date label from server scheduleLine when present,
 * else the compact chip. Prefer nextStartAtUtc over master for the chip.
 */
export const formatCardScheduleLabel = (fields: {
  scheduleLine?: string | null;
  nextStartAtUtc?: string | null;
  nextEndAtUtc?: string | null;
  masterDateUtc?: string | null;
  masterEndAtUtc?: string | null;
  timezone?: string | null;
}): string => {
  const line =
    typeof fields.scheduleLine === "string" ? fields.scheduleLine.trim() : "";
  if (line.length > 0) return `NEXT: ${line}`;
  return formatEventDateChip({
    masterDateUtc: fields.nextStartAtUtc ?? fields.masterDateUtc ?? null,
    masterEndAtUtc: fields.nextEndAtUtc ?? fields.masterEndAtUtc ?? null,
    timezone: fields.timezone ?? "UTC",
  });
};

/**
 * Full date line — renders one of:
 *   - "Date to be announced"                                          (no start)
 *   - "Sat 18 May · 10 PM"                                            (no end)
 *   - "Sat 18 May · 10 PM – 11 PM"                                    (same-day)
 *   - "Sat 18 May · 10 PM – Sun 19 May · 2 AM"                        (cross-midnight)
 *
 * Used by expanded sheet + PDF ticket where there's room for the full range.
 */
export const formatEventDateLine = (fields: ConsumerEventTimeFields): string => {
  if (!isValidIso(fields.masterDateUtc)) return "Date to be announced";
  const tz = fields.timezone && fields.timezone.length > 0
    ? fields.timezone
    : "UTC";
  try {
    const startDate = formatShortDateInTz(fields.masterDateUtc, tz);
    const startTime = formatTimeInTz(fields.masterDateUtc, tz);
    if (!isValidIso(fields.masterEndAtUtc)) {
      return `${startDate} · ${startTime}`;
    }
    const endTime = formatTimeInTz(fields.masterEndAtUtc, tz);
    const startDay = calendarDayInTz(fields.masterDateUtc, tz);
    const endDay = calendarDayInTz(fields.masterEndAtUtc, tz);
    if (startDay === endDay) {
      return `${startDate} · ${startTime} – ${endTime}`;
    }
    const endDate = formatShortDateInTz(fields.masterEndAtUtc, tz);
    return `${startDate} · ${startTime} – ${endDate} · ${endTime}`;
  } catch {
    return fields.masterDateUtc ?? "Date to be announced";
  }
};

/**
 * issue #3281 — the running or next date still on, by the shared phase rule
 * (`resolveEventPhaseDetail` in packages/offering-rendering/eventPhase.ts,
 * which Host's `withActiveDateFirst` uses). Kept local so this file stays pure
 * Intl and Deno-runnable; a parity test pins the two. A cancelled date never
 * runs and is never next. A date runs from its start up to its end, or to the
 * end of its local day when it has no end. Dates never overlap, so the
 * earliest date not yet over is the running one, else the next one.
 */
const runningOrNextOccurrence = (
  occurrences: readonly ConsumerOccurrenceDateLike[],
  timezone: string,
  nowMs: number,
): ConsumerOccurrenceDateLike | undefined => {
  if (!Number.isFinite(nowMs)) return undefined;
  const tz = timezone && timezone.length > 0 ? timezone : "UTC";
  const nowIso = new Date(nowMs).toISOString();
  const notOver = (o: ConsumerOccurrenceDateLike): boolean => {
    const startMs = Date.parse(o.startAt);
    if (startMs > nowMs) return true;
    const endMs = isValidIso(o.endAt) ? Date.parse(o.endAt) : NaN;
    if (Number.isFinite(endMs) && endMs > startMs) return nowMs < endMs;
    try {
      return calendarDayInTz(o.startAt, tz) === calendarDayInTz(nowIso, tz);
    } catch {
      return calendarDayInTz(o.startAt, "UTC") === calendarDayInTz(nowIso, "UTC");
    }
  };
  return occurrences
    .filter((o) => o.cancelled !== true && isValidIso(o.startAt))
    .sort((a, b) => Date.parse(a.startAt) - Date.parse(b.startAt))
    .find(notOver);
};

/**
 * issue #3281 — the page's primary date line. It names the running or next
 * date that is still on (`runningOrNextOccurrence`, Host's rule): a
 * repeating or multi-date event whose first night is over leads with tonight
 * or the next night, not the series' first, past night. A cancelled date never leads while another is still on.
 * When no date is running or still to come (all over, all cancelled, or no
 * usable dates), the line falls back to the master, or to the first date
 * still on when the master was cancelled.
 */
export const formatPrimaryDateLine = (
  fields: ConsumerEventTimeFields,
  occurrences: readonly ConsumerOccurrenceDateLike[],
  nowMs: number = Date.now(),
): string => {
  const masterMs = isValidIso(fields.masterDateUtc)
    ? Date.parse(fields.masterDateUtc)
    : NaN;
  const active = runningOrNextOccurrence(occurrences, fields.timezone, nowMs);
  if (active !== undefined && Date.parse(active.startAt) !== masterMs) {
    return formatEventDateLine({
      masterDateUtc: active.startAt,
      masterEndAtUtc: active.endAt ?? null,
      timezone: fields.timezone,
    });
  }
  const masterCancelled = occurrences.some(
    (o) => o.cancelled === true && Date.parse(o.startAt) === masterMs,
  );
  const firstOn = masterCancelled
    ? occurrences
        .filter((o) => o.cancelled !== true && isValidIso(o.startAt))
        .sort((a, b) => Date.parse(a.startAt) - Date.parse(b.startAt))[0]
    : undefined;
  return formatEventDateLine(
    firstOn === undefined
      ? fields
      : {
          masterDateUtc: firstOn.startAt,
          masterEndAtUtc: firstOn.endAt ?? null,
          timezone: fields.timezone,
        },
  );
};

/**
 * Compact local range — "Mon 12 May · 21:00 → 02:00" (24h, ASCII arrow).
 * Used by calendar row where vertical space is tight. Falls back to
 * start-only when end is null.
 */
export const formatEventLocalRange = (fields: ConsumerEventTimeFields): string => {
  if (!isValidIso(fields.masterDateUtc)) return "Date to be announced";
  const tz = fields.timezone && fields.timezone.length > 0
    ? fields.timezone
    : "UTC";
  try {
    const startDate = formatShortDateInTz(fields.masterDateUtc, tz);
    const startTime = format24hTimeInTz(fields.masterDateUtc, tz);
    if (!isValidIso(fields.masterEndAtUtc)) {
      return `${startDate} · ${startTime}`;
    }
    const endTime = format24hTimeInTz(fields.masterEndAtUtc, tz);
    return `${startDate} · ${startTime} → ${endTime}`;
  } catch {
    return fields.masterDateUtc ?? "Date to be announced";
  }
};

/**
 * ORCH-1157 Round-7 [doors pill] — device-locale-aware doors time formatter.
 *
 * Unlike `formatTimeInTz` (en-GB, drops `:00` minutes — used by the date line),
 * this ALWAYS shows minutes and respects the DEVICE'S 12h/24h preference:
 *   - device on 12h → "1:00 PM"
 *   - device on 24h → "13:00"
 *
 * Mechanism: `toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' })`
 * with an UNDEFINED locale resolves to the device locale + its 24-hour-clock
 * setting on Hermes — the same convention the app already uses for chat
 * timestamps (`MessageBubble`, `ChatStatusLine`). The `locale` param exists ONLY
 * so tests can pin a clock ("en-US" → 12h, "sv-SE" → 24h); production passes
 * undefined. AM/PM is uppercased for visual parity with the date line.
 * Returns null on any invalid instant (never fabricates).
 */
const formatDoorsTimeInTz = (
  iso: string,
  tz: string,
  locale?: string,
): string | null => {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return null;
    // Detect the device's 12h/24h preference from the resolved format. 24h →
    // zero-padded "HH:MM" ("13:00", "04:00"); 12h → "H:MM AM/PM" ("1:00 PM").
    const is24h =
      new Intl.DateTimeFormat(locale, { hour: "numeric" })
        .resolvedOptions().hour12 === false;
    return d
      .toLocaleTimeString(locale, {
        hour: is24h ? "2-digit" : "numeric",
        minute: "2-digit",
        timeZone: tz,
      })
      .replace(/\bam\b/gi, "AM")
      .replace(/\bpm\b/gi, "PM");
  } catch {
    return null;
  }
};

/**
 * ORCH-1157 [rsvp-public-redesign] Issue 4 — consumer doors-open / doors-close
 * labels for the RSVP detail. Seth-locked: reuse the existing start_at + end_at
 * (masterDateUtc / masterEndAtUtc), NO new field/schema. "Doors open" = start,
 * "Doors close" = end, formatted in the event timezone.
 *
 * ORCH-1157 Round-7: the time itself is now device-locale-aware (12h → "1:00 PM",
 * 24h → "13:00") via `formatDoorsTimeInTz` and always carries minutes — replacing
 * the bare-hour en-GB output ("13") the date-line helper produced. REAL-DATA-ONLY:
 * `close` is null when masterEndAtUtc is absent (no fabricated close — rule 9);
 * `open` is null when there is no valid start instant.
 *
 * @param locale test-only clock override ("en-US" 12h / "sv-SE" 24h); production
 *   passes undefined → device locale + device 24-hour-clock setting.
 */
export const formatEventDoorsTimes = (
  fields: ConsumerEventTimeFields,
  locale?: string,
): { open: string | null; close: string | null } => {
  const tz = fields.timezone && fields.timezone.length > 0
    ? fields.timezone
    : "UTC";
  let open: string | null = null;
  let close: string | null = null;
  if (isValidIso(fields.masterDateUtc)) {
    open = formatDoorsTimeInTz(fields.masterDateUtc as string, tz, locale);
  }
  if (isValidIso(fields.masterEndAtUtc)) {
    close = formatDoorsTimeInTz(fields.masterEndAtUtc as string, tz, locale);
  }
  return { open, close };
};

/** One canonical consumer occurrence label; invalid truth stays absent. */
export const formatOccurrenceLine = (
  occurrence: ConsumerOccurrenceDateLike,
  fallbackTimezone: string,
): string | null => {
  if (!isValidIso(occurrence.startAt)) return null;
  const timezone = fallbackTimezone.length > 0 ? fallbackTimezone : "UTC";
  try {
    const startDate = formatShortDateInTz(occurrence.startAt, timezone);
    const startTime = formatTimeInTz(occurrence.startAt, timezone);
    if (startTime.length === 0) return startDate;
    if (!isValidIso(occurrence.endAt)) return `${startDate} · ${startTime}`;
    const endTime = formatTimeInTz(occurrence.endAt, timezone);
    if (endTime.length === 0) return `${startDate} · ${startTime}`;
    if (
      calendarDayInTz(occurrence.startAt, timezone) ===
      calendarDayInTz(occurrence.endAt, timezone)
    ) {
      return `${startDate} · ${startTime} – ${endTime}`;
    }
    return `${startDate} · ${startTime} – ${formatShortDateInTz(
      occurrence.endAt,
      timezone,
    )} · ${endTime}`;
  } catch {
    return null;
  }
};

/** Multi-day summary used beneath the master occurrence line. */
export const formatOccurrenceSummary = (
  allOccurrences: readonly ConsumerOccurrenceDateLike[],
  fallbackTimezone: string,
): string | null => {
  // issue #3281 — a cancelled date is not one of the event's dates on offer
  // (parity with Host web's formatOccurrenceSummary).
  const occurrences = allOccurrences.filter((o) => o.cancelled !== true);
  if (occurrences.length < 2 || !isValidIso(occurrences[0]?.startAt)) return null;
  const timezone = fallbackTimezone.length > 0 ? fallbackTimezone : "UTC";
  try {
    return `${occurrences.length} dates · first ${formatShortDateInTz(
      occurrences[0].startAt,
      timezone,
    )}`;
  } catch {
    return null;
  }
};
