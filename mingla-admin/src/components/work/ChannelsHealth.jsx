// Issue #4847 U7 Health (P6) — the lines for the channels that feed the cards:
//   Storage (S29.3): what is used against the ceiling Seth sets; no ceiling means recordings wait.
//   Cron: the outreach jobs and whether their last run worked (forms-sessions-sweep included).
//   PressOne (S29.1, S29.10): capture or process mode, Needs linking, and the one-off 90-day back-fill.
//   Call summaries (S29.4): on or off, waiting, failed.
//   Gmail (S28.6, Q32): each mailbox, on or off (admins switch), back-fill progress.
//   WhatsApp (S30, S31.21): live or not, disconnected; the chat export import (S30.6) moved to
//   Work › Review › Tools in P7 (U8: "The WhatsApp import screen sits in the Review queue's tools").
//   #4847 M47: owners and admins switch the WhatsApp inbox on or off here (whatsapp_inbox_live_set, logged).
//   Webhooks: deliveries in the last 24 hours, refused (bad signature) and failed.
import { useState } from "react";
import * as crm from "../../services/crmService";
import { errorWords } from "../../lib/crmModel";
import { useOpsPoll } from "../../hooks/useOpsWork";
import { useToast } from "../../context/ToastContext";
import { Box, Chip, FOCUS, LateSkeleton, ScreenError } from "./WorkKit";

const BTN = `min-h-11 whitespace-nowrap rounded-lg border-[1.5px] border-[var(--a-rule)] px-3 text-[13px] font-semibold ${FOCUS}`;
const gb = (n) => { const b = Number(n) || 0; return b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : b >= 1e6 ? `${Math.round(b / 1e6)} MB` : `${Math.round(b / 1e3)} KB`; };
const when = (iso) => (iso ? new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "never");

