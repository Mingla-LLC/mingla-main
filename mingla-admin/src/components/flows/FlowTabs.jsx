// #4847 S4 — the builder's other tabs: Where it shows, Ads and tracking,
// Preview, Publish, Results and History. The Build and Design tabs are in
// FlowBuilder. Nothing here switches an integration on: Ads and tracking only
// reads; Preview saves nothing; Publish asks the server and a reason.
import { useCallback, useMemo, useState } from "react";
import { History, Link2, RotateCcw } from "lucide-react";
import { Button } from "../ui/Button";
import { Badge } from "../ui/Badge";
import { Input, Select } from "../ui/Input";
import { LoadError } from "../ui/LoadError";
import { Skeleton } from "../ui/Skeleton";
import { useToast } from "../../context/ToastContext";
import { useServerRead } from "../../hooks/useServerRead";
import { formatDateTime } from "../../lib/formatters";
import { Panel, Seg } from "../forms/formsUi";
import { WhereTab as WebsiteWhere } from "../forms/WhereTab";
import { FormPreviewFrame } from "../forms/FormPreviewFrame";
import { CopyFormLink } from "../forms/OwnPageTab";
import { ReasonSheet } from "../work/WorkKit";
import { CardPicker } from "../messages/CardPicker";
import { ToolFollowOnPicker } from "./ToolFollowOnPicker";
import {
  LINK_CHANNELS, RESPONSE_STATE_WORDS, adEventsFor, compareDefinitions, describeProblems, entryWord, hasEntry, outreachUrl, ownPageSlug,
  previewDefFromFlow, setOwnPageSlug, slugify, toggleEntry,
} from "../../lib/flowsModel";
import { firstSaleByGrade, willItSend } from "../../services/flowsService";
import { firstSaleRows, willItSendRows } from "../../lib/flowsModel";
import { cardLinks, flowProblems, flowResults, flowVersions, issueCardLink, problemsOf, publishFlow, revokeCardLink, saveFlowDraft } from "../../services/flowsService";
import { formsErrorWords, googleConversionKinds } from "../../services/formsService";

