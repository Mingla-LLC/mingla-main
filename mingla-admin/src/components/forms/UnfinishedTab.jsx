// #4238 Admin › Forms › Unfinished: people who started a form with "Save
// unfinished answers" on and stopped. Stats for the week, the table (person,
// form, how far they got, the ad, when they left, what happened) with Open and
// WhatsApp, and the detail drawer: answers so far (unanswered greyed), the
// timeline, the ad source, and Message on WhatsApp / Open Work card / Add to
// Hosts pipeline. Nothing here sends a message: WhatsApp opens wa.me for the
// staff member to write it.
import { useCallback, useMemo, useState } from "react";
import { CheckCircle2, ExternalLink, Hourglass, MessageCircle, PhoneCall, UserPlus, UserRoundX } from "lucide-react";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { StatCard } from "../ui/Card";
import { Drawer } from "../ui/Drawer";
import { Select } from "../ui/Input";
import { LoadError } from "../ui/LoadError";
import { Skeleton } from "../ui/Skeleton";
import { useToast } from "../../context/ToastContext";
import { useServerRead } from "../../hooks/useServerRead";
import { formatDateTime, timeAgo } from "../../lib/formatters";
import { SESSION_BADGES, TIMELINE_WORDS, answerWords, finishedFigure, sessionCardFields, sessionProgress, whatsappHref } from "../../lib/formsModel";
import { formsErrorWords, getFormSession, linkFormSessionRecord } from "../../services/formsService";
import { createRecord, newRequestKey } from "../../services/crmService";

const LINK = "inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--a-line)] px-3 text-xs font-medium text-[var(--color-text-primary)] hover:bg-[var(--a-soft)]";

export function SessionBadge({ badge }) {
  const [variant, word] = SESSION_BADGES[badge] || ["default", badge || "Unknown"];
  return <Badge variant={variant}>{word}</Badge>;
}

export function ProgressBar({ session }) {
  const p = sessionProgress(session);
  return (
    <div className="flex min-w-[96px] flex-col gap-1">
      <span className="text-xs tabular-nums text-[var(--color-text-secondary)]">{p.words}</span>
      <span className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--a-soft)]" role="progressbar" aria-label={`Got to ${p.words}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={p.pct}>
        <span className="block h-full rounded-full bg-[var(--a-text)]" style={{ width: `${p.pct}%` }} />
      </span>
    </div>
  );
}

