// Issue #4847: Work › Settings › Email senders. The shared From addresses everyone may use for a card email
// (like info@usemingla.com). Owners and admins add, rename, switch on or off and remove them; everyone else
// sees the list read-only. People can always send from their own usemingla.com address, never anyone else's.
import { useState } from "react";
import { Button } from "../ui/Button";
import { useToast } from "../../context/ToastContext";
import { useOpsPoll } from "../../hooks/useOpsWork";
import * as crm from "../../services/crmService";
import { errorWords, parseServerError } from "../../lib/crmModel";
import { Box, Chip, FOCUS, LateSkeleton, ScreenError } from "./WorkKit";

const INPUT = `min-h-11 rounded-lg border border-[var(--a-line)] bg-[var(--a-panel)] px-2 text-[14px] font-normal ${FOCUS}`;

/** The server's own sentence when it sent one ("invalid_address: Use an address on usemingla.com…"). */
function senderErrorWords(e) {
  if (e?.name === "CrmError" && e.token !== "unknown" && e.token !== "network" && /\s/.test(e.message || "")) return e.message;
  return parseServerError(e).message || errorWords(e);
}

export function EmailSendersSection() {
  const { addToast } = useToast();
  const read = useOpsPoll(() => crm.fetchEmailSenders(), { key: "email-senders", intervalMs: 300_000 });
  const [address, setAddress] = useState("");
  const [label, setLabel] = useState("Mingla");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const data = read.data;
  const can = !!data?.can_manage;
  const shared = data?.shared || [];
  const run = async (key, task, done) => {
    setBusy(key); setError("");
    try { await task(); read.refetch({ quiet: true }); addToast({ variant: "success", title: done }); return true; }
    catch (e) { setError(senderErrorWords(e)); return false; }
    finally { setBusy(""); }
  };
  const add = async (e) => {
    e.preventDefault();
    const a = address.trim().toLowerCase();
    if (!a) return;
    if (await run("add", () => crm.setEmailSender(a, { label: label.trim() || "Mingla", enabled: true }), `${a} can now be used by everyone`)) {
      setAddress(""); setLabel("Mingla");
    }
  };
  return (
    <div data-email-senders="" className="flex min-w-0 flex-col gap-4">
      <p className="text-[13px] text-[var(--a-text2)]">Everyone can send from these. People can also send from their own address, never someone else's.</p>
      {read.loading ? <LateSkeleton label="Loading the email senders" /> : read.error ? <ScreenError title="Couldn’t load the email senders" error={read.error} onRetry={read.refetch} /> : (
        <>
          <Box title="Shared addresses" count={shared.length}>
            {shared.length === 0 ? <p className="p-3 text-[14px] text-[var(--a-text2)]">No shared address yet. Until one is added, people send from their own address.</p> : shared.map((s) => (
              <div key={s.address} data-email-sender={s.address} className="flex min-w-0 flex-wrap items-center gap-2 p-3">
                <span className="min-w-[160px] flex-1 break-words text-[14px]"><b className="text-[var(--a-ink)]">{s.label}</b> <span className="text-[var(--a-text2)]">&lt;{s.address}&gt;</span></span>
                {s.enabled ? <Chip tone="live">On</Chip> : <Chip>Off</Chip>}
                {can && (
                  <span className="flex flex-wrap gap-1">
                    <Button variant="secondary" size="sm" className="min-h-11" disabled={!!busy}
                      data-help={s.enabled ? "Stop offering this address as a From. Emails already sent from it are not affected." : "Offer this address as a From to everyone again."}
                      onClick={() => run(`t:${s.address}`, () => crm.setEmailSender(s.address, { enabled: !s.enabled }), s.enabled ? `${s.address} is off` : `${s.address} is on`)}>
                      {s.enabled ? "Switch off" : "Switch on"}
                    </Button>
                    <Button variant="secondary" size="sm" className="min-h-11" disabled={!!busy}
                      data-help="Take this address off the list. Nobody can pick it as a From any more."
                      onClick={() => run(`r:${s.address}`, () => crm.setEmailSender(s.address, { remove: true }), `${s.address} removed`)}>
                      Remove
                    </Button>
                  </span>
                )}
              </div>
            ))}
          </Box>
          {can ? (
            <form onSubmit={add} className="flex min-w-0 flex-wrap items-end gap-2">
              <label className="flex min-w-[220px] flex-1 flex-col gap-1.5 text-[13px] font-semibold text-[var(--a-ink)]">Address
                <input data-email-sender-address="" type="email" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="info@usemingla.com" className={INPUT}
                  data-help="A Mingla mailbox (on usemingla.com) everyone may send card emails from. It must be a real Gmail mailbox, not a group." />
              </label>
              <label className="flex w-[180px] flex-col gap-1.5 text-[13px] font-semibold text-[var(--a-ink)]">Name shown
                <input data-email-sender-label="" value={label} maxLength={60} onChange={(e) => setLabel(e.target.value)} className={INPUT}
                  data-help="The sender name people see next to the address, unless the mailbox's Gmail settings give one." />
              </label>
              <Button type="submit" className="min-h-11" disabled={!address.trim() || !!busy}
                data-help="Add this address to the From list for everyone.">+ Add address</Button>
            </form>
          ) : <p className="text-[13px] text-[var(--a-text2)]">Only owners and admins change this list.</p>}
          {error && <p role="alert" className="text-[13px] text-[var(--color-error-700)]">{error}</p>}
          <p className="text-[13px] text-[var(--a-text2)]">Your own address: {data?.own?.allowed ? <b className="text-[var(--a-ink)]">{data.own.address}</b> : "not on usemingla.com, so you send from a shared address."}</p>
        </>
      )}
    </div>
  );
}