export function ChannelsHealth() {
  const { addToast } = useToast();
  const read = useOpsPoll(() => crm.fetchOutreachHealth(), { key: "outreach-health", intervalMs: 120_000 });
  const boxes = useOpsPoll(() => crm.gmailMailboxes(), { key: "gmail-boxes", intervalMs: 300_000 });
  const [busy, setBusy] = useState("");
  const [box, setBox] = useState("");
  if (read.loading) return <LateSkeleton rows={4} label="Loading channel health" />;
  if (read.error) return <ScreenError title="Channel health didn’t load." error={read.error} onRetry={() => read.refetch()} />;
  const h = read.data || {};
  const st = h.storage || {};
  const p1 = h.pressone || {};
  const wa = h.whatsapp || {};
  const ai = h.call_ai || {};
  const admin = h.is_admin === true;
  const backfill = async () => {
    setBusy("backfill");
    try {
      const r = await crm.runPressOneBackfill();
      addToast({ variant: "success", title: r.finished ? "Back-fill finished" : r.paused ? "Back-fill waits for tomorrow" : "Back-fill ran", description: `${r.calls || 0} calls this run.` });
      read.refetch({ quiet: true });
    } catch (e) { addToast({ variant: "error", title: "Back-fill didn’t run", description: errorWords(e) }); }
    finally { setBusy(""); }
  };
  const switchInbox = async (on) => {
    setBusy("wa-live");
    try {
      await crm.setWhatsAppInboxLive(on);
      addToast({ variant: "success", title: on ? "WhatsApp inbox switched on" : "WhatsApp inbox switched off" });
      read.refetch({ quiet: true });
    } catch (e) { addToast({ variant: "error", title: "Not changed", description: errorWords(e) }); }
    finally { setBusy(""); }
  };
  const toggle = async (mailbox, enabled) => {
    try { await crm.gmailMailboxes(mailbox, enabled); boxes.refetch({ quiet: true }); setBox(""); }
    catch (e) { addToast({ variant: "error", title: "Not changed", description: errorWords(e) }); }
  };
  return (
    <>
      <Box title="Storage">
        <p data-health-storage="" className="flex flex-wrap gap-3 px-3 py-2 text-[13px]">
          <span><b>{gb(st.used_bytes)}</b> used</span>
          <span>{st.ceiling_bytes ? `ceiling ${gb(st.ceiling_bytes)}` : "No ceiling set: recordings wait until Seth sets one"}</span>
          <span>Recordings this month {gb(st.recordings_month_bytes)}</span>
          <span>{st.recordings_stored || 0} kept · {st.recordings_waiting || 0} waiting · {st.recordings_failed || 0} failed</span>
        </p>
      </Box>
      <Box title="Scheduled jobs" count={(h.cron || []).length}>
        {(h.cron || []).length === 0 ? <p className="p-3 text-[13px] text-[var(--a-text2)]">No outreach jobs are scheduled here.</p> : (h.cron || []).map((c) => (
          <p key={c.job} data-health-cron={c.job} className="flex flex-wrap items-center gap-2 px-3 py-2 text-[13px]">
            <b className="min-w-[14rem] break-words">{c.job}</b>
            <span>{c.schedule}</span>
            <Chip tone={!c.active ? "plain" : c.last_status === "failed" ? "due" : "live"}>{!c.active ? "Off" : c.last_status === "failed" ? "Last run failed" : c.last_status ? "Working" : "Not run yet"}</Chip>
            <span className="text-[var(--a-text2)]">last {when(c.last_at)}{c.failed_24h ? ` · ${c.failed_24h} failed in 24 h` : ""}</span>
          </p>
        ))}
      </Box>
      <Box title="PressOne calls">
        <div className="flex flex-wrap items-center gap-3 px-3 py-2 text-[13px]">
          <Chip tone={p1.mode === "process" ? "live" : "plain"}>{p1.mode === "process" ? "Logging calls" : "Capture only (switched on after the first capture)"}</Chip>
          <span>{p1.calls_30d || 0} calls in 30 days</span>
          <span>{p1.unlinked || 0} need linking</span>
          <span>Summaries {ai.on ? "on" : "off"} · {ai.waiting || 0} waiting · {ai.failed || 0} failed</span>
          {admin && !p1.backfill_done_at && <button type="button" data-pressone-backfill="" disabled={busy === "backfill"} onClick={backfill} className={`${BTN} ml-auto`}>{busy === "backfill" ? "Running…" : p1.backfill_started ? "Continue back-fill" : "Run 90-day back-fill"}</button>}
          {p1.backfill_done_at && <Chip tone="live">Back-fill done {when(p1.backfill_done_at)}</Chip>}
        </div>
      </Box>
      <Box title="Gmail mailboxes">
        {boxes.error ? <p className="p-3 text-[13px]">{errorWords(boxes.error)}</p> : (Array.isArray(boxes.data) ? boxes.data : []).map((b) => (
          <p key={b.mailbox} data-health-mailbox={b.mailbox} className="flex flex-wrap items-center gap-2 px-3 py-2 text-[13px]">
            <b className="min-w-0 break-all">{b.mailbox}</b>
            <Chip tone={b.enabled ? "live" : "plain"}>{b.enabled ? "On" : "Off"}</Chip>
            <span className="text-[var(--a-text2)]">{b.backfill_done ? "12 months loaded" : `${b.backfill_seen || 0} read so far`}{b.last_error ? ` · last error: ${b.last_error}` : ""}</span>
            {admin && <button type="button" onClick={() => toggle(b.mailbox, !b.enabled)} className={`${BTN} ml-auto`}>{b.enabled ? "Switch off" : "Switch on"}</button>}
          </p>
        ))}
        {admin && (
          <form className="flex flex-wrap items-center gap-2 px-3 py-2" onSubmit={(e) => { e.preventDefault(); if (box.trim()) void toggle(box.trim(), true); }}>
            <input type="email" value={box} onChange={(e) => setBox(e.target.value)} aria-label="Mingla mailbox" placeholder="name@usemingla.com"
              className="min-h-11 min-w-0 flex-1 rounded-lg border border-[var(--a-line)] bg-[var(--a-panel)] px-2.5 text-[14px]" />
            <button type="submit" className={BTN}>Add mailbox</button>
          </form>
        )}
      </Box>
      <Box title="WhatsApp">
        <div className="flex flex-col gap-2 px-3 py-2 text-[13px]">
          <span className="flex flex-wrap gap-2">
            <Chip tone={wa.inbox_live ? "live" : "plain"}>{wa.inbox_live ? "Inbox live" : "Not live until launch day"}</Chip>
            <Chip tone={wa.calls_live ? "live" : "plain"}>{wa.calls_live ? "Calls on" : "Calls off"}</Chip>
            {wa.disconnected && <Chip tone="due">Disconnected: {wa.disconnected_reason || "token refused"}</Chip>}
            {admin && (
              <button type="button" data-wa-inbox-live={wa.inbox_live ? "on" : "off"} disabled={busy === "wa-live"} onClick={() => switchInbox(!wa.inbox_live)}
                className={`${BTN} ml-auto disabled:opacity-50`}>{busy === "wa-live" ? "Saving…" : wa.inbox_live ? "Switch inbox off" : "Switch inbox on"}</button>
            )}
          </span>
          <span>Chat exports are imported in <a className="font-semibold underline" href="#/work-review?tab=tools">Work › Review › Tools</a>.</span>
        </div>
      </Box>
      <Box title="Webhooks, last 24 hours">
        {(h.webhooks || []).length === 0 ? <p className="p-3 text-[13px] text-[var(--a-text2)]">Nothing received.</p> : (h.webhooks || []).map((w) => (
          <p key={w.provider} data-health-webhook={w.provider} className="flex flex-wrap gap-3 px-3 py-2 text-[13px]"><b className="min-w-[8rem]">{w.provider}</b><span>{w.received} received</span><span>{w.refused} refused</span><span>{w.failed} failed</span></p>
        ))}
      </Box>
    </>
  );
}

/** S30.6, U8: one exported chat (.txt) at a time; it lands on the card with that number, or in Needs linking. */
export function WhatsAppImport() {
  const { addToast } = useToast();
  const [busy, setBusy] = useState(false);
  const [imp, setImp] = useState(null);
  const importFile = async (file) => {
    if (!file) return;
    setBusy(true);
    try {
      const text = await file.text();
      const r = await crm.importWhatsAppExport(file.name, text);
      setImp(r);
      addToast({ variant: "success", title: r.status === "needs_linking" ? "Imported: needs linking" : "Imported", description: `${r.added || 0} new lines of ${r.parsed || 0}.` });
    } catch (e) { addToast({ variant: "error", title: "Not imported", description: errorWords(e) }); }
    finally { setBusy(false); }
  };
  return (
    <div className="flex flex-col gap-2 text-[13px]">
      <p className="text-[var(--a-text2)]">Export a chat from the phone (without media or with it) and add the .txt here. Lines already imported are skipped, so the same file twice adds nothing.</p>
      <label className="flex flex-wrap items-center gap-2">
        <span className="font-semibold">Import a chat export (.txt)</span>
        <input type="file" accept=".txt,text/plain" data-wa-import="" disabled={busy} onChange={(e) => importFile(e.target.files?.[0])} className="text-[13px]" />
      </label>
      {imp && <span data-wa-import-result="">{imp.status === "needs_linking" ? "No card has this number: it is in Messages › WhatsApp › Needs linking." : "Added to the card's chat."} {imp.added || 0} new of {imp.parsed || 0} lines.</span>}
    </div>
  );
}
