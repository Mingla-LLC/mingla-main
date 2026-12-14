/**
 * #4523 — props of the three Host calendar fields, in one type-only leaf.
 *
 * The field owners (`DateField`, `HostCalendarFields`, `HostDateRangeField`)
 * load `HostCalendarBody` through `lazyHostField`, and the body needs these
 * props. Declaring them (and `HostFieldBase`) here keeps every edge one-way
 * (no require cycle) and costs no bundle bytes: this module holds types only,
 * so Metro emits nothing for it.
 */

import type { CalendarTokens } from "@mingla/calendar/types";

/** What every lazily loaded Host field shares (see `lazyHostField`). */
export interface HostFieldBase {
  label: string;
  placeholder?: string;
  disabled?: boolean;
  hasError?: boolean;
  testID?: string;
}

export interface DateFieldProps {
  /** Visible label rendered above the control. */
  label: string;
  /** `YYYY-MM-DD`, or `""` for unset. Never a Date. */
  value: string;
  /** Fires with `YYYY-MM-DD` (or `""` when cleared on web). */
  onChangeValue: (value: string) => void;
  /** Required — this replaces a labelled input. */
  accessibilityLabel: string;
  /** Optional inclusive lower bound, `YYYY-MM-DD`. */
  min?: string;
  /** Optional inclusive upper bound, `YYYY-MM-DD`. */
  max?: string;
  /** Placeholder shown when `value` is `""`. */
  placeholder?: string;
  disabled?: boolean;
  hasError?: boolean;
  testID?: string;
  /**
   * IANA zone the date is in (brand or venue zone). Drives "today" and the
   * zone line in the calendar footer.
   */
  timeZone?: string;
  /**
   * #4847 B2 — the calendar's colours for a light (paper) page, such as the
   * host's setup page. Omitted: the Host app's own tokens.
   */
  tokens?: CalendarTokens;
}

export interface HostDateTimeFieldProps extends HostFieldBase {
  /** `{ date: "YYYY-MM-DD" | "", time: "HH:mm" | "" }`. */
  value: { date: string; time: string };
  onChangeValue: (value: { date: string; time: string }) => void;
  /** Optional field: Clear commits "no value" through this. */
  onClear?: () => void;
  accessibilityLabel: string;
  min?: string;
  max?: string;
  /** Applies on the `min` day only. */
  minTime?: string;
  maxTime?: string;
  timeStepMinutes?: 5 | 15 | 30;
  timeZone?: string;
}

export interface HostDateRangeFieldProps extends HostFieldBase {
  /** `YYYY-MM-DD` both ends; "" while not chosen. */
  value: { start: string; end: string };
  onChangeValue: (value: { start: string; end: string }) => void;
  accessibilityLabel: string;
  min?: string;
  max?: string;
  timeZone?: string;
  /** A one-day range may be picked (a day trip); default false. */
  allowSameDay?: boolean;
}
