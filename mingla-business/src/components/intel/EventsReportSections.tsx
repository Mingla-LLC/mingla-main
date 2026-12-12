import React from "react";
import { StyleSheet, Text, View } from "react-native";

import {
  radius,
  space,
  type,
  color,
} from "../../constants/designSystem";
import type {
  TurnoutFreePlan,
  TurnoutPaidPlan,
  TurnoutReport,
} from "../../types/growthTools";
import { IntelBandStat } from "./IntelBandStat";
import {
  formatTurnoutCount,
  formatTurnoutDate,
  formatTurnoutMoney,
  humanizeTurnoutCopy,
  repairCappedTurnoutCopy,
  TURNOUT_FIX_COPY_CAPS,
  turnoutReportCurrency,
} from "../../utils/turnoutDisplayCopy";

const safePromoCopy = (value: string): string =>
  // Issue #1008 positioning rail: display transform only. Engine truth stays
  // untouched; Mingla describes the instrument as promo spend, never "ads".
  value.replace(/\bad spend\b/gi, "promo spend").replace(/\bads?\b/gi, "promo");

// Saved reports can carry fix copy cut mid-word at the engine's old caps.
const fixCopy = (value: string | undefined, cap: number): string | undefined =>
  value === undefined ? undefined : repairCappedTurnoutCopy(value, cap);

const Row: React.FC<{ title: string; body?: string }> = ({ title, body }) => (
  <View style={styles.row}>
    <Text style={styles.rowTitle}>{title}</Text>
    {body !== undefined && body.length > 0 ? (
      <Text style={styles.rowBody}>{body}</Text>
    ) : null}
  </View>
);

const Section: React.FC<{ title: string; children: React.ReactNode }> = ({
  title,
  children,
}) => (
  <View style={styles.section}>
    <Text style={styles.sectionTitle}>{title}</Text>
    {children}
  </View>
);

// #3342 — counts are grouped ("1,290"); money goes through `money` below.
const number = (value?: number): string => formatTurnoutCount(value);

const isPaidPlan = (
  plan: TurnoutFreePlan | TurnoutPaidPlan,
): plan is TurnoutPaidPlan =>
  plan.kind === "paid_optimized" || "recommended_budget" in plan;

