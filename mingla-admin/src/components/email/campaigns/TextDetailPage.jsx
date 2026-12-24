// Issue #4959 §5.5 — one text campaign's page (#/email/<id> when the campaign is a text): status, the text as Maya
// got it, and the Delivery card: sent, delivered, not confirmed (accepted with no report, never "delivered"), held
// until when, failed and why, opted out after, by country, and the actual cost per currency.
//
// MessageDetailPage decides which page an id opens: it asks for the text page first and falls back to the email
// page for an email (not_a_text), so the address stays #/email/<id> for both.
import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, ArrowLeft, RotateCcw } from "lucide-react";
import { useIsOwner } from "../../../context/AuthContext";
import { Badge } from "../../ui/Badge";
import { Button } from "../../ui/Button";
import { useToast } from "../../../context/ToastContext";
import { callEdgeFunction, getTextCampaignDetail } from "../../../services/adminSendEmailService";
import { countryName, formatMinor, heldWords, previewText, textErrorMessage, textExportRows, textFailedWords } from "../../../lib/textMessage";
import { exportCsv } from "../../../lib/exportCsv";
import { EmailDetailPage } from "./EmailDetailPage";
import { statePill } from "./campaignModel";

const fmt = (n) => Number(n || 0).toLocaleString("en-US");

function DeliveryRow({ label, value, tone = "" }) {
  return (
    <div className="flex justify-between gap-3 text-[13px]">
      <span className="text-[var(--color-text-tertiary)]">{label}</span>
      <b className={`tabular-nums font-semibold ${tone || "text-[var(--color-text-primary)]"}`}>{value}</b>
    </div>
  );
}