export function UnfinishedTable({ rows, onOpen }) {
  if (!rows.length) {
    return (
      <div className="px-4 py-10 text-center" data-unfinished-empty="">
        <p className="font-semibold text-[var(--color-text-primary)]">Nobody has stopped part way yet.</p>
        <p className="text-sm text-[var(--color-text-tertiary)]">Only forms with "Save unfinished answers" on (Leads and lead label tab) show here.</p>
      </div>
    );
  }
  return (
    <div className="overflow-x-auto">
      <table data-admin-table="" className="w-full border-collapse text-sm">
        <thead>
          <tr>
            {["Person", "Form", "Got to", "Ad", "Left", "Status", ""].map((h) => (
              <th key={h} className="whitespace-nowrap border-b border-[var(--a-line)] bg-[var(--a-panel)] px-4 py-3 text-left font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-[var(--color-text-tertiary)]">{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((s) => {
            const wa = whatsappHref(s.phone);
            return (
              <tr key={s.id} data-session-row={s.id} className="border-b border-[var(--a-line)] last:border-0">
                <td className="px-4 py-3.5">
                  <button type="button" onClick={() => onOpen(s.id)} className="text-left font-semibold text-[var(--color-text-primary)] hover:underline">{s.name || "No name yet"}</button>
                  <div className="text-xs text-[var(--color-text-tertiary)]">{[s.phone, s.email].filter(Boolean).join(" · ") || "No contact yet"}</div>
                </td>
                <td className="px-4 py-3.5">{s.form_name}</td>
                <td className="px-4 py-3.5"><ProgressBar session={s} /></td>
                <td className="px-4 py-3.5 text-xs text-[var(--color-text-secondary)]">{s.utm_content || "—"}</td>
                <td className="whitespace-nowrap px-4 py-3.5 text-xs text-[var(--color-text-secondary)]">{timeAgo(s.last_activity_at)}</td>
                <td className="px-4 py-3.5"><SessionBadge badge={s.badge} /></td>
                <td className="px-4 py-3.5">
                  <div className="flex justify-end gap-1">
                    <Button variant="secondary" size="sm" onClick={() => onOpen(s.id)}>Open</Button>
                    {wa ? <a className={LINK} href={wa} target="_blank" rel="noopener noreferrer" aria-label={`WhatsApp ${s.name || s.phone}`}><MessageCircle size={14} aria-hidden="true" />WhatsApp</a> : null}
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function SessionDetail({ data, busy, onAddToPipeline }) {
  const s = data.session;
  const wa = whatsappHref(s.phone);
  const utm = s.utm || {};
  return (
    <div className="flex min-w-0 flex-col gap-5" data-session-detail="">
      <div className="flex flex-wrap items-center gap-2">
        <SessionBadge badge={s.badge} />
        <span className="text-sm text-[var(--color-text-secondary)]">{s.form_name} · got to {sessionProgress(s).words}</span>
      </div>
      <div className="flex flex-wrap gap-2">
        {wa ? <a className={LINK} href={wa} target="_blank" rel="noopener noreferrer"><MessageCircle size={14} aria-hidden="true" />Message on WhatsApp</a> : null}
        {data.card ? <a className={LINK} href={`#/work-board?card=${encodeURIComponent(data.card.id)}`}><ExternalLink size={14} aria-hidden="true" />Open Work card {data.card.number}</a> : null}
        {s.crm_record_id ? (
          <a className={LINK} href={`#/outreach?tab=hosts&card=${encodeURIComponent(s.crm_record_id)}`}><ExternalLink size={14} aria-hidden="true" />Open pipeline card</a>
        ) : data.can_add_to_pipeline ? (
          <Button variant="secondary" size="sm" icon={UserPlus} loading={busy} onClick={onAddToPipeline}>Add to Hosts pipeline</Button>
        ) : null}
      </div>
      <section className="flex flex-col gap-2">
        <h3 className="text-[13px] font-semibold text-[var(--color-text-primary)]">Answers so far</h3>
        <dl className="flex flex-col divide-y divide-[var(--a-line)] rounded-xl border border-[var(--a-line)]">
          {data.fields.map((f) => {
            const has = Object.prototype.hasOwnProperty.call(s.answers || {}, f.key);
            return (
              <div key={f.key} className="flex flex-col gap-0.5 px-3 py-2" data-answer={f.key} data-answered={has ? "yes" : "no"}>
                <dt className={`text-xs ${has ? "text-[var(--color-text-tertiary)]" : "text-[var(--color-text-tertiary)] opacity-60"}`}>{f.label || f.key}</dt>
                <dd className={`text-sm ${has ? "text-[var(--color-text-primary)]" : "italic text-[var(--color-text-tertiary)] opacity-60"}`}>{has ? answerWords(s.answers[f.key]) : "Not answered"}</dd>
              </div>
            );
          })}
        </dl>
      </section>
      <section className="flex flex-col gap-2">
        <h3 className="text-[13px] font-semibold text-[var(--color-text-primary)]">Timeline</h3>
        <ol className="flex flex-col gap-1.5" data-session-timeline="">
          {data.timeline.map((e) => (
            <li key={e.kind} className="flex items-baseline justify-between gap-3 text-sm">
              <span className="text-[var(--color-text-primary)]">{TIMELINE_WORDS[e.kind] || e.kind}{e.kind === "last_answer" && e.detail ? ` (${e.detail})` : ""}</span>
              <span className="whitespace-nowrap text-xs text-[var(--color-text-tertiary)]">{formatDateTime(e.at)}</span>
            </li>
          ))}
        </ol>
      </section>
      <section className="flex flex-col gap-1">
        <h3 className="text-[13px] font-semibold text-[var(--color-text-primary)]">Where they came from</h3>
        <p className="text-sm text-[var(--color-text-secondary)]">
          {[s.click_source ? `Ad: ${s.click_source}` : null, utm.source, utm.campaign, utm.content].filter(Boolean).join(" · ") || "No ad or campaign tags"}
        </p>
        <p className="text-xs text-[var(--color-text-tertiary)]">Page {s.page_path}</p>
      </section>
    </div>
  );
}

function SessionDrawer({ id, onClose, onChanged }) {
  const { addToast } = useToast();
  const load = useCallback(() => getFormSession(id), [id]);
  const state = useServerRead(load);
  const [busy, setBusy] = useState(false);
  const data = state.data;
  const addToPipeline = async () => {
    setBusy(true);
    try {
      const res = await createRecord("hosts", sessionCardFields(data.session), newRequestKey());
      const record = res?.status === "duplicate" ? res.existing : res?.record;
      if (!record?.id) throw new Error("The server did not return the card.");
      await linkFormSessionRecord(data.session.id, record.id);
      addToast({ variant: res?.status === "duplicate" ? "info" : "success", title: res?.status === "duplicate" ? "Already on a card: linked to it" : "Added to the Hosts pipeline" });
      state.retry();
      onChanged?.();
    } catch (err) {
      addToast({ variant: "error", title: "Couldn't add to the pipeline", description: formsErrorWords(err) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Drawer open={!!id} onClose={onClose} title={data?.session ? (data.session.name || data.session.phone || "Unfinished form") : "Unfinished form"}>
      {state.status === "error" && !data ? (
        <LoadError title="Couldn't load this person" message={formsErrorWords(state.error)} onRetry={state.retry} />
      ) : !data ? (
        <div className="flex flex-col gap-3" aria-busy="true" aria-label="Loading"><Skeleton height={20} /><Skeleton height={160} /></div>
      ) : (
        <SessionDetail data={data} busy={busy} onAddToPipeline={addToPipeline} />
      )}
    </Drawer>
  );
}

/**
 * sessions = the useServerRead of listFormSessions() the Forms page already holds (its count is the tab's).
 * #4847 final gate 3 P3-F4-7: under Flows › Responses the "Finished" figure is the responses' own Finished count (the
 * same number as its Finished chip, finishedCount), so the page never shows two different Finished numbers.
 */
export function UnfinishedTab({ sessions, forms, finishedCount }) {
  const [formId, setFormId] = useState("");
  const [open, setOpen] = useState(null);
  const data = sessions.data;
  const stats = data?.stats || {};
  const rows = useMemo(() => (data?.rows || []).filter((r) => !formId || r.form_id === formId), [data, formId]);
  return (
    <div className="flex flex-col gap-6" data-unfinished-tab="">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4" data-unfinished-stats="">
        {sessions.status === "loading" ? [0, 1, 2, 3].map((i) => <Skeleton key={i} height={128} rounded="16px" />) : (
          <>
            <StatCard icon={Hourglass} label="Started this week" value={stats.started_7d ?? 0} />
            <StatCard icon={CheckCircle2} label="Finished" value={finishedFigure(stats, finishedCount)} />
            <StatCard icon={UserRoundX} label="Left with name + number" value={stats.left_with_contact_7d ?? 0} />
            <StatCard icon={PhoneCall} label="Came back and finished" value={stats.came_back_7d ?? 0} />
          </>
        )}
      </div>
      <section className="overflow-hidden rounded-2xl border border-[var(--a-line)] bg-[var(--color-background-primary)] shadow-[var(--a-shadow)]">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--a-line)] px-4 py-3">
          <h2 className="text-[15px] font-semibold text-[var(--color-text-primary)]">Started, not sent</h2>
          <div className="w-56">
            <Select aria-label="Form" value={formId} onChange={(e) => setFormId(e.target.value)}
              options={[{ value: "", label: "All forms" }, ...(forms || []).map((f) => ({ value: f.id, label: f.name }))]} />
          </div>
        </div>
        {sessions.status === "loading" ? (
          <div className="space-y-px p-2">{[0, 1, 2].map((i) => <Skeleton key={i} height={57} />)}</div>
        ) : sessions.status === "error" && !data ? (
          <LoadError message={formsErrorWords(sessions.error)} onRetry={sessions.retry} className="m-4" />
        ) : (
          <UnfinishedTable rows={rows} onOpen={setOpen} />
        )}
      </section>
      {open ? <SessionDrawer id={open} onClose={() => setOpen(null)} onChanged={sessions.retry} /> : null}
    </div>
  );
}
