// #4928 S6 — Admin › Money › Checkout recovery (#/checkout-recovery, spec §4.7).
// Every host's unfinished checkouts in one place: the period, host and country
// filters, the Mingla-wide switch (a reason is asked and logged), five stats, the
// per-event table with the traffic, and a row's people list (the host's shape:
// no email or phone; a phone only ever shows on a Mingla-run campaign's Work card).
// Staff only: the page default (lib/access.js) and is_admin_user on the server.
import { useCallback, useMemo, useState } from "react";
import { Banknote, ExternalLink, MailCheck, MailX, ShoppingCart, TrendingUp } from "lucide-react";
import { PageHeader } from "../components/ui/PageHeader";
import { StatCard } from "../components/ui/Card";
import { Badge } from "../components/ui/Badge";
import { Button } from "../components/ui/Button";
import { Drawer } from "../components/ui/Drawer";
import { Modal, ModalBody, ModalFooter } from "../components/ui/Modal";
import { Select, Textarea, Toggle } from "../components/ui/Input";
import { LoadError } from "../components/ui/LoadError";
import { Skeleton } from "../components/ui/Skeleton";
import { useToast } from "../context/ToastContext";
import { useServerRead } from "../hooks/useServerRead";
import { timeAgo } from "../lib/formatters";
import { ListNavProvider } from "../components/ui/ListNavStrip";
import { lastViewedProps, listNav, rowKey, useLastViewed, usePublishList } from "../lib/listNav";
import {
  PAGE_COPY, PERIODS, STATUS_WORDS, STAT_LABELS, TABLE_COLUMNS, cartWords, outcomeBadge, recoveredWords,
  rowRecoveredWords, stepWords, switchQuestion, trafficWords, workCardHref,
} from "../lib/checkoutRecoveryModel";
import { formatMoneyMinorWhole } from "../lib/moneyFormat";
import {
  checkoutRecoveryErrorWords, fetchCheckoutRecoveryPeople, fetchCheckoutRecoverySummary, setCheckoutRecoveryEnabled,
} from "../services/checkoutRecoveryService";

const TH = "whitespace-nowrap border-b border-[var(--a-line)] bg-[var(--a-panel)] px-4 py-3 text-left font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-[var(--color-text-tertiary)]";
const LINK = "inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--a-line)] px-3 text-xs font-medium text-[var(--color-text-primary)] hover:bg-[var(--a-soft)]";

export function RecoveryStats({ stats }) {
  const s = stats || {};
  return (
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5" data-recovery-stats="">
      <StatCard icon={ShoppingCart} label={STAT_LABELS.leftCheckout} value={s.leftCheckout ?? 0} />
      <StatCard icon={MailCheck} label={STAT_LABELS.couldBeEmailed} value={s.couldBeEmailed ?? 0} />
      <StatCard icon={TrendingUp} label={STAT_LABELS.boughtAfterReminder} value={s.boughtAfterReminder ?? 0} />
      <StatCard icon={Banknote} label={STAT_LABELS.recovered} value={recoveredWords(s.recovered)} />
      <StatCard icon={MailX} label={STAT_LABELS.unsubscribed} value={s.unsubscribed ?? 0} />
    </div>
  );
}