/** Presentational: tests render it for each state. */
export function TextDetailBody({ status, detail, error, onBack, onRetry, onDuplicate, onCancel, onSendTest, onExport, busy = false, testing = false, isAdmin = false }) {
  const back = <Button variant="ghost" size="sm" icon={ArrowLeft} onClick={onBack}>All emails</Button>;
  if (status === "loading") {
    return (
      <div className="flex flex-col gap-4" aria-busy="true" data-text-detail="loading">
        <div>{back}</div>
        <div className="h-7 w-3/5 animate-pulse rounded bg-[var(--gray-100)] motion-reduce:animate-none" />
        <div className="h-[420px] animate-pulse rounded-2xl bg-[var(--gray-100)] motion-reduce:animate-none" />
      </div>
    );
  }
  if (status === "error") {
    return (
      <div className="flex flex-col items-center gap-3 px-6 py-12 text-center" data-text-detail="error">
        <AlertTriangle className="h-5 w-5 text-[var(--color-error-700)]" aria-hidden="true" />
        <h3 className="text-[15px] font-semibold text-[var(--color-text-primary)]">Couldn't load this text</h3>
        <p className="max-w-[44ch] text-sm text-[var(--color-text-secondary)]">{error?.message === "email_admin_only" ? "Only admins see sent texts." : "Try again in a moment."}</p>
        <div className="flex gap-2">{back}<Button icon={RotateCcw} onClick={onRetry}>Try again</Button></div>
      </div>
    );
  }
  const c = detail.campaign;
  const d = detail.delivery || {};
  const pill = statePill(c.state, c.state_label);
  const heldUntil = d.held_until ? heldWords({ country: (d.by_country || []).find((x) => Number(x.held) > 0)?.country, held_until: d.held_until }) : null;
  const cost = Array.isArray(d.cost_actual) && d.cost_actual.length ? d.cost_actual.map((x) => formatMinor(x.currency, x.minor)).join(" + ") : "Nothing spent yet";
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3" data-text-detail="ready">
      <div className="flex shrink-0 flex-wrap items-center gap-3">
        {back}
        <Badge variant={pill.variant} dot>{pill.label}</Badge>
        <h2 className="min-w-0 flex-1 truncate text-[15px] font-semibold text-[var(--color-text-primary)]">{String(c.text_body || "").slice(0, 70)}</h2>
        <span className="flex shrink-0 items-center gap-2">
          <Button variant="secondary" size="sm" onClick={() => onDuplicate?.(c)}>Duplicate as new</Button>
          {isAdmin && <Button variant="secondary" size="sm" onClick={onSendTest} loading={testing}>Send test to me</Button>}
          {/* #4847: the Owner only (the page passes no handler to anyone else). */}
          {onExport ? <Button variant="secondary" size="sm" onClick={onExport}>Export counts</Button> : null}
          {c.state === "scheduled" && <Button variant="secondary" size="sm" onClick={onCancel} loading={busy}>Cancel</Button>}
        </span>
      </div>
      <p className="shrink-0 text-xs text-[var(--color-text-tertiary)]">
        Text · {Number(c.text_max_segments || 1) === 1 ? "1 text" : `${c.text_max_segments} texts`} each · {c.by_name ? `by ${c.by_name} · ` : ""}{new Date(c.created_at).toLocaleString()}
        {detail.partner ? <> · <a className="font-semibold text-[var(--color-text-primary)] underline" href={`#/email/${detail.partner.id}`}>Also sent as email →</a></> : null}
      </p>
      <div className="grid min-h-0 flex-1 gap-4 xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="min-h-0 overflow-y-auto rounded-2xl border border-[var(--gray-200)] bg-[var(--gray-50)] p-5">
          <p className="mb-2 text-xs font-semibold text-[var(--color-text-tertiary)]">The text, as Maya in Lagos got it</p>
          <div className="max-w-[78%] whitespace-pre-wrap break-words rounded-[18px] bg-[var(--color-background-primary)] px-3 py-2 text-[15px] leading-[1.35] text-[var(--color-text-primary)]" data-text-bubble>
            {previewText(c.text_body, "termii")}
          </div>
        </div>
        <div className="flex min-h-0 flex-col gap-4 overflow-y-auto">
          <section aria-label="Delivery" className="rounded-2xl border border-[var(--gray-200)] bg-[var(--color-background-primary)] p-[18px]" data-text-delivery>
            <h3 className="mb-3 text-[13px] font-semibold text-[var(--color-text-primary)]">Delivery</h3>
            <div className="flex flex-col gap-2">
              <DeliveryRow label="Sent" value={fmt(d.sent)} />
              <DeliveryRow label="Delivered" value={fmt(d.delivered)} />
              <DeliveryRow label="Not confirmed" value={fmt(d.not_confirmed)} />
              <DeliveryRow label={heldUntil ? `Held (${heldUntil})` : "Held"} value={fmt(d.held)} tone={Number(d.held) > 0 ? "text-[var(--color-warning-700)]" : ""} />
              <DeliveryRow label="Failed" value={fmt(d.failed)} tone={Number(d.failed) > 0 ? "text-[var(--color-error-700)]" : ""} />
              <DeliveryRow label="Opted out after" value={fmt(d.opted_out_after)} />
            </div>
            {Array.isArray(d.failed_reasons) && d.failed_reasons.length > 0 && (
              <div className="mt-3 border-t border-[var(--gray-100)] pt-3">
                <p className="mb-1.5 text-xs font-semibold text-[var(--color-text-tertiary)]">Why some failed</p>
                {d.failed_reasons.map((r) => <DeliveryRow key={r.reason} label={textFailedWords(r.reason)} value={fmt(r.count)} />)}
              </div>
            )}
            {Array.isArray(d.by_country) && d.by_country.length > 0 && (
              <table className="mt-3 w-full border-t border-[var(--gray-100)] text-left text-xs">
                <thead><tr className="text-[var(--color-text-tertiary)]"><th className="pt-2 font-medium">Country</th><th className="pt-2 text-right font-medium">Sent</th><th className="pt-2 text-right font-medium">Delivered</th><th className="pt-2 text-right font-medium">Failed</th><th className="pt-2 text-right font-medium">Held</th></tr></thead>
                <tbody>
                  {d.by_country.map((row) => (
                    <tr key={row.country}><td>{countryName(row.country)}</td><td className="text-right tabular-nums">{fmt(row.sent)}</td><td className="text-right tabular-nums">{fmt(row.delivered)}</td><td className="text-right tabular-nums">{fmt(row.failed)}</td><td className="text-right tabular-nums">{fmt(row.held)}</td></tr>
                  ))}
                </tbody>
              </table>
            )}
            <div className="mt-3 border-t border-[var(--gray-100)] pt-3"><DeliveryRow label="Cost so far" value={cost} /></div>
            <p className="mt-2 text-xs text-[var(--color-text-tertiary)]">Not confirmed: the network took the text but never reported it delivered (common in Nigeria).</p>
          </section>
        </div>
      </div>
    </div>
  );
}

