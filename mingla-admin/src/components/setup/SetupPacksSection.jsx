// Issue #4847 B2 (design screen 17): Work › Settings › Setup packs. Where the standard lives.
//   One pack per ICP and variant, plus Default. The items (standard ones from the shared item library, or a custom
//   item; reorder within a section; Needed / Optional / Optional, off by default), the email words (subject,
//   headline, the words before and after the one dark button, with merge fields incl. {setup_link}), the reminder
//   email, the WhatsApp templates and their approval state, the reminder days, a preview, and Publish (a new version;
//   requests already sent keep theirs) with the history of who published what. Anyone on the team edits and
//   publishes (Seth, 12 Dec); every pack starts as a draft. "Run reminders now" runs the reminder sweep by hand.
import { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, X } from "lucide-react";
import { Button } from "../ui/Button";
import { useToast } from "../../context/ToastContext";
import { errorWords } from "../../lib/crmModel";
import { blockId } from "../../lib/emailDocument";
import { CUSTOM_KINDS, KIND_WORDS, SECTION_WORDS, SETUP_TOKENS, TEMPLATE_STATE_WORDS, dayWords, itemsForSave, moveItem, newCustomItem } from "../../lib/setupModel";
import { getSetupPack, listSetupPacks, previewSetupPack, publishSetupPack, runSetupSweep, saveSetupPack, setTemplateState } from "../../services/setupService";
import { EmailBodyEditor } from "../email/EmailBodyEditor";
import { TokenLine } from "../email/TokenLine";
import { Box, Chip, FOCUS, LateSkeleton, ScreenError } from "../work/WorkKit";

const INPUT = `min-h-11 rounded-lg border border-[var(--a-line)] bg-[var(--a-panel)] px-2 text-[14px] font-normal ${FOCUS}`;
const LABEL = "flex flex-col gap-1.5 text-[13px] font-semibold text-[var(--a-ink)]";
const TABS = [["items", "Items"], ["email", "Email"], ["reminder", "Reminder email"], ["whatsapp", "WhatsApp"], ["reminders", "Reminders"], ["preview", "Preview"], ["history", "History"]];
const withIds = (doc) => (doc || []).map((b) => ({ ...b, id: b.id || blockId() }));
const noIds = (doc) => (doc || []).map((b) => { const c = { ...b }; delete c.id; return c; });

function Words({ value, onChange, label }) {
  const before = useRef(null);
  const after = useRef(null);
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {/* #4847 M44: short codes are chips; a click on one sets the words used when it is blank. */}
      <div className={LABEL}><span>Subject</span><TokenLine label="Subject" className={INPUT} maxLength={200} value={value.subject} tokens={SETUP_TOKENS} fallbacks onChange={(text) => onChange({ ...value, subject: text })} /></div>
      <div className={LABEL}><span>Headline</span><TokenLine label="Headline" className={INPUT} maxLength={120} value={value.headline} tokens={SETUP_TOKENS} fallbacks onChange={(text) => onChange({ ...value, headline: text })} /></div>
      <div className={LABEL}>Before the button
        <EmailBodyEditor ref={before} value={value.before} tokens={SETUP_TOKENS} fallbacks onChange={(next) => onChange({ ...value, before: typeof next === "function" ? next(value.before) : next })} />
      </div>
      <label className={LABEL}>Button words<input className={INPUT} maxLength={40} value={value.button} onChange={(e) => onChange({ ...value, button: e.target.value })} /></label>
      <div className={LABEL}>After the button
        <EmailBodyEditor ref={after} value={value.after} tokens={SETUP_TOKENS} fallbacks onChange={(next) => onChange({ ...value, after: typeof next === "function" ? next(value.after) : next })} />
      </div>
      <p className="text-[12.5px] text-[var(--a-text2)]">Insert adds a short code: {SETUP_TOKENS.map((t) => t.label).join(", ")}. The button always goes to their own setup link. {label === "request" ? "The pack's sections and counts show above the button." : ""} A blank one stops the send, unless you click it and give words to use instead.</p>
    </div>
  );
}