// ── Where it shows ──────────────────────────────────────────────────────────
function OutreachLinks({ form, canIssue }) {
  const { addToast } = useToast();
  const [channel, setChannel] = useState("whatsapp");
  const [picking, setPicking] = useState(false);
  const [card, setCard] = useState(null);
  const [asking, setAsking] = useState(false);
  const [issued, setIssued] = useState(null);
  const links = useServerRead(useCallback(() => (card ? cardLinks(card.id) : Promise.resolve([])), [card]));
  const live = form.status === "live";
  const copy = async (text) => {
    try { await navigator.clipboard.writeText(text); addToast({ variant: "success", title: "Link copied." }); } catch { addToast({ variant: "error", title: "Couldn't copy. Select the link and copy it by hand." }); }
  };
  return (
    <Panel title="Outreach link for a card" data-outreach-links="">
      <p className="mb-3 text-sm text-[var(--color-text-secondary)]">Makes a link for one person, so their details come filled in (masked) and the answers land on their card. It works for 14 days.</p>
      {!live && <p className="mb-3 rounded-xl bg-[var(--a-soft)] px-3 py-2 text-sm text-[var(--a-text2)]">Publish the flow first. A link only works for a live flow.</p>}
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end">
        <div>
          <span className="mb-1.5 block text-[12.5px] font-semibold text-[var(--a-text2)]">Card</span>
          <Button variant="secondary" onClick={() => setPicking(true)} disabled={!canIssue}>{card ? card.name || "Chosen card" : "Pick a card"}</Button>
        </div>
        <Select label="Channel" value={channel} onChange={(e) => setChannel(e.target.value)} options={LINK_CHANNELS} />
        <Button icon={Link2} disabled={!canIssue || !live || !card} title={!canIssue ? "Ask an admin for the Hosts and creators area" : !live ? "Publish the flow first" : !card ? "Pick a card first" : undefined} onClick={() => setAsking(true)}>Make the link</Button>
      </div>
      {issued && (
        <div data-issued-link="" className="mt-3 grid gap-2 rounded-xl border border-[var(--a-line)] p-3">
          <p className="break-all font-mono text-[12.5px]">{issued.url}</p>
          <div className="flex flex-wrap items-center gap-2"><Button size="sm" onClick={() => copy(issued.url)}>Copy the link</Button><span className="text-xs text-[var(--a-text2)]">Shown once. Make another if you lose it.</span></div>
        </div>
      )}
      {card && (
        <div className="mt-3">
          <h4 className="mb-1 text-[12.5px] font-semibold uppercase tracking-wide text-[var(--a-text2)]">Links for this card</h4>
          {links.status === "loading" ? <Skeleton height={44} /> : links.status === "error" ? <LoadError message={formsErrorWords(links.error)} onRetry={links.retry} /> : (links.data || []).length === 0 ? <p className="text-sm text-[var(--color-text-tertiary)]">None yet.</p> : (
            <ul className="divide-y divide-[var(--a-line)]">
              {links.data.map((l) => (
                <li key={l.id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
                  <span className="min-w-0 flex-1 break-words">{l.flow_name} · {l.channel || "no channel"} · made {formatDateTime(l.created_at)}</span>
                  <Badge variant={l.active ? "live" : "draft"}>{l.revoked_at ? "Revoked" : l.used_at ? "Opened" : l.active ? "Waiting" : "Expired"}</Badge>
                  {l.active && <Button size="sm" variant="ghost" disabled={!canIssue} onClick={async () => { try { await revokeCardLink(l.id, "Revoked from the Flows builder"); links.retry(); } catch (e) { addToast({ variant: "error", title: formsErrorWords(e) }); } }}>Revoke</Button>}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      <CardPicker open={picking} title="Pick the card this link is for" onClose={() => setPicking(false)} onPick={async (c) => { setCard(c); setIssued(null); setPicking(false); }} />
      <ReasonSheet open={asking} title="Make a link for this card" intro="Say why, in a few words. It is kept in the card's history." saveLabel="Make the link" busyLabel="Making…"
        onCancel={() => setAsking(false)}
        onSave={async (reason) => {
          const res = await issueCardLink(form.id, card.id, channel, reason);
          setIssued({ url: outreachUrl(form.key, res.token), expires: res.expires_at });
          setAsking(false);
          links.retry();
        }} />
    </Panel>
  );
}

export function WhereShowsTab({ form, draft, edit, canEdit, canIssue }) {
  const slug = ownPageSlug(draft);
  const [text, setText] = useState(slug);
  return (
    <div className="grid gap-4" data-flow-where="">
      <Panel title="Own page">
        <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
          <Input label="Page address" value={text} disabled={!canEdit} placeholder={slugify(form.name)} helper={`usemingla.com/apply/${text || slugify(form.name) || "your-page"}`}
            onChange={(e) => { const v = slugify(e.target.value); setText(v); edit(setOwnPageSlug(draft, v)); }} />
          <CopyFormLink slug={slug} />
        </div>
        <p className="mt-2 text-xs text-[var(--a-text2)]">An old address keeps pointing here after you change it, and is never given to another flow.</p>
      </Panel>
      <Panel title="Other places">
        <div className="grid gap-1">
          {[["ad", "Meta ad"], ["qr", "QR code"], ["tool_report", "Tool report follow-on"], ["host_app", "Inside Mingla Host"]].map(([kind, label]) => (
            <label key={kind} className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" checked={hasEntry(draft, kind)} disabled={!canEdit} onChange={(e) => edit(toggleEntry(draft, kind, e.target.checked))} />{label}</label>
          ))}
          {hasEntry(draft, "tool_report") && <ToolFollowOnPicker form={form} canEdit={canEdit} />}
        </div>
      </Panel>
      <WebsiteWhere form={form} />
      <OutreachLinks form={form} canIssue={canIssue} />
    </div>
  );
}

// ── Ads and tracking ────────────────────────────────────────────────────────
export function AdsTab({ draft }) {
  const events = adEventsFor(draft);
  const google = useServerRead(useCallback(() => googleConversionKinds(), []));
  const others = useServerRead(useCallback(() => willItSend(), []));
  return (
    <div className="grid gap-4" data-flow-ads="">
      <Panel title="Events this flow would send">
        {events.length === 0 ? <p className="text-sm text-[var(--color-text-tertiary)]">Nothing to send yet. Add About you, graded Questions or a Booking.</p> : (
          <ul className="divide-y divide-[var(--a-line)]">
            {events.map((e) => <li key={`${e.step}-${e.event}`} className="py-2 text-sm"><b className="font-semibold">{e.event}</b> <span className="text-[var(--a-text2)]">· {e.label} · {e.note}</span></li>)}
          </ul>
        )}
      </Panel>
      <Panel title="Will it send?">
        <p className="mb-2 text-sm text-[var(--color-text-secondary)]">Read from the real settings. Nothing here switches anything on.</p>
        {google.status === "loading" ? <Skeleton height={60} /> : google.status === "error" ? <LoadError message={formsErrorWords(google.error)} onRetry={google.retry} /> : (
          <ul className="divide-y divide-[var(--a-line)]" data-will-it-send="">
            <li className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm"><span>Google Ads</span><Badge variant={google.data?.connected ? "live" : "draft"}>{google.data?.connected ? "Connected" : "Not connected"}</Badge></li>
            {Object.entries(google.data?.kinds || {}).map(([kind, v]) => (
              <li key={kind} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm"><span>Google: {kind.replace(/_/g, " ")}</span><Badge variant={v?.ready ? "live" : "draft"}>{v?.ready ? "Ready" : "Not set up"}</Badge></li>
            ))}
          </ul>
        )}
        {others.status === "loading" ? <Skeleton height={60} /> : others.status === "error" ? <LoadError message={formsErrorWords(others.error)} onRetry={others.retry} /> : (
          <ul className="divide-y divide-[var(--a-line)]" data-will-it-send-others="">
            {willItSendRows(others.data).map((r) => (
              <li key={r.id} data-send-row={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm"><span>{r.label}</span><Badge variant={r.ok ? "live" : "draft"}>{r.words}</Badge></li>
            ))}
          </ul>
        )}
        <p className="mt-2 text-xs text-[var(--a-text2)]">Yes or no only: no id or token is shown. Meta, TikTok and Reddit are set up in Ads.</p>
      </Panel>
    </div>
  );
}

// ── Preview ─────────────────────────────────────────────────────────────────
export function PreviewTab({ form, draft }) {
  const [entry, setEntry] = useState("own_page");
  const [grade, setGrade] = useState("A");
  const [device, setDevice] = useState("phone");
  const def = useMemo(() => previewDefFromFlow(draft, form.audience, form.name), [draft, form]);
  const path = useMemo(() => (draft.steps || []).filter((s) => s.type !== "route").map((s) => s.type).join(" → "), [draft]);
  return (
    <div className="grid gap-4" data-flow-preview="">
      <Panel title="Preview">
        <div className="flex flex-wrap items-end gap-3">
          <Select label="They come from" value={entry} onChange={(e) => setEntry(e.target.value)} options={["own_page", "ad", "qr", "outreach_link", "popup", "website_block"].map((k) => ({ value: k, label: entryWord(k) }))} />
          <Select label="Their grade" value={grade} onChange={(e) => setGrade(e.target.value)} options={[{ value: "A", label: "A" }, { value: "B", label: "B" }, { value: "C", label: "C" }]} />
          <Seg label="Device" value={device} onChange={setDevice} options={[{ id: "phone", label: "Phone" }, { id: "desktop", label: "Desktop" }]} />
        </div>
        <p className="mt-3 text-sm text-[var(--color-text-secondary)]">Coming from {entryWord(entry)} with grade {grade}, they would see: {path || "nothing yet"}. Nothing is saved and nothing is sent.</p>
      </Panel>
      <FormPreviewFrame form={{ id: form.id, key: form.key, name: form.name }} def={def} device={device} />
    </div>
  );
}

// ── Publish ─────────────────────────────────────────────────────────────────
export function PublishTab({ form, draft, rev, dirty, flush, canEdit, reload, onGoToStep }) {
  const { addToast } = useToast();
  const [asking, setAsking] = useState(false);
  const load = useCallback(async () => { if (dirty) await flush(); return flowProblems(draft, form.audience, true); }, [draft, form.audience, dirty, flush]);
  const read = useServerRead(load);
  const problems = describeProblems(read.data, draft);
  const blocked = read.status !== "ready" || problems.length > 0;
  return (
    <div className="grid gap-4" data-flow-publish="">
      <Panel title="Checks (from the server)">
        {read.status === "loading" ? <Skeleton height={80} /> : read.status === "error" ? <LoadError message={formsErrorWords(read.error)} onRetry={read.retry} /> : problems.length === 0 ? (
          <p className="text-sm text-[var(--color-text-primary)]" data-checks-pass="">Every check passes. This flow can go live.</p>
        ) : (
          <ul className="grid gap-2" data-checks-fail="">
            {problems.map((p, i) => (
              <li key={`${p.code}-${i}`} className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[var(--a-stop-bg)] px-3 py-2 text-sm text-[var(--a-stop-ink)]">
                <span>{p.stepLabel ? `${p.stepLabel}: ` : ""}{p.words}</span>
                {p.stepId && <Button size="sm" variant="secondary" onClick={() => onGoToStep(p.stepId)}>Go to the step</Button>}
              </li>
            ))}
          </ul>
        )}
      </Panel>
      <div className="flex flex-wrap items-center gap-2">
        <Button disabled={!canEdit || blocked} title={!canEdit ? "Ask an admin for the Website editor role" : blocked ? "Fix the checks first" : undefined} onClick={() => setAsking(true)}>Publish with a reason</Button>
        <Button variant="secondary" onClick={read.retry}>Check again</Button>
      </div>
      <ReasonSheet open={asking} title={form.status === "live" ? "Publish a new version" : "Publish this flow"} intro="Say what changed, in a few words. The reason is kept in History." saveLabel="Publish" busyLabel="Publishing…"
        onCancel={() => setAsking(false)}
        onSave={async (reason) => {
          try {
            const res = await publishFlow(form.id, rev, reason);
            addToast({ variant: "success", title: `Published version ${res.version}.` });
            setAsking(false);
            reload();
          } catch (e) {
            if (e.code === "22023" && /publish_check_failed/.test(e.message)) { read.retry(); throw new Error("Some checks failed. They are listed on this tab."); }
            throw new Error(formsErrorWords(e));
          }
        }} />
    </div>
  );
}

// ── Results ─────────────────────────────────────────────────────────────────
export function FlowResultsTab({ form }) {
  const [days, setDays] = useState(30);
  const read = useServerRead(useCallback(() => flowResults(form.id, days), [form.id, days]));
  const sales = useServerRead(useCallback(() => firstSaleByGrade(form.id, days), [form.id, days]));
  const r = read.data;
  const top = Math.max(1, ...(r?.funnel || []).map((f) => f.reached));
  return (
    <div className="grid gap-4" data-flow-results="">
      <Seg label="Period" value={days} onChange={setDays} options={[{ id: 7, label: "7 days" }, { id: 30, label: "30 days" }, { id: 90, label: "90 days" }]} />
      {read.status === "loading" ? <Skeleton height={200} rounded="16px" /> : read.status === "error" ? <LoadError message={formsErrorWords(read.error)} onRetry={read.retry} /> : (
        <>
          <Panel title={`Funnel by step · ${r.started} started`}>
            {(r.funnel || []).length === 0 ? <p className="text-sm text-[var(--color-text-tertiary)]">No steps yet.</p> : (
              <ol className="grid gap-2">
                {r.funnel.map((f) => (
                  <li key={f.step_id} className="grid gap-1 text-sm"><div className="flex justify-between gap-2"><span>{f.step_id} <span className="text-[var(--a-text2)]">({f.type})</span></span><span className="tabular-nums">{f.reached}</span></div>
                    <div className="h-2 rounded-full bg-[var(--a-soft)]"><div className="h-2 rounded-full bg-[var(--a-text)]" style={{ width: `${Math.round((f.reached / top) * 100)}%` }} /></div></li>
                ))}
              </ol>
            )}
          </Panel>
          <div className="grid gap-4 md:grid-cols-2">
            <Panel title="Grade split">
              <ul className="grid gap-1 text-sm">{Object.entries(r.grades || {}).map(([g, n]) => <li key={g} className="flex justify-between"><span>{g === "none" ? "Not graded" : `Grade ${g}`}</span><span className="tabular-nums">{n}</span></li>)}{Object.keys(r.grades || {}).length === 0 && <li className="text-[var(--color-text-tertiary)]">No responses yet.</li>}</ul>
            </Panel>
            <Panel title="By source">
              <ul className="grid gap-1 text-sm">{(r.by_source || []).map((s) => <li key={s.source} className="flex justify-between"><span>{s.source}</span><span className="tabular-nums">{s.responses}</span></li>)}{(r.by_source || []).length === 0 && <li className="text-[var(--color-text-tertiary)]">No responses yet.</li>}</ul>
            </Panel>
          </div>
          <Panel title="First sale by grade">
            <p className="mb-2 text-xs text-[var(--a-text2)]">Responses with a card, by the grade they got on the flow, and how many of those cards reached First sale or later.</p>
            {sales.status === "loading" ? <Skeleton height={80} /> : sales.status === "error" ? <LoadError message={formsErrorWords(sales.error)} onRetry={sales.retry} /> : (
              <ul className="grid gap-1 text-sm" data-first-sale="">
                {firstSaleRows(sales.data).map((x) => (
                  <li key={x.grade} data-first-sale-row={x.grade} className="flex flex-wrap justify-between gap-2"><span>{x.label}</span>
                    <span className="tabular-nums">{x.responses === 0 ? "No responses" : `${x.first_sale} of ${x.responses} (${x.rate}%)`}</span></li>
                ))}
              </ul>
            )}
          </Panel>
        </>
      )}
    </div>
  );
}

// ── History ─────────────────────────────────────────────────────────────────
export function HistoryTab({ form, draft, rev, canEdit, reload, onRestored }) {
  const { addToast } = useToast();
  const read = useServerRead(useCallback(() => flowVersions(form.id), [form.id]));
  const [compare, setCompare] = useState(null);
  const [restoring, setRestoring] = useState(null);
  const versions = read.data || [];
  return (
    <div className="grid gap-4" data-flow-history="">
      <Panel title="Versions">
        {read.status === "loading" ? <Skeleton height={120} /> : read.status === "error" ? <LoadError message={formsErrorWords(read.error)} onRetry={read.retry} /> : versions.length === 0 ? <p className="text-sm text-[var(--color-text-tertiary)]">Not published yet.</p> : (
          <ul className="divide-y divide-[var(--a-line)]">
            {versions.map((v) => (
              <li key={v.id} className="grid gap-1 py-3 text-sm">
                <div className="flex flex-wrap items-center gap-2"><b className="font-semibold">Version {v.version}</b>{v.is_live && <Badge variant="live">Live</Badge>}<span className="text-[var(--a-text2)]">{formatDateTime(v.published_at)} · {v.who || "someone"}</span></div>
                <p className="break-words text-[var(--color-text-secondary)]">“{v.reason || "No reason kept"}”</p>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="secondary" icon={History} onClick={() => setCompare(compare?.id === v.id ? null : v)}>{compare?.id === v.id ? "Hide changes" : "Compare with the draft"}</Button>
                  {v.is_flow === false ? <span className="text-xs text-[var(--a-text2)]" data-form-version="">The form as it was before the move. It stays live for visitors until this flow is switched over.</span>
                    : <Button size="sm" variant="secondary" icon={RotateCcw} disabled={!canEdit} onClick={() => setRestoring(v)}>Restore as draft</Button>}
                </div>
                {compare?.id === v.id && (
                  <ul className="mt-1 grid gap-1 rounded-xl bg-[var(--a-soft)] px-3 py-2" data-compare="">
                    {compareDefinitions(v.definition, draft).length === 0 ? <li>The draft is the same as this version.</li> : compareDefinitions(v.definition, draft).map((l) => <li key={l}>{l}</li>)}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        )}
      </Panel>
      <ReasonSheet open={Boolean(restoring)} title="Restore as the draft" intro="The draft becomes this version's content. Nothing goes live until you publish." saveLabel="Restore as draft" busyLabel="Restoring…"
        onCancel={() => setRestoring(null)}
        onSave={async (reason) => {
          try {
            await saveFlowDraft(form.id, rev, restoring.definition, `Restored version ${restoring.version}: ${reason}`.slice(0, 300));
            addToast({ variant: "success", title: `Version ${restoring.version} is the draft now.` });
            setRestoring(null);
            onRestored?.();
            reload();
          } catch (e) { throw new Error(e.code === "PT409" ? "Someone else changed this flow. Reload and try again." : formsErrorWords(e)); }
        }} />
    </div>
  );
}

export { problemsOf, RESPONSE_STATE_WORDS };