/** The text page's container (loads, refreshes while sending, cancels before it starts). */
export function TextDetailPage({ campaignId, onBack, onDuplicate, onSessionExpired, onNotText, isAdmin = false }) {
  const { addToast } = useToast();
  const canExport = useIsOwner();
  const [testing, setTesting] = useState(false);
  const [state, setState] = useState({ status: "loading", detail: null, error: null });
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try {
      const detail = await getTextCampaignDetail(campaignId);
      setState({ status: "ready", detail, error: null });
    } catch (error) {
      if (error?.message === "not_a_text") {
        onNotText?.();
        return;
      }
      if (error?.name === "SessionExpiredError") onSessionExpired?.();
      setState({ status: "error", detail: null, error });
    }
  }, [campaignId, onNotText, onSessionExpired]);
  useEffect(() => { queueMicrotask(() => void load()); }, [load]);
  const sending = state.detail?.campaign?.state === "sending";
  useEffect(() => {
    if (!sending) return undefined;
    const timer = setInterval(() => { if (document.visibilityState === "visible") void load(); }, 5000);
    return () => clearInterval(timer);
  }, [load, sending]);
  async function cancel() {
    setBusy(true);
    try {
      await callEdgeFunction({ action: "cancel_campaign", campaignId });
      addToast({ variant: "success", title: "Text cancelled" });
      await load();
    } catch (error) {
      addToast({ variant: "error", title: "Couldn't cancel", description: error?.message === "campaign_not_cancellable" ? "It has started sending." : "Try again." });
    } finally {
      setBusy(false);
    }
  }
  // Send test to me: the server sends it to this admin's own verified phone only, never a typed number.
  async function sendTest() {
    setTesting(true);
    try {
      const result = await callEdgeFunction({ action: "text_send_test", campaignId });
      addToast(result?.sent
        ? { variant: "success", title: `Test sent to ${result.to}` }
        : { variant: "info", title: `Test held until 8 AM in Nigeria for ${result?.to || "your number"}` });
    } catch (error) {
      if (error?.name === "SessionExpiredError") onSessionExpired?.();
      const words = { text_test_phone_missing: "Add and verify a phone number on your Mingla account first.", text_test_country_off: "Texts to your number's country are switched off.", test_send_limit: "You've sent 5 tests this hour. Try again later." };
      addToast({ variant: "error", title: "Test not sent", description: words[error?.message] || textErrorMessage(error) });
    } finally {
      setTesting(false);
    }
  }
  return (
    <TextDetailBody
      {...state}
      isAdmin={isAdmin}
      testing={testing}
      onSendTest={() => void sendTest()}
      onExport={canExport ? () => state.detail && exportCsv([{ key: "measure", label: "Measure" }, { key: "count", label: "Count" }], textExportRows(state.detail), `text_${campaignId.slice(0, 8)}_counts`) : undefined}
      busy={busy}
      onBack={onBack}
      onRetry={() => { setState({ status: "loading", detail: null, error: null }); void load(); }}
      onCancel={() => void cancel()}
      onDuplicate={(c) => onDuplicate?.({ key: `dup-${c.id}`, subject: "", document: [], audience: { audienceMode: "none", channel: "text", text_body: c.text_body } })}
    />
  );
}

/** #/email/<id>: the text page for a text, the email page for an email. */
export function MessageDetailPage(props) {
  const [kind, setKind] = useState("text");
  if (kind === "email") return <EmailDetailPage {...props} />;
  return <TextDetailPage {...props} onNotText={() => setKind("email")} />;
}