function Editor({ packId, onSaved }) {
  const { addToast } = useToast();
  const [read, setRead] = useState({ loading: true });
  const [draft, setDraft] = useState(null);
  const [dirty, setDirty] = useState(false);
  const [tab, setTab] = useState("items");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [addKey, setAddKey] = useState("");
  const [custom, setCustom] = useState({ label: "", kind: "text", section: "offering" });
  const [preview, setPreview] = useState(null);
  const load = () => getSetupPack(packId).then((d) => {
    setRead({ data: d });
    const e = d.editing;
    setDraft({ items: e.items, email: { ...e.email, before: withIds(e.email.before), after: withIds(e.email.after) },
      reminder: { ...e.reminder, before: withIds(e.reminder.before), after: withIds(e.reminder.after) }, whatsapp: e.whatsapp,
      reminders: { days: (e.reminders.days || []).join(", "), call_day: e.reminders.call_day ?? "" } });
    setDirty(false);
  }).catch((e) => setRead({ error: e }));
  useEffect(() => { load(); }, [packId]); // eslint-disable-line react-hooks/exhaustive-deps

  const d = read.data;
  const library = d?.library || [];
  const missing = library.filter((i) => !(draft?.items || []).some((x) => x.key === i.key));
  if (read.loading) return <LateSkeleton label="Loading the pack" />;
  if (read.error) return <ScreenError title="Couldn’t load the pack" error={read.error} onRetry={load} />;
  const change = (patch) => { setDraft((x) => ({ ...x, ...patch })); setDirty(true); };
  const setItem = (key, patch) => change({ items: draft.items.map((i) => (i.key === key ? { ...i, ...patch } : i)) });
  const payload = () => ({
    items: itemsForSave(draft.items),
    email: { ...draft.email, before: noIds(draft.email.before), after: noIds(draft.email.after) },
    reminder: { ...draft.reminder, before: noIds(draft.reminder.before), after: noIds(draft.reminder.after) },
    whatsapp: draft.whatsapp,
    reminders: { days: String(draft.reminders.days).split(/[,\s]+/).filter(Boolean).map(Number), call_day: draft.reminders.call_day === "" ? null : Number(draft.reminders.call_day) },
  });
  const save = async () => {
    setBusy(true);
    try { await saveSetupPack(packId, payload()); addToast({ variant: "success", title: "Draft saved", description: "Publish it to use these words for new requests." }); await load(); onSaved(); return true; }
    catch (e) { addToast({ variant: "error", title: "Not saved", description: errorWords(e) }); return false; }
    finally { setBusy(false); }
  };
  const publish = async () => {
    if (dirty && !(await save())) return;
    setBusy(true);
    try { const r = await publishSetupPack(packId, note); setNote(""); addToast({ variant: "success", title: `Published v${r.pack.version}`, description: "New requests use it. Requests already sent keep theirs." }); await load(); onSaved(); }
    catch (e) { addToast({ variant: "error", title: "Not published", description: errorWords(e) }); }
    finally { setBusy(false); }
  };
  const showPreview = async (kind) => {
    setPreview({ loading: true });
    const words = kind === "reminder" ? draft.reminder : draft.email;
    const summary = ["page", "offering", "team"].map((s) => ({ label: SECTION_WORDS[s] === "First offering" ? "Your first offering" : SECTION_WORDS[s] === "Team" ? "Your team" : "Your page", count: draft.items.filter((i) => i.section === s && !i.off && i.kind !== "pointer").length })).filter((l) => l.count);
    try { setPreview({ kind, data: await previewSetupPack({ ...words, before: noIds(words.before), after: noIds(words.after) }, kind === "request" ? summary : [], kind) }); }
    catch (e) { setPreview({ error: errorWords(e) }); }
  };
  const pack = d.pack;
  const nextVersion = d.editing.draft ? d.editing.version : (pack.version || 0) + 1;
  return (
    <div data-setup-pack-editor={packId} className="flex min-w-0 flex-col gap-3">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <h2 className="text-[17px] font-semibold text-[var(--a-ink)]">{pack.label}</h2>
        <Chip tone={pack.status === "live" ? "live" : "plain"}>{pack.status === "live" ? `Live v${pack.version}` : "Draft"}</Chip>
        {d.editing.draft && pack.status === "live" && <Chip dashed>Draft v{d.editing.version} not published</Chip>}
        {dirty && <Chip tone="due">Unsaved changes</Chip>}
        <span className="text-[12.5px] text-[var(--a-text2)]">ICP {pack.icp_label || "any without its own pack"} · {pack.open_requests} open request{pack.open_requests === 1 ? "" : "s"}{pack.version ? ` on v${pack.version}` : ""}</span>
        <span className="ml-auto flex flex-wrap gap-2">
          <Button variant="secondary" size="sm" className="min-h-11" disabled={busy || !dirty} onClick={save}>Save draft</Button>
          <Button size="sm" className="min-h-11 whitespace-nowrap" data-setup-publish="" disabled={busy || (!dirty && !d.editing.draft)} onClick={publish}>Publish v{nextVersion}</Button>
        </span>
      </div>
      <label className="flex min-w-0 flex-col gap-1 text-[12.5px] text-[var(--a-text2)]">Note for the version (optional)
        <input className={INPUT} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} placeholder="What changed" />
      </label>
      <div role="tablist" aria-label="Pack" className="flex gap-1 overflow-x-auto border-b-[1.5px] border-[var(--a-rule)]">
        {TABS.map(([id, w]) => (
          <button key={id} role="tab" type="button" aria-selected={tab === id} onClick={() => { setTab(id); if (id === "preview") showPreview("request"); }}
            className={`min-h-11 shrink-0 px-3 text-[13.5px] font-semibold ${tab === id ? "border-b-[3px] border-[var(--a-ink)] text-[var(--a-ink)]" : "text-[var(--a-text2)]"} ${FOCUS}`}>{w}{id === "items" ? ` · ${draft.items.length}` : ""}</button>
        ))}
      </div>
      {tab === "items" && (
        <div className="flex min-w-0 flex-col gap-3">
          <ul className="flex min-w-0 flex-col divide-y divide-[var(--a-line)] rounded-xl border border-[var(--a-line)]">
            {draft.items.map((i) => (
              <li key={i.key} data-pack-item={i.key} className="flex min-w-0 flex-wrap items-center gap-2 px-3 py-2">
                <span className="flex gap-1">
                  <button type="button" aria-label={`Move ${i.label} up`} onClick={() => change({ items: moveItem(draft.items, i.key, -1) })} className={`grid h-9 w-9 place-items-center rounded-lg border border-[var(--a-line)] ${FOCUS}`}><ArrowUp aria-hidden="true" className="h-4 w-4" /></button>
                  <button type="button" aria-label={`Move ${i.label} down`} onClick={() => change({ items: moveItem(draft.items, i.key, 1) })} className={`grid h-9 w-9 place-items-center rounded-lg border border-[var(--a-line)] ${FOCUS}`}><ArrowDown aria-hidden="true" className="h-4 w-4" /></button>
                </span>
                <span className="min-w-[10rem] flex-1">
                  <span className="block text-[14px] font-semibold text-[var(--a-ink)]">{i.label}{i.custom ? " · custom" : ""}</span>
                  <span className="block text-[12px] text-[var(--a-text2)]">{SECTION_WORDS[i.section]} · {KIND_WORDS[i.kind]} · {i.lands_in?.words || (i.custom ? "A note and a Library file" : "")}</span>
                </span>
                {i.kind === "pointer" ? <Chip>Pointer · never collected</Chip> : (
                  <select aria-label={`${i.label}: needed or optional`} className={`${INPUT} min-h-9 text-[13px]`} value={i.required ? "needed" : i.off ? "off" : "optional"}
                    onChange={(e) => setItem(i.key, { required: e.target.value === "needed", off: e.target.value === "off" })}>
                    <option value="needed">Needed</option><option value="optional">Optional</option><option value="off">Optional · off by default</option>
                  </select>
                )}
                <button type="button" aria-label={`Remove ${i.label}`} onClick={() => change({ items: draft.items.filter((x) => x.key !== i.key) })} className={`grid h-9 w-9 place-items-center rounded-lg ${FOCUS}`}><X aria-hidden="true" className="h-4 w-4" /></button>
              </li>
            ))}
          </ul>
          <div className="flex min-w-0 flex-wrap items-end gap-2">
            <label className={LABEL}>Add standard item
              <select className={INPUT} value={addKey} onChange={(e) => setAddKey(e.target.value)}>
                <option value="">Pick from the item library…</option>
                {missing.map((i) => <option key={i.key} value={i.key}>{i.label} ({SECTION_WORDS[i.section]})</option>)}
              </select>
            </label>
            <Button variant="secondary" size="sm" className="min-h-11" disabled={!addKey} onClick={() => { const i = library.find((x) => x.key === addKey); change({ items: [...draft.items, { ...i, required: false, off: false, custom: false }] }); setAddKey(""); }}>Add</Button>
          </div>
          <div className="flex min-w-0 flex-wrap items-end gap-2">
            <label className={LABEL}>Add custom item<input className={INPUT} maxLength={80} value={custom.label} placeholder="What to ask for" onChange={(e) => setCustom({ ...custom, label: e.target.value })} /></label>
            <label className={LABEL}>Type<select className={INPUT} value={custom.kind} onChange={(e) => setCustom({ ...custom, kind: e.target.value })}>{CUSTOM_KINDS.map((k) => <option key={k} value={k}>{KIND_WORDS[k]}</option>)}</select></label>
            <label className={LABEL}>Section<select className={INPUT} value={custom.section} onChange={(e) => setCustom({ ...custom, section: e.target.value })}>{["page", "offering", "team"].map((s) => <option key={s} value={s}>{SECTION_WORDS[s]}</option>)}</select></label>
            <Button variant="secondary" size="sm" className="min-h-11" disabled={!custom.label.trim()} onClick={() => { const n = newCustomItem(custom.label, custom.kind, custom.section); if (draft.items.some((x) => x.key === n.key)) return; change({ items: [...draft.items, n] }); setCustom({ label: "", kind: "text", section: "offering" }); }}>Add custom</Button>
          </div>
          <p className="text-[12.5px] text-[var(--a-text2)]">A custom item lands as a note and a Library file. No item may ask for bank details: payouts are set up in the Host app.</p>
        </div>
      )}
      {tab === "email" && <Words value={draft.email} label="request" onChange={(v) => change({ email: v })} />}
      {tab === "reminder" && <Words value={draft.reminder} label="reminder" onChange={(v) => change({ reminder: v })} />}
      {tab === "whatsapp" && (
        <div className="flex min-w-0 flex-col gap-3">
          {[["request_template", "Setup request template"], ["reminder_template", "Reminder template"]].map(([k, w]) => {
            const name = draft.whatsapp[k];
            const t = d.templates[name];
            return (
              <div key={k} className="flex min-w-0 flex-col gap-1.5 rounded-xl border border-[var(--a-line)] p-3">
                <label className={LABEL}>{w}<input className={INPUT} value={name} onChange={(e) => change({ whatsapp: { ...draft.whatsapp, [k]: e.target.value.trim() } })} /></label>
                {t ? (
                  <>
                    <p className="whitespace-pre-wrap text-[13px] text-[var(--a-text2)]">{t.body} · button “{t.button}” · {t.category}</p>
                    <label className="flex flex-wrap items-center gap-2 text-[13px]">Approval state
                      <select className={`${INPUT} min-h-9`} value={t.state} onChange={async (e) => {
                        try { await setTemplateState(name, e.target.value); load(); } catch (err) { addToast({ variant: "error", title: "Not saved", description: errorWords(err) }); }
                      }}>{Object.entries(TEMPLATE_STATE_WORDS).map(([v, x]) => <option key={v} value={v}>{x}</option>)}</select>
                      <span className="text-[12px] text-[var(--a-text2)]">Meta’s own status wins once the templates sync. Submitting them to Meta is Seth’s.</span>
                    </label>
                  </>
                ) : <p className="text-[12.5px] text-[var(--a-text2)]">Not one of the two setup templates.</p>}
              </div>
            );
          })}
        </div>
      )}
      {tab === "reminders" && (
        <div className="flex min-w-0 flex-wrap gap-3">
          <label className={LABEL}>Reminder days (after sending)<input className={INPUT} value={draft.reminders.days} onChange={(e) => change({ reminders: { ...draft.reminders, days: e.target.value } })} placeholder="3, 7" /></label>
          <label className={LABEL}>Call task on day<input className={INPUT} inputMode="numeric" value={draft.reminders.call_day} onChange={(e) => change({ reminders: { ...draft.reminders, call_day: e.target.value.replace(/[^0-9]/g, "") } })} placeholder="10" /></label>
          <p className="w-full text-[12.5px] text-[var(--a-text2)]">A reminder goes when the page was not opened or is under half done, by the channels the request went by. They stop when the host replies, a call reaches them, or setup is complete. The link renews to 30 days on any host activity; 3 days before it expires the owner gets a task.</p>
        </div>
      )}
      {tab === "preview" && (
        <div className="flex min-w-0 flex-col gap-2">
          <div className="flex gap-2">
            <Button variant="secondary" size="sm" className="min-h-11" onClick={() => showPreview("request")}>Setup email</Button>
            <Button variant="secondary" size="sm" className="min-h-11" onClick={() => showPreview("reminder")}>Reminder email</Button>
          </div>
          {preview?.loading && <p className="text-[13px] text-[var(--a-text2)]">Rendering…</p>}
          {preview?.error && <p role="alert" className="text-[13px] text-[var(--color-error-700)]">{preview.error}</p>}
          {preview?.data && (
            <>
              <p className="text-[13px]"><span className="text-[var(--a-text2)]">Subject </span>{preview.data.subject} <span className="text-[var(--a-text2)]">· shown with example values (Ada, Lantern Room)</span></p>
              <div className="grid min-w-0 gap-2 lg:grid-cols-[minmax(0,1fr)_340px]">
                <iframe title="Pack email preview" sandbox="allow-popups" srcDoc={preview.data.html} className="h-[480px] w-full rounded-lg border-0 bg-white" />
                <div className="flex min-h-[200px] flex-col justify-end rounded-lg bg-[var(--a-well)] p-3"><p className="whitespace-pre-wrap rounded-lg bg-[var(--a-panel)] px-3 py-2 text-[13px] text-[var(--a-ink)]">{preview.data.whatsapp}</p></div>
              </div>
            </>
          )}
        </div>
      )}
      {tab === "history" && (
        <Box title="Published versions" count={d.history.length}>
          {d.history.length === 0 ? <p className="p-3 text-[14px] text-[var(--a-text2)]">Not published yet. The words wait for approval.</p> : d.history.map((h) => (
            <p key={h.version} className="p-3 text-[13px] text-[var(--a-text2)]"><b className="text-[var(--a-ink)]">v{h.version}</b> · published by {h.published_by_name} · {dayWords(h.published_at)} · {h.requests} request{h.requests === 1 ? "" : "s"}{h.note ? ` · “${h.note}”` : ""}</p>
          ))}
          {d.editing.draft && <p className="p-3 text-[13px] text-[var(--a-text2)]">Draft v{d.editing.version} · last edited by {d.editing.updated_by_name} · {dayWords(d.editing.updated_at)}</p>}
        </Box>
      )}
    </div>
  );
}