export const EventsReportSections: React.FC<{ report: TurnoutReport }> = ({
  report,
}) => {
  const forecast = report.forecast;
  const plan = report.plan;
  // #3342 — the report's own currency formats every amount ("₦362,083"), and
  // engine / AI copy gets the same money + "Tue 13 Oct" date treatment.
  const currency = turnoutReportCurrency(report);
  const money = (value?: number): string => formatTurnoutMoney(value, currency);
  const copy = (value?: string): string | undefined =>
    value === undefined ? undefined : humanizeTurnoutCopy(value, currency);
  // #4856 SC-10 — a free offering's report never shows money rows.
  const free = report.event?.ticket_price === 0;
  const unitWord =
    forecast?.unit === "signups"
      ? "sign-ups"
      : forecast?.unit === "guests_per_session"
        ? "guests per session"
        : "tickets";
  const outlookCopy =
    forecast?.capacity_outlook === "likely_full"
      ? "Likely to fill up"
      : forecast?.capacity_outlook === "room_to_spare"
        ? "Room to spare"
        : forecast?.capacity_outlook === "could_get_close"
          ? "Could get close to full"
          : null;
  const generatedOn =
    report.meta?.generated_at !== undefined
      ? formatTurnoutDate(report.meta.generated_at)
      : null;
  return (
    <View style={styles.root} testID="turnout-full-report">
      {forecast != null &&
      typeof forecast.total_low === "number" &&
      typeof forecast.total_high === "number" &&
      typeof forecast.capacity === "number" ? (
        <Section title="Forecast">
          <IntelBandStat
            low={forecast.total_low}
            high={forecast.total_high}
            capacity={forecast.capacity}
            benchmark={report.meta?.research_source === "fallback"}
          />
          <Row
            title={`Confidence: ${forecast.confidence ?? "modeled"}`}
            body={copy(forecast.headline_read)}
          />
          {outlookCopy !== null ? <Row title={outlookCopy} body={forecast.why} /> : null}
        </Section>
      ) : forecast != null &&
        typeof forecast.expected_low === "number" &&
        typeof forecast.expected_high === "number" ? (
        // #4856 — open-ended: Ari's expected range in the offering's own unit.
        <Section title="Forecast">
          <Row
            title={`Ari expects about ${number(forecast.expected_low)}–${number(forecast.expected_high)} ${unitWord}`}
            body={forecast.why}
          />
          <Row
            title={`Confidence: ${forecast.confidence ?? "low"}${forecast.confidence === "low" ? " · early read" : ""}`}
            body={copy(forecast.headline_read)}
          />
          <Row
            title={forecast.confidence === "low" ? "EARLY READ" : "MODELED"}
            body={
              forecast.confidence === "low"
                ? "Early read from similar events and market research — not much to go on yet, not a promise."
                : "Modeled from your own past offerings — not a promise."
            }
          />
        </Section>
      ) : report.forecast_status === "insufficient_data" ? (
        <Section title="Forecast">
          <Row
            title="Not enough to go on yet"
            body="Ari learns from your first few offerings. Competing events, timing and fixes are below."
          />
        </Section>
      ) : null}

      {Array.isArray(report.factors) && report.factors.length > 0 ? (
        <Section title="What is shaping turnout">
          {report.factors.slice(0, 8).map((factor, index) => (
            <Row
              key={`${factor.key ?? factor.label ?? "factor"}:${index}`}
              title={copy(factor.label) ?? "Signal"}
              body={copy(factor.detail)}
            />
          ))}
        </Section>
      ) : null}

      {Array.isArray(report.competitors) && report.competitors.length > 0 ? (
        <Section title="Competing events">
          {report.competitors.slice(0, 5).map((item, index) => (
            <Row
              key={`${item.name ?? "event"}-${index}`}
              title={item.name ?? "Nearby event"}
              body={copy(
                [item.platform, item.date_note, item.scale_note]
                  .filter(Boolean)
                  .join(" · "),
              )}
            />
          ))}
        </Section>
      ) : null}

      {Array.isArray(report.comparables) && report.comparables.length > 0 ? (
        <Section title="Comparable events">
          {report.comparables.slice(0, 4).map((item, index) => (
            <Row
              key={`${item.name ?? "comparable"}-${index}`}
              title={
                [item.name, item.city].filter(Boolean).join(" · ") ||
                "Comparable"
              }
              body={copy(
                [item.turnout_note, item.source_note]
                  .filter(Boolean)
                  .join(" · "),
              )}
            />
          ))}
        </Section>
      ) : null}

      {report.weather !== null && report.weather !== undefined ? (
        <Section
          title={
            report.weather.kind === "forecast"
              ? "Weather forecast"
              : "Seasonal weather"
          }
        >
          <Row
            title={copy(report.weather.summary) ?? "Weather signal"}
            body={copy(report.weather.impact)}
          />
        </Section>
      ) : null}

      {plan !== undefined ? (
        <Section title="Promo budget plan">
          {isPaidPlan(plan) ? (
            <>
              <Row
                title={`Recommended promo budget: ${money(plan.recommended_budget)}`}
                body={
                  plan.read !== undefined
                    ? copy(safePromoCopy(plan.read))
                    : undefined
                }
              />
              {(plan.scenarios ?? []).map((scenario, index) => (
                <Row
                  key={`${scenario.label ?? "scenario"}-${index}`}
                  title={`${scenario.label ?? "Scenario"}${scenario.recommended ? " · Recommended" : ""}`}
                  body={
                    free
                      ? `${number(scenario.total_attendees)} attendees · ${number(scenario.pct_capacity)}% capacity`
                      : `Budget ${money(scenario.budget)} · ${number(scenario.total_attendees)} attendees · ${number(scenario.pct_capacity)}% capacity · Revenue ${money(scenario.revenue)} · Profit ${money(scenario.profit)} · ROAS ${number(scenario.roas)}`
                  }
                />
              ))}
            </>
          ) : (
            <Row
              title={`What a ${money(plan.budget)} promo budget buys`}
              body={`${number(plan.clicks_low)}–${number(plan.clicks_high)} clicks · ${number(plan.attendees_low)}–${number(plan.attendees_high)} attendees${plan.read !== undefined ? ` · ${copy(safePromoCopy(plan.read))}` : ""}`}
            />
          )}
        </Section>
      ) : null}

      {Array.isArray(report.fixes) && report.fixes.length > 0 ? (
        <Section title="Ways to improve the forecast">
          {report.fixes.slice(0, 5).map((fix, index) => (
            <Row
              key={`${fix.title ?? "fix"}-${index}`}
              title={
                copy(
                  [
                    fixCopy(fix.title, TURNOUT_FIX_COPY_CAPS.title),
                    fixCopy(fix.lift_note, TURNOUT_FIX_COPY_CAPS.lift_note),
                  ]
                    .filter(Boolean)
                    .join(" · "),
                ) || "Recommendation"
              }
              body={copy(
                [
                  fixCopy(fix.why, TURNOUT_FIX_COPY_CAPS.why),
                  fixCopy(fix.change, TURNOUT_FIX_COPY_CAPS.change),
                  fix.effort,
                ]
                  .filter(Boolean)
                  .join(" · "),
              )}
            />
          ))}
        </Section>
      ) : null}

      {report.listing_preview !== undefined ? (
        <Section title="Listing-copy suggestion">
          <Row
            title={report.listing_preview.title ?? "Suggested listing"}
            body={[
              report.listing_preview.tagline,
              report.listing_preview.why_go,
              report.listing_preview.best_for,
              ...(report.listing_preview.vibe_tags ?? []),
            ]
              .filter(Boolean)
              .join(" · ")}
          />
        </Section>
      ) : null}

      {typeof report.narrative === "string" && report.narrative.length > 0 ? (
        <Section title="AI read">
          <Text style={styles.narrative}>{copy(report.narrative)}</Text>
        </Section>
      ) : null}

      <Text style={styles.footer}>
        Modeled guidance — not a promise
        {generatedOn !== null ? ` · Generated ${generatedOn}` : ""}
      </Text>
    </View>
  );
};

const styles = StyleSheet.create({
  root: { gap: space[6], paddingBottom: space[7] },
  section: { gap: space[2] },
  sectionTitle: { ...type.h1, color: color.text1 },
  row: {
    padding: space[4],
    borderRadius: radius.md,
    backgroundColor: color.fill.inset,
    borderWidth: 1,
    borderColor: color.line,
  },
  rowTitle: { ...type.small, color: color.text1, fontWeight: "700" },
  rowBody: { ...type.caption, color: color.text2, marginTop: 4 },
  narrative: { ...type.small, color: color.text2 },
  footer: { ...type.caption, color: color.accent, textAlign: "center" },
});
