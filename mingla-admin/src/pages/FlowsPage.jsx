// #4847 S4 — Admin › Outreach › Flows. Forms grown up: a flow is made of steps
// (About you, Questions, Route, Booking, Page, Hand-off) and shows on a page, a
// pop-up, an ad, a QR code or an outreach link. Tabs: All flows, Responses,
// Host types, Question sets, Calendars, Pages, Results. A flow opens its
// builder at #/flows/<id>?tab=<tab>. The old Forms, Grading and Booking
// addresses redirect here (lib/flowsModel.js, lib/adminRoutes.js).
//
// Host types, Question sets, Results (how grades turn out) and Calendars are
// the Grading and Booking screens themselves, shown here, so the work stays in
// one place and the roles stay the server's (CRM area; owners and admins).
import { useCallback, useEffect, useMemo, useState } from "react";
import { Archive, ArchiveRestore, Copy, Inbox, Pencil, Plus, Workflow } from "lucide-react";
import { PageHeader } from "../components/ui/PageHeader";
import { Button } from "../components/ui/Button";
import { Badge } from "../components/ui/Badge";
import { AlertCard, StatCard } from "../components/ui/Card";
import { formatDateTime } from "../lib/formatters";
import { Tabs } from "../components/ui/Tabs";
import { Modal, ModalBody, ModalFooter } from "../components/ui/Modal";
import { Input, Select } from "../components/ui/Input";
import { LoadError } from "../components/ui/LoadError";
import { Skeleton } from "../components/ui/Skeleton";
import { useToast } from "../context/ToastContext";
import { useAuth } from "../context/AuthContext";
import { useServerRead } from "../hooks/useServerRead";
import { ReadOnlyHint } from "../components/forms/formsUi";
import { CopyFormLink } from "../components/forms/OwnPageTab";
import { FlowBuilder } from "../components/flows/FlowBuilder";
import { ResponsesTab } from "../components/flows/ResponsesTab";
import { GradingSection } from "./GradingPage";
import { BookingCards } from "./BookingSettingsPage";
import { GoogleConversionsCard } from "../components/forms/GoogleConversionsCard";
import { STATUS_FILTERS, STATUS_PILL, archiveQuestion, ARCHIVED_TOAST, DUPLICATED_TOAST, TOOL_FORM_BADGE, TOOL_FORM_HINT, isToolForm } from "../lib/formsModel";
import {
  AD_GOALS, AUDIENCES, FLOW_STARTS, FLOWS_TABS, flowsHash, flowsRoute, flowsTabsFor, madeOfWords, notMovedWords, showsOnWords, startDefinition, slugify, switchWords,
} from "../lib/flowsModel";
import { archiveForm, duplicateForm, formsErrorWords, siteRefreshWarning } from "../services/formsService";
import { createFlow, listFlows, saveFlowDraft } from "../services/flowsService";
import { ReasonSheet } from "../components/work/WorkKit";

