// Issue #4962 — the sections of the Email health page (pages/EmailHealthPage.jsx draws the one page header
// and these). Counts and states only: no guest is ever named. Every write needs a reason, checked here for
// length before the button lights up and again by the database.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { SectionCard, AlertCard } from "../ui/Card";
import { Button } from "../ui/Button";
import { Badge } from "../ui/Badge";
import { Skeleton } from "../ui/Skeleton";
import { formatDateTime, timeAgo } from "../../lib/formatters";
import {
  ADDRESS_USED_FOR,
  MODE_SETTINGS,
  addressRampLabel,
  auditEventText,
  brandStatus,
  currentMode,
  emailHealthErrorMessage,
  exemptFormHelp,
  graduationRows,
  isEmailLike,
  metricWords,
  modeLabel,
  pct,
  probationDetail,
  probationLabel,
  rateTone,
  reasonCounter,
  reasonOk,
  settingChangeLine,
  sortBrands,
  suppressionReasonLabel,
  tierAddress,
  tierMoveLabel,
  tierMoveTarget,
  tierReason,
  TREND_METRICS,
  trendDayLabel,
  trendMetricFor,
  trendPoints,
  trendSummary,
} from "../../lib/emailHealth";
import {
  exemptCampaignFromHold,
  getBrandEmailHealth,
  liftBrandEmailHold,
  liftEmailSuppression,
  lookupEmailSuppression,
  placeBrandEmailHold,
  promoteShadowSuppressions,
  setBrandSendingTier,
  setEmailDeliverabilitySetting,
} from "../../services/emailHealthService";

const TONE_CLASS = Object.freeze({
  ok: "text-[var(--color-text-primary)]",
  near: "text-[var(--a-stop-ink)]",
  over: "text-[var(--color-error-700)] font-semibold",
});

function StatusChip({ status }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5" data-status-chip={status.id}>
      <Badge variant={status.variant} dot>{status.label}</Badge>
      {status.daysLeft !== null ? <span className="text-xs text-[var(--color-text-tertiary)]">{status.daysLeft} {status.daysLeft === 1 ? "day" : "days"} left</span> : null}
      {status.would ? <Badge variant="outline" className="border-dashed">{status.would}</Badge> : null}
    </span>
  );
}

// A reason box with its live character counter. The button beside it stays off until the reason is long
// enough; the counter is aria-live so the count is read out as it changes.
function ReasonField({ id, kind, value, onChange, label = "Why?", help }) {
  return (
    <div className="grid gap-1">
      <label htmlFor={id} className="text-sm font-medium text-[var(--color-text-primary)]">{label}</label>
      {help ? <p className="text-xs text-[var(--color-text-tertiary)]">{help}</p> : null}
      <textarea
        id={id}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        rows={2}
        className="w-full rounded-lg border border-[var(--gray-300)] bg-[var(--color-background-primary)] px-3 py-2 text-sm text-[var(--color-text-primary)] outline-none focus:border-[var(--color-brand-500)]"
      />
      <p className="text-xs text-[var(--color-text-tertiary)]" aria-live="polite" data-reason-counter={kind}>{reasonCounter(kind, value)}</p>
    </div>
  );
}

function ActionNote({ result }) {
  if (!result) return null;
  return (
    <p role="status" className={`text-sm ${result.ok ? "text-[var(--color-success-700)]" : "text-[var(--color-error-700)]"}`}>
      {result.message}
    </p>
  );
}

// ── Today and sending addresses ──────────────────────────────────────────────

export function TodayCard({ overview }) {
  const providers = Array.isArray(overview?.providers) ? overview.providers : [];
  return (
    <SectionCard title="Today on campaigns.usemingla.com" subtitle="allowance per mailbox company, resets 00:00 UTC">
      {providers.length === 0 ? <p className="text-sm text-[var(--color-text-secondary)]">No allowance numbers yet.</p> : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          {providers.map((p) => (
            <div key={p.provider} className="rounded-xl border border-[var(--a-line)] p-3" data-provider={p.provider}>
              <p className="text-sm font-semibold capitalize text-[var(--color-text-primary)]">{p.provider}</p>
              <p className="text-sm tabular-nums text-[var(--color-text-primary)]">{Number(p.used_today || 0).toLocaleString()} of {Number(p.daily_allowance || 0).toLocaleString()} · {Number(p.waiting || 0).toLocaleString()} waiting</p>
              <p className="text-xs text-[var(--color-text-tertiary)]">
                {Number(p.backoff_factor) < 1 ? `Back-off ×${p.backoff_factor}${p.backoff_reason ? ` · ${String(p.backoff_reason).replaceAll("_", " ")}` : ""}` : "Back-off: none"}
              </p>
            </div>
          ))}
        </div>
      )}
    </SectionCard>
  );
}