export function RecoveryTable({ rows, onOpen, flagOn, lastKey = "" }) {
  if (!rows || rows.length === 0) {
    return (
      <div className="px-4 py-10 text-center" data-recovery-empty="">
        <p className="font-semibold text-[var(--color-text-primary)]">{PAGE_COPY.empty}</p>
        {flagOn === false ? <p className="text-sm text-[var(--color-text-tertiary)]">{PAGE_COPY.emptyOff}</p> : null}
      </div>
    );
  }
  return (
    <div className="overflow-x-auto">
      <table data-admin-table="" className="w-full border-collapse text-sm">
        <thead>
          <tr>{TABLE_COLUMNS.map((h) => <th key={h} className={TH}>{h}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.eventId} data-recovery-row={r.eventId} className="border-b border-[var(--a-line)] last:border-0" {...lastViewedProps(lastKey, { kind: "recovery", id: r.eventId })}>
              <td className="px-4 py-3.5">
                <button type="button" onClick={() => onOpen(r)} className="text-left hover:underline"
                  aria-label={`Open the people who left ${r.eventTitle || "this event"}`}>
                  <span className="block font-semibold text-[var(--color-text-primary)]">{r.brandName || "Host"}</span>
                  <span className="block text-xs text-[var(--color-text-secondary)]">{r.eventTitle || "Event"}</span>
                </button>
              </td>
              <td className="px-4 py-3.5 tabular-nums">{r.leftCheckout ?? 0}</td>
              <td className="px-4 py-3.5 tabular-nums">{r.hasEmail ?? 0}</td>
              <td className="px-4 py-3.5 tabular-nums">{r.paidLater ?? 0}</td>
              <td className="px-4 py-3.5 tabular-nums">{rowRecoveredWords(r)}</td>
              <td className="px-4 py-3.5">
                <Badge variant={r.traffic === "mingla_ad" ? "brand" : "default"}>{trafficWords(r.traffic)}</Badge>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function PeopleList({ data }) {
  const rows = Array.isArray(data?.rows) ? data.rows : [];
  return (
    <div className="flex min-w-0 flex-col gap-4" data-recovery-people="">
      <p className="text-sm text-[var(--color-text-secondary)]">{PAGE_COPY.peopleHint}</p>
      {rows.length === 0 ? (
        <p className="text-sm text-[var(--color-text-tertiary)]" data-recovery-people-empty="">{PAGE_COPY.peopleEmpty}</p>
      ) : (
        <ul className="flex flex-col divide-y divide-[var(--a-line)] rounded-xl border border-[var(--a-line)]">
          {rows.map((p) => {
            const [variant, words] = outcomeBadge(p.outcome);
            const href = workCardHref(p.workCard);
            return (
              <li key={p.id} data-recovery-person={p.id} className="flex flex-col gap-1.5 px-3 py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-[var(--color-text-primary)]">{p.name || "Name not given"}</span>
                  <Badge variant={variant}>{words}</Badge>
                </div>
                <p className="text-sm text-[var(--color-text-secondary)]">
                  {cartWords(p.cartLines)} · {formatMoneyMinorWhole(p.totalMinor, p.currency)}
                </p>
                <p className="text-xs text-[var(--color-text-tertiary)]">
                  Left {timeAgo(p.leftAt)}, at {stepWords(p.step)} · {trafficWords(p.traffic)}
                  {p.outcome === "waiting" && STATUS_WORDS[p.status] ? ` · ${STATUS_WORDS[p.status]}` : ""}
                </p>
                {href ? (
                  <div>
                    <a className={LINK} href={href}>
                      <ExternalLink size={14} aria-hidden="true" />
                      {`Open Work card ${p.workCard.number ?? ""}`.trim()}{p.workCard.open ? "" : " (closed)"}
                    </a>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function PeopleDrawer({ row, onClose }) {
  const load = useCallback(() => fetchCheckoutRecoveryPeople(row.eventId), [row.eventId]);
  const state = useServerRead(load);
  return (
    <Drawer open onClose={onClose} title={`${row.eventTitle || "Event"} · ${row.brandName || "Host"}`}>
      {state.status === "error" && !state.data ? (
        <LoadError title="Couldn't load the people" message={checkoutRecoveryErrorWords(state.error)} onRetry={state.retry} />
      ) : !state.data ? (
        <div className="flex flex-col gap-3" aria-busy="true" aria-label="Loading"><Skeleton height={20} /><Skeleton height={160} /></div>
      ) : (
        <PeopleList data={state.data} />
      )}
    </Drawer>
  );
}

export function SwitchRow({ on, disabled, onAsk }) {
  return (
    <section className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--a-line)] bg-[var(--color-background-primary)] px-4 py-3 shadow-[var(--a-shadow)]" data-recovery-switch="">
      <div className="min-w-0">
        <p className="text-[15px] font-semibold text-[var(--color-text-primary)]">{PAGE_COPY.switchLabel}</p>
        <p className="text-sm text-[var(--color-text-secondary)]">{on ? PAGE_COPY.switchOnHint : PAGE_COPY.switchOffHint}</p>
      </div>
      <Toggle label={on ? "On" : "Off"} checked={Boolean(on)} disabled={disabled} onChange={(next) => onAsk(next)} />
    </section>
  );
}

function SwitchDialog({ next, onClose, onDone }) {
  const { addToast } = useToast();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const q = switchQuestion(next);
  const submit = async () => {
    if (!reason.trim()) { setError("Add a reason first."); return; }
    setBusy(true);
    setError("");
    try {
      await setCheckoutRecoveryEnabled(next, reason.trim());
      addToast({ variant: "success", title: next ? "Checkout recovery is on" : "Checkout recovery is off" });
      onDone();
    } catch (err) {
      setError(checkoutRecoveryErrorWords(err));
      addToast({ variant: "error", title: "Couldn't change checkout recovery", description: checkoutRecoveryErrorWords(err) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={busy ? () => {} : onClose} title={q.title} destructive={!next}>
      <ModalBody>
        <div className="flex flex-col gap-3">
          <p className="text-sm text-[var(--color-text-secondary)]">{q.body}</p>
          <Textarea label="Reason (kept in the change log)" value={reason} maxLength={500}
            onChange={(e) => { setReason(e.target.value); if (error) setError(""); }} error={error || undefined} />
        </div>
      </ModalBody>
      <ModalFooter>
        <Button variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
        <Button variant={next ? "primary" : "danger"} loading={busy} disabled={busy} onClick={submit}>{q.confirm}</Button>
      </ModalFooter>
    </Modal>
  );
}

export function CheckoutRecoveryPage() {
  const [days, setDays] = useState(7);
  const [brandId, setBrandId] = useState("");
  const [country, setCountry] = useState("");
  const [open, setOpen] = useState(null);
  const lastKey = useLastViewed("checkout-recovery");
  const openRow = (r) => { if (!r) return; listNav.viewed("checkout-recovery", rowKey({ kind: "recovery", id: r.eventId })); setOpen(r); };
  const [asking, setAsking] = useState(null);
  const load = useCallback(() => fetchCheckoutRecoverySummary({ days, brandId, country }), [days, brandId, country]);
  const state = useServerRead(load);
  const data = state.data;
  usePublishList("checkout-recovery", {
    key: `${days}|${brandId}|${country}`, label: "Checkout recovery",
    rows: (data?.rows || []).map((r) => ({ kind: "recovery", id: r.eventId, label: r.eventTitle || r.brandName || "" })),
  });
  const brandOptions = useMemo(
    () => [{ value: "", label: "All hosts" }, ...(data?.brands || []).map((b) => ({ value: b.id, label: b.name }))],
    [data]
  );
  const countryOptions = useMemo(
    () => [{ value: "", label: "All countries" }, ...(data?.countries || []).map((c) => ({ value: c, label: c }))],
    [data]
  );
  const loading = state.status === "loading";
  return (
    <div className="flex flex-col gap-6" data-checkout-recovery-page="">
      <PageHeader title={PAGE_COPY.title} description={PAGE_COPY.description} />

      <div className="flex flex-wrap items-end gap-3" data-recovery-filters="">
        <div className="w-44">
          <Select aria-label="Period" value={String(days)} onChange={(e) => setDays(Number(e.target.value))}
            options={PERIODS.map((p) => ({ value: String(p.value), label: p.label }))} />
        </div>
        <div className="w-56">
          <Select aria-label="Host" value={brandId} onChange={(e) => setBrandId(e.target.value)} options={brandOptions} />
        </div>
        <div className="w-44">
          <Select aria-label="Country" value={country} onChange={(e) => setCountry(e.target.value)} options={countryOptions} />
        </div>
      </div>

      {data ? (
        <SwitchRow on={data.flagOn} disabled={state.status === "refreshing"} onAsk={(next) => setAsking({ next })} />
      ) : loading ? <Skeleton height={64} rounded="16px" /> : null}

      {loading ? (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">{[0, 1, 2, 3, 4].map((i) => <Skeleton key={i} height={128} rounded="16px" />)}</div>
      ) : data ? <RecoveryStats stats={data.stats} /> : null}

      <section className="overflow-hidden rounded-2xl border border-[var(--a-line)] bg-[var(--color-background-primary)] shadow-[var(--a-shadow)]">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--a-line)] px-4 py-3">
          <h2 className="text-[15px] font-semibold text-[var(--color-text-primary)]">By event</h2>
          <p className="text-xs text-[var(--color-text-tertiary)]">Click a row for the people list and where they stopped.</p>
        </div>
        {loading ? (
          <div className="space-y-px p-2">{[0, 1, 2].map((i) => <Skeleton key={i} height={57} />)}</div>
        ) : state.status === "error" && !data ? (
          <LoadError message={checkoutRecoveryErrorWords(state.error)} onRetry={state.retry} className="m-4" />
        ) : (
          <RecoveryTable rows={data?.rows || []} flagOn={data?.flagOn} onOpen={openRow} lastKey={lastKey} />
        )}
      </section>

      {open ? (
        // #4847 M60 (spec 6.4): Previous / Next through the events in the table's order.
        <ListNavProvider listId="checkout-recovery" current={`recovery:${open.eventId}`} go={(row) => openRow((data?.rows || []).find((r) => r.eventId === row.id))}>
          <PeopleDrawer row={open} onClose={() => setOpen(null)} />
        </ListNavProvider>
      ) : null}
      {asking ? (
        <SwitchDialog next={asking.next} onClose={() => setAsking(null)} onDone={() => { setAsking(null); state.retry(); }} />
      ) : null}
    </div>
  );
}

export default CheckoutRecoveryPage;