export function SetupPacksSection() {
  const { addToast } = useToast();
  const [read, setRead] = useState({ loading: true });
  const [pick, setPick] = useState("");
  const [sweeping, setSweeping] = useState(false);
  const load = () => listSetupPacks().then((d) => { setRead({ data: d }); setPick((p) => p || d.packs[0]?.id || ""); }).catch((e) => setRead({ error: e }));
  useEffect(() => { load(); }, []);
  if (read.loading) return <LateSkeleton label="Loading the setup packs" />;
  if (read.error) return <ScreenError title="Couldn’t load the setup packs" error={read.error} onRetry={load} />;
  const packs = read.data.packs;
  const sweep = async () => {
    setSweeping(true);
    try { const r = await runSetupSweep(); addToast({ variant: "success", title: `Reminders: ${r.sent} sent`, description: `${r.reminders} due · ${r.call_tasks} call task${r.call_tasks === 1 ? "" : "s"} · ${r.expiry_tasks} expiry task${r.expiry_tasks === 1 ? "" : "s"}` }); }
    catch (e) { addToast({ variant: "error", title: "The reminder run failed", description: errorWords(e) }); }
    finally { setSweeping(false); }
  };
  return (
    <div data-setup-packs="" className="grid min-w-0 gap-4 lg:grid-cols-[16rem_minmax(0,1fr)]">
      {/* Seth 13 Dec: the pack list stays put and fits the screen; only the pack's details scroll. */}
      <div data-sticky-list="" className="flex min-w-0 flex-col gap-2 lg:sticky lg:top-3 lg:max-h-[calc(100dvh-7rem)] lg:self-start lg:overflow-y-auto">
        <Box title="Setup packs" count={packs.length}>
          {packs.map((p) => (
            <button key={p.id} type="button" data-pack-row={p.id} aria-current={pick === p.id ? "true" : undefined} onClick={() => setPick(p.id)}
              className={`flex min-h-11 w-full min-w-0 items-center gap-2 px-3 py-2 text-left ${pick === p.id ? "bg-[var(--a-well)]" : ""} ${FOCUS}`}>
              <span className="min-w-0 flex-1 truncate text-[14px] font-semibold text-[var(--a-ink)]">{p.label}</span>
              <Chip tone={p.status === "live" ? "live" : "plain"}>{p.status === "live" ? `v${p.version}` : "Draft"}</Chip>
            </button>
          ))}
        </Box>
        <Button variant="secondary" size="sm" className="min-h-11" disabled={sweeping} onClick={sweep}>{sweeping ? "Running…" : "Run reminders now"}</Button>
        <p className="text-[12px] text-[var(--a-text2)]">Reminders run on their own every few minutes once the outreach runner is on. This runs them now.</p>
      </div>
      {pick ? <Editor key={pick} packId={pick} onSaved={load} /> : null}
    </div>
  );
}