export function AddressesCard({ overview }) {
  const rows = Array.isArray(overview?.sending_addresses) ? overview.sending_addresses : [];
  const config = overview?.config || {};
  return (
    <SectionCard
      title="Sending addresses"
      subtitle="today and the last 7 days · new addresses grow step by step"
      badge={<Badge variant="outline">{modeLabel(config.sending_tiers_mode)}</Badge>}
    >
      <div className="overflow-x-auto">
        <table className="min-w-[760px] w-full text-left text-sm" data-addresses-table>
          <thead>
            <tr className="text-xs uppercase tracking-wide text-[var(--color-text-tertiary)]">
              <th className="py-2 pr-3 font-semibold">Address</th><th className="py-2 pr-3 font-semibold">Used for</th>
              <th className="py-2 pr-3 font-semibold">Today vs ramp</th><th className="py-2 pr-3 font-semibold">Bounce</th>
              <th className="py-2 pr-3 font-semibold">Unsub</th><th className="py-2 font-semibold">Brands</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const sent7 = Number(row.sent_7d) || 0;
              return (
                <tr key={row.domain} className="border-t border-[var(--a-line)]" data-address={row.domain}>
                  <td className="py-2 pr-3 font-mono text-xs">{row.domain}</td>
                  <td className="py-2 pr-3">{ADDRESS_USED_FOR[row.domain] || "—"}</td>
                  <td className="py-2 pr-3 tabular-nums">{addressRampLabel(row)}</td>
                  <td className="py-2 pr-3 tabular-nums">{sent7 > 0 ? pct(Number(row.bounced_7d) / sent7) : "—"}</td>
                  <td className="py-2 pr-3 tabular-nums">{sent7 > 0 ? pct(Number(row.unsubscribed_7d) / sent7) : "—"}</td>
                  <td className="py-2 tabular-nums">{row.brands_on_tier ?? "—"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </SectionCard>
  );
}

// ── Brands ───────────────────────────────────────────────────────────────────

export function BrandsCard({ overview, lines, selectedId, onSelect }) {
  const rows = useMemo(() => sortBrands(overview?.brands), [overview]);
  const [nowMs] = useState(() => Date.now());
  return (
    <SectionCard
      title="Brands, last 7 days"
      subtitle={`worst first · lines: bounce ${pct(lines.bounce.warn, 0)} / ${pct(lines.bounce.hold, 0)}, spam ${pct(lines.complaint.warn, 2)} / ${pct(lines.complaint.hold, 2)}, unsub ${pct(lines.unsubscribe.warn)} / ${pct(lines.unsubscribe.hold)}, fatigue ${pct(lines.fatigue.warn, 0)} / ${pct(lines.fatigue.hold, 0)}`}
      noPadding
    >
      {rows.length === 0 ? <p className="p-5 text-sm text-[var(--color-text-secondary)]">No brand has sent email yet.</p> : (
        <div className="overflow-x-auto">
          <table className="min-w-[860px] w-full text-left text-sm" data-brands-table>
            <thead>
              <tr className="text-xs uppercase tracking-wide text-[var(--color-text-tertiary)]">
                <th className="px-5 py-2 font-semibold">Brand</th><th className="py-2 pr-3 font-semibold">Status</th>
                <th className="py-2 pr-3 font-semibold">Sends from</th><th className="py-2 pr-3 font-semibold">Sent</th>
                <th className="py-2 pr-3 font-semibold">Bounce</th><th className="py-2 pr-3 font-semibold">Spam (Yahoo, MS)</th>
                <th className="py-2 pr-3 font-semibold">Unsub</th><th className="py-2 pr-3 font-semibold">Fatigue</th>
                <th className="py-2 pr-5 font-semibold">Waiting</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const status = brandStatus(row, nowMs);
                const selected = selectedId === row.brand_id;
                return (
                  <tr key={row.brand_id} className={`border-t border-[var(--a-line)] ${selected ? "bg-[var(--a-soft)]" : ""}`} data-brand-row={row.brand_id}>
                    <td className="px-5 py-2 font-medium">
                      <button type="button" onClick={() => onSelect(row.brand_id)} aria-pressed={selected} className="text-left hover:underline">{row.brand_name}</button>
                    </td>
                    <td className="py-2 pr-3"><StatusChip status={status} /></td>
                    <td className="py-2 pr-3 text-xs">{row.tier ? `${row.tier}.` : "—"}{row.tier_reason ? <span className="text-[var(--color-text-tertiary)]"> {tierReason(row.tier_reason).label.toLowerCase()}</span> : null}</td>
                    <td className="py-2 pr-3 tabular-nums">{Number(row.sent || 0).toLocaleString()}</td>
                    <td className={`py-2 pr-3 tabular-nums ${TONE_CLASS[rateTone(row.bounce_rate, lines.bounce.warn, lines.bounce.hold)]}`}>{pct(row.bounce_rate)}</td>
                    <td className={`py-2 pr-3 tabular-nums ${TONE_CLASS[rateTone(row.complaint_rate, lines.complaint.warn, lines.complaint.hold)]}`}>{pct(row.complaint_rate, 2)}</td>
                    <td className={`py-2 pr-3 tabular-nums ${TONE_CLASS[rateTone(row.unsubscribe_rate, lines.unsubscribe.warn, lines.unsubscribe.hold)]}`}>{pct(row.unsubscribe_rate)}</td>
                    <td className={`py-2 pr-3 tabular-nums ${TONE_CLASS[rateTone(row.fatigue_rate, lines.fatigue.warn, lines.fatigue.hold)]}`}>{pct(row.fatigue_rate)}</td>
                    <td className="py-2 pr-5 tabular-nums">{Number(row.campaigns_waiting) > 0 ? `${row.campaigns_waiting} ${Number(row.campaigns_waiting) === 1 ? "campaign" : "campaigns"}` : "0"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="px-5 py-3 text-xs text-[var(--color-text-tertiary)]">A dashed chip is what the rules would do in Shadow mode; the host sees nothing yet. Rates under their minimum evidence show "—".</p>
    </SectionCard>
  );
}

// ── One brand ────────────────────────────────────────────────────────────────

function useAction() {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const run = useCallback(async (fn, okMessage) => {
    setBusy(true);
    setResult(null);
    try {
      await fn();
      setResult({ ok: true, message: okMessage });
      return true;
    } catch (error) {
      setResult({ ok: false, message: emailHealthErrorMessage(error) });
      return false;
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, result, run, clear: () => setResult(null) };
}

// The 7-day trend for one rate, with the warn and hold lines (design: brand detail). The text label
// says the crossing days, so the chart is never the only place the answer lives.
export function TrendChart({ trend, lines, initialMetric }) {
  const [metricId, setMetricId] = useState(initialMetric);
  const metric = TREND_METRICS.find((m) => m.id === metricId) || TREND_METRICS[0];
  const line = lines[metric.id] || { warn: null, hold: null };
  const points = trendPoints(trend, metric.id);
  const summary = trendSummary(points, line, metric.label);
  if (points.length === 0) return null;
  const finite = (v) => v !== null && v !== undefined && Number.isFinite(Number(v));
  const top = Math.max(finite(line.hold) ? Number(line.hold) * 1.25 : 0, ...points.map((p) => p.rate || 0), 0.0001) * 1.1;
  const y = (rate) => 118 - (rate / top) * 108;
  const x = (i) => 40 + i * (360 / Math.max(points.length - 1, 1));
  const drawn = points.map((p, i) => ({ ...p, x: x(i), y: p.rate === null ? null : y(p.rate) }));
  const path = drawn.filter((p) => p.y !== null).map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
  return (
    <div className="grid gap-2" data-trend={metric.id}>
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-sm font-semibold">7-day trend · {metric.label.toLowerCase()} rate per day</p>
        <div className="flex flex-wrap gap-1" role="group" aria-label="Rate shown">
          {TREND_METRICS.map((m) => (
            <Button key={m.id} size="sm" variant={m.id === metric.id ? "secondary" : "ghost"} aria-pressed={m.id === metric.id}
              onClick={() => setMetricId(m.id)}>{m.label}</Button>
          ))}
        </div>
      </div>
      <svg viewBox="0 0 420 140" width="100%" role="img" aria-label={summary} className="block max-w-[520px]" data-trend-chart>
        {finite(line.warn) && Number(line.warn) <= top ? (
          <g>
            <line x1="30" x2="410" y1={y(Number(line.warn))} y2={y(Number(line.warn))} style={{ stroke: "var(--a-stop-ink)" }} strokeDasharray="4 4" />
            <text x="34" y={y(Number(line.warn)) - 4} fontSize="10" style={{ fill: "var(--a-stop-ink)" }}>warn {pct(line.warn, metric.digits)}</text>
          </g>
        ) : null}
        {finite(line.hold) && Number(line.hold) <= top ? (
          <g>
            <line x1="30" x2="410" y1={y(Number(line.hold))} y2={y(Number(line.hold))} style={{ stroke: "var(--a-err-ink)" }} strokeDasharray="4 4" />
            <text x="34" y={y(Number(line.hold)) - 4} fontSize="10" style={{ fill: "var(--a-err-ink)" }}>hold {pct(line.hold, metric.digits)}</text>
          </g>
        ) : null}
        {path.length > 0 ? <polyline fill="none" strokeWidth="2.5" strokeLinejoin="round" style={{ stroke: "var(--a-text)" }} points={path} /> : null}
        <g style={{ fill: "var(--a-text)" }}>
          {drawn.filter((p) => p.y !== null).map((p) => <circle key={p.day} cx={p.x} cy={p.y} r="3"><title>{`${trendDayLabel(p.day)}: ${pct(p.rate, metric.digits)} of ${p.sent.toLocaleString()} sent`}</title></circle>)}
        </g>
        <g fontSize="10" style={{ fill: "var(--a-muted)" }} textAnchor="middle">
          {drawn.map((p, i) => <text key={p.day} x={p.x} y="134">{i === 0 ? trendDayLabel(p.day) : trendDayLabel(p.day).replace(/^[A-Za-z]+ /, "")}</text>)}
        </g>
      </svg>
      <p className="text-xs text-[var(--color-text-tertiary)]" data-trend-summary>{summary}. Days with no sends have no point.</p>
    </div>
  );
}

// #4972 (L): `version` changes on every page load (the Refresh button, a write anywhere on the page),
// and the detail reads its brand again then, so a campaign held since it opened shows without a reload.
export function BrandDetail({ brandId, row, lines, probationRules, version = 0, onChanged }) {
  const [openedAt] = useState(() => Date.now());
  const [detail, setDetail] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const next = await getBrandEmailHealth(brandId);
      if (mounted.current) setDetail(next);
    } catch (err) {
      if (mounted.current) setError(emailHealthErrorMessage(err));
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, [brandId]);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- load on open and on every page load
  useEffect(() => { load(); }, [load, version]);

  // The page reload bumps `version`, which reads this brand again (one read, not two).
  const afterWrite = useCallback(async () => { await onChanged(); }, [onChanged]);

  const [liftReason, setLiftReason] = useState("");
  const [probation, setProbation] = useState(true);
  const lift = useAction();
  const [holdReason, setHoldReason] = useState("");
  const hold = useAction();
  const [tierReasonText, setTierReasonText] = useState("");
  const tier = useAction();
  const [exemptFor, setExemptFor] = useState(null);
  const [exemptReason, setExemptReason] = useState("");
  const exempt = useAction();

  if (loading && !detail) return <Skeleton className="h-48 w-full" />;
  if (error && !detail) {
    return <AlertCard variant="error" title="Couldn't load this brand" action={<Button variant="secondary" size="sm" onClick={load}>Retry</Button>}>{error}</AlertCard>;
  }
  const rep = detail?.reputation || {};
  const status = brandStatus({ ...row, ...rep }, openedAt);
  const held = rep.state === "held";
  const metrics = detail?.metrics_now || {};
  const campaigns = Array.isArray(detail?.campaigns) ? detail.campaigns : [];
  const events = Array.isArray(detail?.events) ? detail.events : [];
  const tierRow = detail?.tier || null;
  const tierWords = tierReason(tierRow?.reason);
  const progressRows = tierRow && (tierRow.reason === "new_brand" || tierRow.reason === "probation_extended") ? graduationRows(detail?.graduation) : [];
  const tierEvents = Array.isArray(detail?.tier_events) ? detail.tier_events : [];
  const campaignNames = Object.fromEntries(campaigns.map((c) => [c.campaign_id, c.name]));

  const rateRows = [
    { id: "unsubscribe", label: "Unsubscribe", rate: metrics.unsubscribe_rate, line: lines.unsubscribe, digits: 1 },
    { id: "fatigue", label: "Fatigue", rate: metrics.fatigue_rate, line: lines.fatigue, digits: 1 },
    { id: "bounce", label: "Bounce", rate: metrics.bounce_rate, line: lines.bounce, digits: 1 },
    { id: "spam", label: "Spam", rate: metrics.complaint_rate, line: lines.complaint, digits: 2 },
  ];

  return (
    <SectionCard
      title={detail?.brand_name || row?.brand_name || "Brand"}
      badge={<StatusChip status={status} />}
      subtitle={held && rep.held_at ? `since ${formatDateTime(rep.held_at)} · tripped by ${metricWords(rep.trigger_metric)}` : null}
    >
      <div className="grid gap-6" data-brand-detail={brandId}>
        {/* Sends from */}
        {tierRow ? (
          <div className="grid gap-2" data-sends-from>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm text-[var(--color-text-secondary)]">Sends from:</span>
              <span className="font-mono text-sm">{tierAddress(tierRow.tier)}</span>
              <Badge variant={tierWords.variant}>{tierWords.label}</Badge>
            </div>
            <p className="text-xs text-[var(--color-text-tertiary)]">{tierWords.why}</p>
            {progressRows.length > 0 ? (
              <div className="grid gap-1 sm:grid-cols-3" data-graduation>
                {progressRows.map((g) => (
                  <div key={g.id} className="flex items-center justify-between rounded-lg border border-[var(--a-line)] px-3 py-1.5 text-sm">
                    <span className={g.met ? "" : "text-[var(--color-text-secondary)]"}>{g.label}</span>
                    <span className="tabular-nums font-medium">{g.value}</span>
                  </div>
                ))}
              </div>
            ) : null}
            <div className="grid gap-2 rounded-xl border border-[var(--a-line)] p-3">
              <p className="text-sm font-medium">Move by hand</p>
              <ReasonField id={`tier-reason-${brandId}`} kind="moveTier" value={tierReasonText} onChange={setTierReasonText}
                help="Staff only, saved to history. The health check stops moving this brand until you hand it back." />
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" variant="secondary" disabled={tier.busy || !reasonOk("moveTier", tierReasonText)}
                  onClick={async () => { if (await tier.run(() => setBrandSendingTier(brandId, tierMoveTarget(tierRow.tier), tierReasonText.trim()), "Sending address moved.")) { setTierReasonText(""); afterWrite(); } }}>
                  {tierMoveLabel(tierRow.tier)}
                </Button>
                {tierRow.reason === "staff" ? (
                  <Button size="sm" variant="ghost" disabled={tier.busy || !reasonOk("moveTier", tierReasonText)}
                    onClick={async () => { if (await tier.run(() => setBrandSendingTier(brandId, null, tierReasonText.trim()), "Back to the rules.")) { setTierReasonText(""); afterWrite(); } }}>
                    Back to the rules
                  </Button>
                ) : null}
              </div>
              <ActionNote result={tier.result} />
            </div>
          </div>
        ) : null}

        {/* Rates against the lines */}
        <div className="grid gap-2" data-rates>
          <div className="grid gap-3 sm:grid-cols-4">
            {rateRows.map((r) => (
              <div key={r.id} className="rounded-xl border border-[var(--a-line)] p-3">
                <p className="text-xs uppercase tracking-wide text-[var(--color-text-tertiary)]">{r.label}</p>
                <p className={`text-xl tabular-nums ${TONE_CLASS[rateTone(r.rate, r.line.warn, r.line.hold)]}`}>{pct(r.rate, r.digits)}</p>
                <p className="text-xs text-[var(--color-text-tertiary)]">warn {pct(r.line.warn, r.digits)} · hold {pct(r.line.hold, r.digits)}</p>
              </div>
            ))}
          </div>
          <p className="text-xs text-[var(--color-text-tertiary)]">{Number(metrics.sent || 0).toLocaleString()} sent in the window. Warn and hold lines are the host rules; rates under their minimum evidence do not trip them.</p>
        </div>

        {/* 7-day trend */}
        {Array.isArray(detail?.trend) && detail.trend.length > 0 ? (
          <TrendChart key={brandId} trend={detail.trend} lines={lines} initialMetric={trendMetricFor(rep.trigger_metric)} />
        ) : null}

        {/* Recent campaigns */}
        <div className="grid gap-2" data-campaigns>
          <p className="text-sm font-semibold">Recent campaigns in window</p>
          {campaigns.length === 0 ? <p className="text-sm text-[var(--color-text-secondary)]">No email campaigns in the last 30 days.</p> : (
            <div className="overflow-x-auto">
              <table className="min-w-[640px] w-full text-left text-sm">
                <thead><tr className="text-xs uppercase tracking-wide text-[var(--color-text-tertiary)]">
                  <th className="py-1.5 pr-3 font-semibold">Campaign</th><th className="py-1.5 pr-3 font-semibold">Sent</th>
                  <th className="py-1.5 pr-3 font-semibold">Unsub</th><th className="py-1.5 pr-3 font-semibold">Bounce</th><th className="py-1.5 font-semibold" /></tr></thead>
                <tbody>
                  {campaigns.map((c) => {
                    const sent = Number(c.sent) || 0;
                    return (
                      <tr key={c.campaign_id} className="border-t border-[var(--a-line)]" data-campaign={c.campaign_id}>
                        <td className="py-1.5 pr-3">{c.name}{c.exempt ? <Badge variant="live" className="ml-2">Let go</Badge> : null}</td>
                        <td className="py-1.5 pr-3 tabular-nums">{sent.toLocaleString()}</td>
                        <td className="py-1.5 pr-3 tabular-nums">{sent > 0 ? pct(Number(c.unsubscribed) / sent) : "—"}</td>
                        <td className="py-1.5 pr-3 tabular-nums">{sent > 0 ? pct(Number(c.bounced) / sent) : "—"}</td>
                        <td className="py-1.5 text-right">
                          {held && c.held_at && !c.exempt ? (
                            <Button size="sm" variant="secondary" onClick={() => { setExemptFor(c.campaign_id); setExemptReason(""); exempt.clear(); }}>Let this one go</Button>
                          ) : null}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {exemptFor ? (
            <div className="grid gap-2 rounded-xl border border-[var(--a-line)] p-3" data-exempt-form>
              <ReasonField id={`exempt-reason-${brandId}`} kind="exemptCampaign" value={exemptReason} onChange={setExemptReason}
                help={exemptFormHelp(campaigns.find((c) => c.campaign_id === exemptFor)?.name)} />
              <div className="flex items-center gap-2">
                <Button size="sm" disabled={exempt.busy || !reasonOk("exemptCampaign", exemptReason)}
                  onClick={async () => { if (await exempt.run(() => exemptCampaignFromHold(exemptFor, exemptReason.trim()), "That campaign will go out.")) { setExemptFor(null); afterWrite(); } }}>
                  Let this one go
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setExemptFor(null)}>Cancel</Button>
              </div>
              <ActionNote result={exempt.result} />
            </div>
          ) : null}
        </div>

        {/* Lift or place a hold */}
        <div className="grid gap-2 rounded-xl border border-[var(--a-line)] p-4" data-hold-actions>
          {held ? (
            <>
              <ReasonField id={`lift-reason-${brandId}`} kind="liftHold" label="Lift hold" value={liftReason} onChange={setLiftReason}
                help="Why are you lifting it? Saved to the audit list and visible to staff only." />
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" checked={probation} onChange={(event) => setProbation(event.target.checked)} className="mt-1" />
                <span>
                  <span className="font-medium">{probationLabel(probationRules)}</span>
                  <span className="block text-xs text-[var(--color-text-tertiary)]">{probationDetail(probationRules)}</span>
                </span>
              </label>
              <div>
                <Button disabled={lift.busy || !reasonOk("liftHold", liftReason)}
                  onClick={async () => { if (await lift.run(() => liftBrandEmailHold(brandId, liftReason.trim(), probation), "Hold lifted" + (probation ? " with probation. Host notified." : ". Host notified."))) { setLiftReason(""); afterWrite(); } }}>
                  Lift hold
                </Button>
              </div>
              <p className="text-xs text-[var(--color-text-tertiary)]">Lifting emails the brand owners "Email campaigns are back on" and starts a fresh window, so old sends stop counting.</p>
              <ActionNote result={lift.result} />
            </>
          ) : (
            <>
              <ReasonField id={`hold-reason-${brandId}`} kind="placeHold" label="Place hold" value={holdReason} onChange={setHoldReason}
                help="Pauses this brand's email campaigns. Tickets, texts and push still go out." />
              <div>
                <Button variant="danger" disabled={hold.busy || !reasonOk("placeHold", holdReason)}
                  onClick={async () => { if (await hold.run(() => placeBrandEmailHold(brandId, holdReason.trim()), "Hold placed. Host notified.")) { setHoldReason(""); afterWrite(); } }}>
                  Place hold
                </Button>
              </div>
              <ActionNote result={hold.result} />
            </>
          )}
        </div>

        {/* Audit */}
        <div className="grid gap-1" data-audit>
          <p className="text-sm font-semibold">Audit</p>
          {events.length === 0 && tierEvents.length === 0 ? <p className="text-sm text-[var(--color-text-secondary)]">Nothing recorded yet.</p> : (
            <ul className="grid gap-1 text-sm">
              {[...events.map((e) => ({ at: e.at, text: auditEventText(e, campaignNames) })),
                ...tierEvents.map((e) => ({ at: e.at, text: `Sending address: ${e.from_tier || "—"} → ${e.to_tier}${e.reason ? ` · ${e.reason}` : ""}` }))]
                .sort((a, b) => new Date(b.at) - new Date(a.at)).slice(0, 30).map((e, i) => (
                  <li key={`${e.at}-${i}`} className="flex gap-3"><span className="w-36 shrink-0 text-xs text-[var(--color-text-tertiary)]">{formatDateTime(e.at)}</span><span>{e.text}</span></li>
                ))}
            </ul>
          )}
        </div>
      </div>
    </SectionCard>
  );
}

// ── Settings ─────────────────────────────────────────────────────────────────

function SettingRow({ def, settings, onSaved }) {
  const now = currentMode(settings, def.key);
  const [pick, setPick] = useState(null);
  const [reason, setReason] = useState("");
  const action = useAction();
  const target = pick && pick !== now ? pick : null;
  return (
    <div className="grid gap-2 border-t border-[var(--a-line)] py-3 first:border-t-0" data-setting={def.key}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-sm font-semibold">{def.title}</p>
          <p className="text-xs text-[var(--color-text-tertiary)]">{def.hint}</p>
        </div>
        <div role="radiogroup" aria-label={def.title} className="inline-flex overflow-hidden rounded-lg border border-[var(--a-line)]">
          {def.modes.map((mode) => {
            const active = (pick || now) === mode;
            return (
              <button key={mode} type="button" role="radio" aria-checked={active} onClick={() => { setPick(mode); action.clear(); }}
                className={`h-8 px-3 text-xs font-semibold ${active ? "bg-[var(--a-text)] text-[var(--a-panel)]" : "text-[var(--color-text-secondary)] hover:bg-[var(--a-soft)]"}`}>
                {modeLabel(mode)}
              </button>
            );
          })}
        </div>
      </div>
      {target ? (
        <div className="grid gap-2 rounded-xl border border-[var(--a-line)] p-3">
          <ReasonField id={`setting-reason-${def.key}`} kind="setting" label={`Why move ${def.title} from ${modeLabel(now)} to ${modeLabel(target)}?`} value={reason} onChange={setReason} />
          <div className="flex items-center gap-2">
            <Button size="sm" disabled={action.busy || !reasonOk("setting", reason)}
              onClick={async () => { if (await action.run(() => setEmailDeliverabilitySetting(def.key, target, reason.trim()), `${def.title} is now ${modeLabel(target)}.`)) { setPick(null); setReason(""); onSaved(); } }}>
              Save
            </Button>
            <Button size="sm" variant="ghost" onClick={() => { setPick(null); setReason(""); }}>Cancel</Button>
          </div>
        </div>
      ) : null}
      <ActionNote result={action.result} />
    </div>
  );
}

export function SettingsCard({ settings, audit, onSaved }) {
  return (
    <SectionCard title="Settings" subtitle="every change needs a reason (10+ characters) and lands in the audit list">
      {MODE_SETTINGS.map((def) => <SettingRow key={def.key} def={def} settings={settings} onSaved={onSaved} />)}
      <p className="pt-2 text-xs text-[var(--color-text-tertiary)]">Everything ships Off, then Shadow for 14 days, then On one rule at a time with Seth's go.</p>
      {Array.isArray(audit) && audit.length > 0 ? (
        <ul className="mt-3 grid gap-1 text-sm" data-settings-audit>
          {audit.slice(0, 8).map((entry, i) => (
            <li key={`${entry.changed_at}-${i}`} className="flex gap-3"><span className="w-36 shrink-0 text-xs text-[var(--color-text-tertiary)]">{formatDateTime(entry.changed_at)}</span><span>{settingChangeLine(entry)}{entry.reason ? ` · ${entry.reason}` : ""}</span></li>
          ))}
        </ul>
      ) : null}
    </SectionCard>
  );
}

// ── Suppressions ─────────────────────────────────────────────────────────────

export function SuppressionsCard({ suppressionMode, byReason, onChanged }) {
  const [email, setEmail] = useState("");
  const [rows, setRows] = useState(null);
  const lookup = useAction();
  const [liftId, setLiftId] = useState(null);
  const [liftReason, setLiftReason] = useState("");
  const lift = useAction();
  const [promoteReason, setPromoteReason] = useState("");
  const promote = useAction();
  const shadowCount = Object.entries(byReason || {}).filter(([k]) => k.endsWith(":shadow")).reduce((n, [, v]) => n + Number(v || 0), 0);

  const find = async () => {
    await lookup.run(async () => { setRows(await lookupEmailSuppression(email.trim())); }, "");
  };
  return (
    <SectionCard title="Suppressions" subtitle="addresses Mingla no longer emails · staff only">
      <div className="grid gap-4">
        <div className="grid gap-2">
          <label htmlFor="suppression-email" className="text-sm font-medium">Look up an address</label>
          <div className="flex flex-wrap items-center gap-2">
            <input id="suppression-email" type="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="name@example.com"
              className="h-9 min-w-0 flex-1 rounded-lg border border-[var(--gray-300)] bg-[var(--color-background-primary)] px-3 text-sm outline-none focus:border-[var(--color-brand-500)]" />
            <Button size="sm" variant="secondary" disabled={lookup.busy || !isEmailLike(email)} onClick={find}>Look up</Button>
          </div>
          {lookup.result && !lookup.result.ok ? <ActionNote result={lookup.result} /> : null}
        </div>
        {rows ? (
          rows.length === 0 ? <p className="text-sm text-[var(--color-text-secondary)]" data-suppression-empty>No block on that address.</p> : (
            <ul className="grid gap-2" data-suppression-rows>
              {rows.map((s) => (
                <li key={s.id} className="grid gap-2 rounded-xl border border-[var(--a-line)] p-3">
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <span className="font-medium">{suppressionReasonLabel(s.reason)}</span>
                    <Badge variant={s.active ? "stop" : "draft"}>{s.active ? (s.mode_at_write === "shadow" ? "Active (shadow)" : "Active") : "Lifted"}</Badge>
                    <span className="text-xs text-[var(--color-text-tertiary)]">{formatDateTime(s.created_at)}{s.source_brand_name ? ` · from ${s.source_brand_name}` : ""}</span>
                  </div>
                  {s.lifted_at ? <p className="text-xs text-[var(--color-text-tertiary)]">Lifted {timeAgo(s.lifted_at)}{s.lift_reason ? ` · ${s.lift_reason}` : ""}</p> : null}
                  {s.active ? (
                    liftId === s.id ? (
                      <div className="grid gap-2">
                        <ReasonField id={`lift-supp-${s.id}`} kind="liftSuppression" value={liftReason} onChange={setLiftReason} />
                        <div className="flex items-center gap-2">
                          <Button size="sm" disabled={lift.busy || !reasonOk("liftSuppression", liftReason)}
                            onClick={async () => { if (await lift.run(async () => { await liftEmailSuppression(s.id, liftReason.trim()); setRows(await lookupEmailSuppression(email.trim())); }, "Block lifted.")) { setLiftId(null); setLiftReason(""); onChanged(); } }}>
                            Lift this block
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => setLiftId(null)}>Cancel</Button>
                        </div>
                      </div>
                    ) : <div><Button size="sm" variant="secondary" onClick={() => { setLiftId(s.id); setLiftReason(""); lift.clear(); }}>Lift</Button></div>
                  ) : null}
                </li>
              ))}
            </ul>
          )
        ) : null}
        <ActionNote result={lift.result} />
        <div className="grid gap-2 rounded-xl border border-[var(--a-line)] p-3" data-promote>
          <p className="text-sm font-semibold">Promote shadow blocks</p>
          <p className="text-xs text-[var(--color-text-tertiary)]">
            {shadowCount.toLocaleString()} blocks were written while List cleaning was in Shadow. Promoting makes them real. List cleaning has to be On first{suppressionMode === "on" ? "" : " (it is " + modeLabel(suppressionMode) + " now)"}.
          </p>
          <ReasonField id="promote-reason" kind="promoteSuppressions" value={promoteReason} onChange={setPromoteReason} />
          <div>
            <Button size="sm" disabled={promote.busy || suppressionMode !== "on" || !reasonOk("promoteSuppressions", promoteReason)}
              onClick={async () => { if (await promote.run(() => promoteShadowSuppressions(promoteReason.trim()), "Shadow blocks promoted.")) { setPromoteReason(""); onChanged(); } }}>
              Promote shadow blocks
            </Button>
          </div>
          <ActionNote result={promote.result} />
        </div>
      </div>
    </SectionCard>
  );
}