function useFlowsRoute() {
  const [route, setRoute] = useState(() => flowsRoute(window.location.hash));
  useEffect(() => {
    const on = () => setRoute(flowsRoute(window.location.hash));
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  const go = useCallback((id, tab, extra = {}) => {
    const next = flowsHash(id, tab, extra);
    if (window.location.hash !== next) window.location.hash = next;
  }, []);
  return [route, go];
}

function NewFlowDialog({ open, onClose, onCreated }) {
  const { addToast } = useToast();
  const [start, setStart] = useState("qualify_route");
  const [name, setName] = useState("");
  const [audience, setAudience] = useState("host");
  const [hostType, setHostType] = useState("");
  const [goal, setGoal] = useState("");
  const [error, setError] = useState("");
  const [asking, setAsking] = useState(false);
  const check = () => {
    if (name.trim().length < 2) { setError("Give it a name (2 to 80 characters)."); return; }
    setError("");
    setAsking(true);
  };
  return (
    <>
      <Modal open={open && !asking} onClose={onClose} title="New flow" size="md">
        <ModalBody>
          <div className="grid gap-4" data-new-flow="">
            <fieldset className="grid gap-2 sm:grid-cols-2">
              <legend className="mb-1 text-[12.5px] font-semibold text-[var(--a-text2)]">Start from</legend>
              {FLOW_STARTS.map((s) => (
                <label key={s.id} className={`flex min-h-11 cursor-pointer flex-col rounded-xl border-[1.5px] px-3 py-2 ${start === s.id ? "border-[var(--a-text)] bg-[var(--a-soft)]" : "border-[var(--a-line)]"}`}>
                  <span className="flex items-center gap-2 text-sm font-semibold"><input type="radio" name="flow-start" checked={start === s.id} onChange={() => setStart(s.id)} />{s.label}</span>
                  <span className="text-xs text-[var(--a-text2)]">{s.hint}</span>
                </label>
              ))}
            </fieldset>
            <Input label="Name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} error={error} placeholder="Hosts: qualify and book" />
            <div className="grid gap-3 sm:grid-cols-2">
              <Select label="Audience" value={audience} onChange={(e) => setAudience(e.target.value)} options={AUDIENCES} />
              <Select label="Ad goal" value={goal} onChange={(e) => setGoal(e.target.value)} options={AD_GOALS} />
            </div>
            {audience === "host" && <Input label="Host type (optional)" value={hostType} onChange={(e) => setHostType(e.target.value)} placeholder="For example Events" helper="Used to pick the question set later." />}
          </div>
        </ModalBody>
        <ModalFooter>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button onClick={check}>Create the draft</Button>
        </ModalFooter>
      </Modal>
      <ReasonSheet open={open && asking} title="Create this flow" intro="Say why, in a few words. It is kept in the history." saveLabel="Create the draft" busyLabel="Creating…"
        onCancel={() => setAsking(false)}
        onSave={async (reason) => {
          try {
            const made = await createFlow(name.trim(), audience, reason);
            const def = startDefinition(start, { audience, hostType: hostType.trim(), adGoal: goal });
            const slug = slugify(name);
            if (slug) def.entry_points = def.entry_points.map((e) => (e.kind === "own_page" ? { ...e, slug } : e));
            await saveFlowDraft(made.id, made.draft_rev, def, `Started from ${FLOW_STARTS.find((s) => s.id === start)?.label}`);
            setAsking(false);
            onCreated(made.id);
          } catch (e) {
            addToast({ variant: "error", title: formsErrorWords(e) });
            throw new Error(formsErrorWords(e));
          }
        }} />
    </>
  );
}

export function FlowsTable({ rows, canEdit, onEdit, onDuplicate, onArchive }) {
  if (!rows.length) {
    return (
      <div className="px-4 py-10 text-center" data-flows-empty="">
        <p className="font-semibold text-[var(--color-text-primary)]">Nothing here yet.</p>
        <p className="text-sm text-[var(--color-text-tertiary)]">Start a flow, or change the filter.</p>
      </div>
    );
  }
  return (
    <div className="overflow-x-auto">
      <table data-admin-table="" className="w-full border-collapse text-sm">
        <thead><tr>{["Flow", "Made of", "Shows on", "7 days", "Status", ""].map((h) => <th key={h} className="whitespace-nowrap border-b border-[var(--a-line)] bg-[var(--a-panel)] px-4 py-3 text-left font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-[var(--color-text-tertiary)]">{h}</th>)}</tr></thead>
        <tbody>
          {rows.map((f) => {
            const [variant, word] = STATUS_PILL[f.status] || ["draft", f.status];
            return (
              <tr key={f.id} data-flow-row={f.id} className="border-b border-[var(--a-line)] last:border-0">
                <td className="px-4 py-3.5">
                  <button type="button" title={f.name} onClick={() => onEdit(f.id)} className="block max-w-[26ch] truncate min-h-11 text-left font-semibold text-[var(--color-text-primary)] hover:underline">{f.name}</button>
                  {isToolForm(f) ? <span className="mt-0.5 inline-flex" title={TOOL_FORM_HINT} data-tool-form-badge=""><Badge variant="info">{TOOL_FORM_BADGE}</Badge></span>
                    : <div className="text-xs text-[var(--color-text-tertiary)]">{f.kind === "form" ? "A form, not a flow yet" : f.audience === "none" ? "No audience" : `${f.audience} flow`}</div>}
                  {f.kind === "form" && notMovedWords(f.not_moved) && <div className="mt-0.5 max-w-[34ch] text-xs text-[var(--a-text2)]" data-not-moved="">{notMovedWords(f.not_moved)}</div>}
                  {f.kind === "flow" && f.moved && !f.use_flow && <div className="mt-0.5 text-xs text-[var(--a-text2)]" data-shown-as-form="">Visitors see the form until it is switched over</div>}
                </td>
                <td className="px-4 py-3.5 text-[var(--a-text2)]">{madeOfWords(f.made_of)}</td>
                <td className="px-4 py-3.5"><span className="flex flex-wrap items-center gap-1">{showsOnWords(f.shows_on, f.home_page)}{f.shows_on?.includes("own_page") && f.key && <CopyFormLink slug={f.key} />}</span></td>
                <td className="px-4 py-3.5 tabular-nums">{f.subs_7d}</td>
                <td className="px-4 py-3.5"><Badge variant={variant}>{word}{f.live_version ? ` v${f.live_version}` : ""}</Badge></td>
                <td className="px-4 py-3.5">
                  <div className="flex justify-end gap-1">
                    <Button variant="ghost" size="sm" icon={Pencil} aria-label={`Edit ${f.name}`} title="Edit" onClick={() => onEdit(f.id)} />
                    <Button variant="ghost" size="sm" icon={Copy} aria-label={`Duplicate ${f.name}`} title={canEdit ? "Duplicate" : "Ask an admin for the Website editor role"} disabled={!canEdit} onClick={() => onDuplicate(f)} />
                    {f.status !== "archived" && <Button variant="ghost" size="sm" icon={Archive} aria-label={`Archive ${f.name}`} title={canEdit ? "Archive" : "Ask an admin for the Website editor role"} disabled={!canEdit} onClick={() => onArchive(f)} />}
                    {f.status === "archived" && <span className="inline-flex items-center gap-1 text-xs text-[var(--a-text2)]"><ArchiveRestore aria-hidden="true" className="h-4 w-4" />Archived</span>}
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

function AllFlows({ read, onOpen, setCreating, canEdit, retry }) {
  const { addToast } = useToast();
  const [filter, setFilter] = useState("all");
  const [archiving, setArchiving] = useState(null);
  const status = STATUS_FILTERS.find((s) => s.id === filter)?.status ?? null;
  const rows = (read.data?.rows || []).filter((r) => (status ? r.status === status : r.status !== "archived"));
  const kpis = read.data?.kpis || {};
  const duplicate = async (f) => {
    try { await duplicateForm(f.id); addToast({ variant: "success", title: DUPLICATED_TOAST }); retry(); } catch (e) { addToast({ variant: "error", title: formsErrorWords(e) }); }
  };
  const sw = switchWords(read.data?.switch);
  return (
    <div className="flex flex-col gap-6" data-flows-list="">
      {sw && (
        <section role="status" data-flows-switch={read.data.switch.on ? "on" : "off"} className="rounded-2xl border border-[var(--a-line)] bg-[var(--a-soft)] px-4 py-3">
          <div className="flex flex-wrap items-center gap-2"><b className="text-[15px] font-semibold text-[var(--color-text-primary)]">{sw.title}</b><Badge variant={read.data.switch.on ? "live" : "draft"}>{read.data.switch.on ? "On" : "Off"}</Badge></div>
          <p className="mt-1 text-sm text-[var(--color-text-secondary)]">{sw.body}</p>
          <p className="mt-1 text-sm text-[var(--color-text-secondary)]">{sw.who}</p>
          <p className="mt-1 text-xs text-[var(--a-text2)]">{sw.moved}</p>
        </section>
      )}
      {/* #4847 M60 (spec 8): the nightly card check. */}
      {(kpis.card_drift > 0 || kpis.ungraded > 0) && (
        <div data-card-drift="" className="flex flex-col gap-2">
          {kpis.card_drift > 0 && <AlertCard variant="error" title={`${kpis.card_drift} responses aren't on the card that holds their details. Checked ${kpis.checked_at ? formatDateTime(kpis.checked_at) : "recently"}.`} />}
          {kpis.ungraded > 0 && <AlertCard variant="error" title={`${kpis.ungraded} new cards were made without a grade. Checked ${kpis.checked_at ? formatDateTime(kpis.checked_at) : "recently"}.`} />}
        </div>
      )}
      {read.data?.is_admin && <GoogleConversionsCard />}
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {read.status === "loading" ? [0, 1, 2, 3].map((i) => <Skeleton key={i} height={128} rounded="16px" />) : (
          <>
            <StatCard icon={Workflow} label="Live" value={kpis.live ?? 0} />
            <StatCard icon={Inbox} label="Responses, 7 days" value={kpis.responses_7d ?? 0} />
            <StatCard icon={Inbox} label="Needs grading, 7 days" value={kpis.needs_grading_7d ?? 0} />
            <StatCard icon={Workflow} label="Flows and forms" value={kpis.flows ?? 0} />
          </>
        )}
      </div>
      <section className="overflow-hidden rounded-2xl border border-[var(--a-line)] bg-[var(--color-background-primary)] shadow-[var(--a-shadow)]">
        <div className="flex flex-wrap items-center gap-2 border-b border-[var(--a-line)] px-4 py-3">
          <h2 className="text-[15px] font-semibold text-[var(--color-text-primary)]">All flows</h2><span className="flex-1" />
          <div role="group" aria-label="Status" className="flex rounded-xl bg-[var(--a-soft)] p-1">
            {STATUS_FILTERS.map((s) => (
              <button key={s.id} type="button" aria-pressed={filter === s.id} onClick={() => setFilter(s.id)} className={`h-8 whitespace-nowrap rounded-[9px] px-3 text-sm font-medium ${filter === s.id ? "bg-[var(--a-panel)] text-[var(--a-text)] shadow-[0_1px_3px_rgba(20,20,19,.1)]" : "text-[var(--a-text2)]"}`}>{s.label}</button>
            ))}
          </div>
          <Button icon={Plus} onClick={() => setCreating(true)} disabled={!canEdit} title={canEdit ? undefined : "Ask an admin for the Website editor role"}>New flow</Button>
        </div>
        {read.status === "loading" ? <div className="space-y-px p-2">{[0, 1, 2, 3].map((i) => <Skeleton key={i} height={57} />)}</div>
          : read.status === "error" && !read.data ? <LoadError message={formsErrorWords(read.error)} onRetry={retry} className="m-4" />
            : <FlowsTable rows={rows} canEdit={canEdit} onEdit={(id) => onOpen(id, "build")} onDuplicate={duplicate} onArchive={setArchiving} />}
      </section>
      <Modal open={Boolean(archiving)} onClose={() => setArchiving(null)} title="Archive this flow?" size="sm" destructive>
        <ModalBody><p className="text-sm text-[var(--color-text-secondary)]">{archiving ? archiveQuestion(archiving.name) : ""}</p></ModalBody>
        <ModalFooter>
          <Button variant="secondary" onClick={() => setArchiving(null)}>Keep it</Button>
          <Button variant="danger" onClick={async () => { try { const { refreshed } = await archiveForm(archiving.id); if (refreshed) addToast({ variant: "success", title: ARCHIVED_TOAST }); else siteRefreshWarning(addToast, "Archived."); setArchiving(null); retry(); } catch (e) { addToast({ variant: "error", title: formsErrorWords(e) }); } }}>Archive</Button>
        </ModalFooter>
      </Modal>
    </div>
  );
}

function PagesTab({ rows, onOpen }) {
  const withPages = rows.filter((r) => r.shows_on?.includes("own_page") && r.status !== "archived");
  return (
    <section className="overflow-hidden rounded-2xl border border-[var(--a-line)] bg-[var(--color-background-primary)]" data-flows-pages="">
      <div className="border-b border-[var(--a-line)] px-4 py-3"><h2 className="text-[15px] font-semibold">Pages</h2></div>
      {withPages.length === 0 ? <p className="px-4 py-10 text-center text-sm text-[var(--color-text-tertiary)]">No flow has its own page yet. Turn one on in a flow's Where it shows tab.</p> : (
        <ul className="divide-y divide-[var(--a-line)]">
          {withPages.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm">
              <button type="button" title={r.name} className="block max-w-[26ch] truncate min-h-11 text-left font-semibold hover:underline" onClick={() => onOpen(r.id, "where")}>{r.name}</button>
              <span className="text-[var(--a-text2)]">usemingla.com/apply/{r.key}</span><CopyFormLink slug={r.key} /><span className="flex-1" /><Badge variant={(STATUS_PILL[r.status] || ["draft"])[0]}>{(STATUS_PILL[r.status] || [null, r.status])[1]}</Badge>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function FlowsPage() {
  const [route, go] = useFlowsRoute();
  const { access } = useAuth();
  const read = useServerRead(useCallback(() => listFlows(null), []));
  const [creating, setCreating] = useState(false);
  const tabs = useMemo(() => flowsTabsFor(access), [access]);
  if (route.id) return <FlowBuilder flowId={route.id} tab={route.tab || "build"} onTab={(t) => go(route.id, t)} onBack={() => go(null, null)} />;
  const allowed = tabs.map((t) => t.id);
  const tab = allowed.includes(route.tab) ? route.tab : (allowed[0] || "flows");
  const canEdit = Boolean(read.data?.can_edit);
  const params = route.params;
  const setParams = (obj) => { const next = flowsHash(null, tab, obj); if (window.location.hash !== next) window.location.hash = next; };
  const gradingSet = (patch) => { const q = new URLSearchParams(params); for (const [k, v] of Object.entries(patch)) { if (v == null || v === "") q.delete(k); else q.set(k, v); } window.location.hash = flowsHash(null, tab, Object.fromEntries(q)); };
  const view = params.get("view");
  return (
    <div className="flex min-w-0 flex-col gap-6" data-flows-page="">
      <PageHeader title="Flows" description="What people go through on usemingla.com, in ads and on a call: the steps, the questions, the calendar, and who follows up."
        tabs={<Tabs tabs={FLOWS_TABS.filter((t) => allowed.includes(t.id))} activeTab={tab} onChange={(t) => go(null, t)} />} />
      {!canEdit && read.data && tab === "flows" && <ReadOnlyHint />}
      {tab === "flows" && <AllFlows read={read} onOpen={go} setCreating={setCreating} canEdit={canEdit} retry={read.retry} />}
      {tab === "responses" && <ResponsesTab params={params} setParams={setParams} flows={read.data?.rows || []} />}
      {tab === "host-types" && <GradingSection tab="icps" params={params} set={gradingSet} />}
      {tab === "question-sets" && <GradingSection tab={view === "bank" ? "bank" : view === "ungraded" ? "ungraded" : "rubrics"} params={params} set={gradingSet} />}
      {tab === "calendars" && <BookingCards />}
      {tab === "pages" && <PagesTab rows={read.data?.rows || []} onOpen={go} />}
      {tab === "results" && (
        <div className="flex flex-col gap-6">
          <FlowsTable rows={(read.data?.rows || []).filter((r) => r.status !== "archived")} canEdit={false} onEdit={(id) => go(id, "results")} onDuplicate={() => {}} onArchive={() => {}} />
          <GradingSection tab={view === "doors" ? "doors" : "outcomes"} params={params} set={gradingSet} />
        </div>
      )}
      <NewFlowDialog open={creating} onClose={() => setCreating(false)} onCreated={(id) => { setCreating(false); go(id, "build"); }} />
    </div>
  );
}
