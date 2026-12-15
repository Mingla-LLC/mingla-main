// #4571 W3: the Work section of a host or creator card, fed by
// crm_record_work (every open or recently closed card and subtask that points
// at the record; for hosts also what To do read). Before: Issue #4270 (Wave 2) — the first block of a host card: To do. The open
// Work cards for this host (any host record of its brand), oldest due first,
// each with its due date (red when late), owners, Send/Spend/Publish tag and
// "Host sees" when the host can see it on their plan. "+ Add work item"
// opens a short form: what, assignees, watchers, due, Files link and "Host
// can see this task on their plan" (off by default, D4). Mingla writes the
// card's instructions and done means (C-6); staff can edit them on the card.
import { useEffect, useMemo, useRef, useState } from "react";
import { CalendarDays, CornerDownLeft, Eye, Link2, Paperclip, Plus, Search, Users, X } from "lucide-react";
import { Popover } from "../ops/Popover";
import { OwnerFaces } from "./RecordCard";
import { Button } from "../ui/Button";
import { SideLink } from "../ui/PanelStack";
import { Avatars } from "../ops/OpsChip";
import { FixesList } from "../ops/FixesList";
import { PeopleField } from "../people/PeopleField";
import { OWNERS_HINT, WATCHERS_HINT, lastOwnerWords, lastWatcherWords } from "../../lib/peopleField";
import { useToast } from "../../context/ToastContext";
import { usePeopleDirectory } from "../../hooks/usePeopleDirectory";
import { dueChoices } from "../../lib/crmModel";
import * as ops from "../../services/opsService";
import { linkWorkToRecord, unlinkWorkFromRecord, workPickerRows, workStatusWords } from "../../lib/recordWorkLinks";
import { demoTag } from "../../lib/demoTaskModel";
import {
  dayLabel,
  isTagged,
  opsErrorWords,
  personReasonLabel,
  quickAddItem,
  quickAddProblems,
  requestKey,
  sortColumn,
  todayIso,
} from "../../lib/opsModel";

const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-brand-700)] focus-visible:ring-offset-2";
const WORDS = "break-normal [overflow-wrap:normal] hyphens-none";
const LABEL = "text-[11px] font-semibold uppercase tracking-wide text-[var(--color-text-tertiary)]";
const INPUT = `min-h-11 w-full rounded-lg border border-[var(--gray-300)] bg-[var(--color-background-primary)] px-3 text-[13px] text-[var(--color-text-primary)] disabled:opacity-60 ${FOCUS}`;

function emptyForm(owners, me = "", today = todayIso()) {
  // #4571: every owner of the host card to start with (up to 10).
  // #4847 (Seth 11 Dec): quick add starts ready to send: due tomorrow, you
  // watching (or owning, when the card has no owner yet).
  const o = (owners || []).slice(0, 10);
  const own = o.length ? o : [me].filter(Boolean);
  const tomorrow = dueChoices(today)[1]?.value || "";
  return { title: "", owners: own, watchers: me && !own.includes(me) ? [me] : [], due: tomorrow, filesUrl: "", hostSees: false };
}

/**
 * One open card: title, due chip, owners, tag, Host sees. Opens the card over
 * the record panel (PanelStack, "Back to <record>"). #4571 design v5: Unlink
 * sits beside the row (never inside the link), refused for a closed card.
 */
export function HostToDoRow({ card, today = todayIso(), onUnlink = null, unlinking = false, disabled = false }) {
  const done = card.status === "done";
  const late = !done && card.due_on && String(card.due_on).slice(0, 10) < today;
  const TAG = "shrink-0 whitespace-nowrap rounded-full px-1.5 py-px text-[10.5px] font-semibold";
  // #4847 M28: a demo's Confirm / Reconfirm task shows a Demo tag and the call time (team time).
  const demo = demoTag(card.demo);
  return (
    <span className="group relative flex min-w-0 items-center">
      <SideLink
        side={{ kind: "card", id: card.id }}
        href={`#/work-board?card=${card.id}`}
        data-host-todo={card.id}
        className={`flex min-h-10 w-full min-w-0 items-center gap-2.5 rounded-lg px-2 py-1.5 hover:bg-[var(--gray-50)] ${onUnlink ? "pr-9" : ""} ${FOCUS}`}
      >
        <span aria-hidden="true" className={`grid h-4 w-4 shrink-0 place-items-center rounded-full border-[1.5px] ${done ? "border-[var(--color-success-600)] bg-[var(--color-success-600)]" : card.status === "doing" ? "border-[var(--color-brand-500)] bg-[linear-gradient(90deg,var(--color-brand-500)_50%,transparent_50%)]" : late ? "border-[var(--color-error-500)]" : "border-[var(--gray-400)]"}`} />
        <span className={`min-w-0 flex-1 truncate text-[13px] text-[var(--color-text-primary)] ${demo ? "min-w-[7rem]" : ""} ${done ? "line-through opacity-60" : ""}`} title={card.title}>
          {card.parent_number ? <span className="mr-1 text-[var(--color-text-tertiary)]">↳ #{card.parent_number}</span> : card.number ? <span className="mr-1 tabular-nums text-[var(--color-text-tertiary)]">#{card.number}</span> : null}
          {card.title}
        </span>
        {demo && <span data-demo-tag="" data-demo-time={demo.time || undefined} data-help={demo.help} className={`${TAG} tabular-nums bg-[var(--color-info-50)] text-[var(--color-info-700)]`}>{demo.label}</span>}
        {isTagged(card) && <span className={`${TAG} bg-[var(--color-brand-50)] text-[var(--color-brand-700)]`}>{personReasonLabel(card)}</span>}
        {card.on_brand_plan && <span data-host-sees="" data-help="The host sees this task on their plan in the Host app." className={`${TAG} bg-[var(--color-success-50)] text-[var(--color-success-700)]`}>Host sees</span>}
        {card.brand_plan_source === "host_app" && <span data-from-host-app="" className={`${TAG} bg-[var(--color-info-50)] text-[var(--color-info-700)]`}>From Host app</span>}
        {card.auto && <span data-auto="" data-help={done ? undefined : "Auto: the next-action engine made this task. It closes by itself when it's done; push it to a new time instead of deleting it."} className={`${TAG} bg-[var(--gray-100)] text-[var(--color-text-secondary)]`}>Auto</span>}
        {done && card.auto && card.close_reason && <span data-closed-by="" className="min-w-0 shrink truncate text-[11.5px] text-[var(--color-text-tertiary)]">{String(card.close_reason).replace(/^Closed by: /, "Closed by itself · ")}</span>}
        {done && <span className="sr-only">Done</span>}
        {card.status === "doing" && <span className="sr-only">In progress</span>}
        {card.due_on && !done && (
          <span className={`shrink-0 whitespace-nowrap text-[11.5px] font-semibold tabular-nums ${late ? "text-[var(--color-error-700)]" : "text-[var(--color-text-tertiary)]"}`}>
            {late ? "Late · " : ""}{dayLabel(card.due_on)}
          </span>
        )}
        {(card.owners || []).length
          ? <Avatars people={card.owners} />
          : <span className={`${TAG} bg-[var(--color-error-50)] text-[var(--color-error-700)]`}>No owner</span>}
      </SideLink>
      {onUnlink && !card.auto && (
        <button type="button" data-unlink-work={card.id} disabled={disabled || unlinking || done}
          title={done ? "A closed card's links can't change" : undefined}
          data-help={done ? undefined : "Unlink: the task stays on the Work board, just not on this card."}
          aria-label={`Unlink card ${card.number ?? ""}, ${card.title}`} onClick={() => onUnlink(card)}
          className={`absolute right-1 grid h-7 w-7 place-items-center rounded-md text-[var(--color-text-tertiary)] opacity-0 hover:bg-[var(--gray-100)] hover:text-[var(--color-text-primary)] focus-visible:opacity-100 group-hover:opacity-100 disabled:hidden max-sm:opacity-100 ${unlinking ? "opacity-100" : ""} ${FOCUS}`}>
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      )}
    </span>
  );
}

/**
 * #4571 design v5: "Link existing work". Searches Work cards with
 * ops_link_search('card', q) (by #number or title) and shows the open ones
 * with their number, title, status and owners (from the Work list for the
 * same words). Picking one links it to this record (lib/recordWorkLinks.js).
 */
export function WorkLinkPicker({ record, linkedIds, online, busyId, onPick, onClose }) {
  const [q, setQ] = useState("");
  const [found, setFound] = useState({ query: null, rows: [], error: null });
  const seq = useRef(0);
  const query = q.trim().replace(/^#/, "");
  useEffect(() => {
    if (query.length < 2 && !/^\d+$/.test(query)) return undefined;
    const mine = ++seq.current;
    const timer = setTimeout(async () => {
      try {
        const [search, open] = await Promise.all([
          ops.searchLinks("card", query),
          ops.listBoardWork({ q: query, status: ["todo", "doing", "person"], limit: 20 }),
        ]);
        if (mine === seq.current) setFound({ query, rows: workPickerRows(search?.results, open?.cards, linkedIds), error: null });
      } catch (error) {
        if (mine === seq.current) setFound({ query, rows: [], error });
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [query]); // eslint-disable-line react-hooks/exhaustive-deps
  const current = found.query === query;
  const short = query.length < 2 && !/^\d+$/.test(query);
  return (
    <div data-work-link-picker="" className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-[var(--gray-300)] bg-[var(--color-background-primary)] shadow-[var(--shadow-md)]">
      <label className="flex min-w-0 items-center gap-2 border-b border-[var(--gray-200)] px-3" htmlFor={`work-link-${record.id}`}>
        <Search aria-hidden="true" className="h-4 w-4 shrink-0 text-[var(--color-text-tertiary)]" />
        <span className="sr-only">Find a Work card by number or title</span>
        <input id={`work-link-${record.id}`} type="search" autoFocus autoComplete="off" value={q} disabled={!online}
          placeholder="Find a Work card by #number or title" onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onClose(); } }}
          className="min-h-11 w-full min-w-0 bg-transparent text-[13.5px] text-[var(--color-text-primary)] outline-none" />
      </label>
      <div aria-live="polite" className="max-h-64 min-w-0 overflow-y-auto">
        {short ? (
          <p className="px-3 py-3 text-[13px] text-[var(--color-text-tertiary)]">Type a card number or at least 2 letters of its title.</p>
        ) : !current ? (
          <p className="px-3 py-3 text-[13px] text-[var(--color-text-tertiary)]">Searching…</p>
        ) : found.error ? (
          <p role="alert" className="px-3 py-3 text-[13px] text-[var(--color-error-700)]">Couldn’t search Work. {opsErrorWords(found.error)}</p>
        ) : found.rows.length === 0 ? (
          <p className="px-3 py-3 text-[13px] text-[var(--color-text-tertiary)]">No open Work card matches that isn’t already linked here.</p>
        ) : (
          <ul className="min-w-0">
            {found.rows.map((r) => (
              <li key={r.id} className="border-t border-[var(--gray-200)] first:border-t-0">
                <button type="button" data-work-pick={r.id} disabled={!online || !!busyId} onClick={() => onPick(r)}
                  className={`flex min-h-11 w-full min-w-0 items-center gap-2.5 px-3 py-2 text-left hover:bg-[var(--gray-50)] disabled:opacity-60 ${FOCUS}`}>
                  <span className="shrink-0 font-mono text-[12px] tabular-nums text-[var(--color-text-tertiary)]">#{r.number}</span>
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className={`text-[13px] font-medium text-[var(--color-text-primary)] ${WORDS}`}>{r.title}</span>
                    <span className="flex flex-wrap items-center gap-1.5 text-[12px] text-[var(--color-text-tertiary)]">
                      {workStatusWords(r.status) && <span className="rounded bg-[var(--gray-100)] px-1.5 py-px text-[11px] font-semibold text-[var(--color-text-secondary)]">{workStatusWords(r.status)}</span>}
                      {r.due_on ? <span>Due {dayLabel(r.due_on)}</span> : <span>No due date</span>}
                    </span>
                  </span>
                  {r.owners.length > 0 ? <Avatars people={r.owners} /> : <span className="shrink-0 text-[11px] text-[var(--color-text-tertiary)]">No owner</span>}
                  {busyId === r.id && <span className="sr-only">Linking…</span>}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="flex justify-end border-t border-[var(--gray-200)] px-2 py-1">
        <Button variant="ghost" size="sm" className="min-h-11" onClick={onClose}>Done</Button>
      </div>
    </div>
  );
}

/**
 * `prefill` (#4270 W7, Brand groups): { key, title }; a new key opens the
 * Add work item form with that title (Host can see stays off).
 */
export function HostToDoSection({ record, read, online, onAdded, onLinksChanged = null, prefill = null, plan = null }) {
  const isCreator = record?.pipeline === "creators";
  const { addToast } = useToast();
  const directory = usePeopleDirectory();
  const team = directory.people;
  const me = directory.me || "";
  const id = record?.id;
  const defaultOwners = useMemo(() => (record?.owners || []).slice(), [record?.owners]);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState(() => emptyForm(defaultOwners));
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState(null);
  const keyRef = useRef({ key: null, value: null });
  const today = todayIso();
  // #4571 design v5: link an existing Work card, and unlink one, from here.
  const [picking, setPicking] = useState(false);
  const [linkBusy, setLinkBusy] = useState("");
  const name = record?.name || "this card";
  const linkPicked = async (pick) => {
    if (!online || linkBusy) return;
    setLinkBusy(pick.id);
    try {
      const res = await linkWorkToRecord(ops, pick.id, record);
      addToast({ variant: res.already ? "info" : "success", title: res.already ? `Card ${pick.number} is already linked to ${name}` : `Linked card ${pick.number} to ${name}` });
      setPicking(false);
      onLinksChanged?.();
    } catch (error) {
      addToast({ variant: "error", title: `Card ${pick.number ?? ""} not linked`, description: opsErrorWords(error) });
    } finally {
      setLinkBusy("");
    }
  };
  const unlink = async (card) => {
    if (!online || linkBusy) return;
    setLinkBusy(card.id);
    try {
      await unlinkWorkFromRecord(ops, card.id, record);
      addToast({ variant: "success", title: `Unlinked card ${card.number ?? ""} from ${name}` });
      onLinksChanged?.();
    } catch (error) {
      addToast({ variant: "error", title: `Card ${card.number ?? ""} not unlinked`, description: opsErrorWords(error) });
    } finally {
      setLinkBusy("");
    }
  };

  const data = read?.data;
  // #4571 W3: crm_record_work's rows, open first (the server's order), then those closed in the last 14 days.
  const all = Array.isArray(data?.cards) ? data.cards.filter(Boolean) : [];
  const cards = sortColumn(all.filter((c) => c.status !== "done"), "todo");
  const closed = all.filter((c) => c.status === "done");
  const doneCount = closed.length;
  const problems = quickAddProblems(form, today, (email) => (team || []).find((p) => p.email === email)?.name || email);
  const problemFor = (field) => (tried ? problems.find((p) => p.field === field)?.message || "" : "");
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const fid = (key) => `host-todo-${id}-${key}`;

  const fresh = () => emptyForm(defaultOwners, me, today);
  const open = () => { if (adding) return; setForm((f) => ({ ...fresh(), title: f.title })); setTried(false); setRefused(null); setAdding(true); };
  const cancel = () => { setAdding(false); setTried(false); setRefused(null); setForm(fresh()); };
  const prefillKey = prefill?.key || "";
  useEffect(() => {
    if (!prefillKey || !prefill) return;
    setForm({ ...emptyForm(defaultOwners, me, today), title: String(prefill.title || "").slice(0, 160) });
    setTried(false); setRefused(null); setAdding(true);
  }, [prefillKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const submit = async (e) => {
    e.preventDefault();
    setTried(true);
    if (!online || busy || problems.length) return;
    const item = quickAddItem({ ...form, recordId: id, linkKind: isCreator ? "creator" : "host" });
    const value = JSON.stringify(item);
    if (keyRef.current.value !== value) keyRef.current = { key: requestKey("web_host_todo"), value };
    setBusy(true);
    try {
      const answer = await ops.addWork([item], keyRef.current.key);
      const row = answer?.results?.[0];
      if (row?.status === "added") {
        keyRef.current = { key: null, value: null };
        const names = (row.card?.owners || []).map((o) => o.name).filter(Boolean);
        addToast({ variant: "success", title: `Added. Card ${row.card?.number ?? ""} is in To do for ${names.length ? names.join(", ") : "its owners"}.` });
        setAdding(false);
        setRefused(null);
        setForm(fresh());
        onAdded?.(row.card);
      } else {
        // What was typed stays; the list says what to fix.
        setRefused(row || { status: "refused", fixes: [] });
      }
    } catch (error) {
      addToast({ variant: "error", title: "Work item not added", description: opsErrorWords(error) });
    } finally {
      setBusy(false);
    }
  };

  const fixes = refused?.status === "refused" ? refused.fixes || [] : [];
  const firstProblem = tried ? problems[0]?.message || "" : "";
  const bad = (field) => !!problemFor(field);
  const nameOf = (email) => (team || []).find((p) => p.email === email)?.name || email;
  const dueLabel = dueChoices(today).find((c) => c.value === form.due)?.label || (form.due ? dayLabel(form.due) : "Due");
  const CHIP = (on, warn) => `inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-[12px] font-medium transition-colors max-sm:h-11 ${warn ? "border-[var(--color-error-500)] text-[var(--color-error-700)]" : on ? "border-[var(--gray-300)] bg-[var(--gray-50)] text-[var(--color-text-primary)]" : "border-[var(--gray-200)] text-[var(--color-text-secondary)] hover:bg-[var(--gray-50)]"}`;
  return (
    <section aria-labelledby={`host-todo-${id}`} data-host-section="todo" className="flex min-w-0 flex-col gap-1.5">
      <h3 id={`host-todo-${id}`} className="flex min-w-0 items-center justify-between gap-2 text-[14px] font-semibold text-[var(--color-text-primary)]">
        <span className="min-w-0" data-help={`Tasks on the Work board that point at this ${isCreator ? "creator" : "host"}. Open one to work on it there.`}>
          {plan ? "Tasks and plans" : "Tasks"}{!read?.loading && data && <span className="text-[12.5px] font-medium text-[var(--color-text-tertiary)]"> · {cards.length} open{doneCount ? ` · ${doneCount} done lately` : ""}</span>}
        </span>
        <Button variant="ghost" size="sm" className="h-8 shrink-0 px-2 text-[12.5px] max-sm:min-h-11" icon={Link2} data-link-work="" aria-expanded={picking} disabled={!online}
          data-help="Attach a task that's already on the Work board to this card." onClick={() => setPicking((x) => !x)}>Link a task</Button>
      </h3>
      {picking && (
        <WorkLinkPicker record={record} linkedIds={all.map((c) => c.id)} online={online} busyId={linkBusy}
          onPick={linkPicked} onClose={() => setPicking(false)} />
      )}
      {read?.loading ? (
        <div role="status" className="flex flex-col gap-1"><span className="sr-only">Loading this card’s work…</span><div className="h-9 animate-pulse rounded-lg bg-[var(--gray-100)]" /><div className="h-9 animate-pulse rounded-lg bg-[var(--gray-100)]" /></div>
      ) : read?.error && !data ? (
        <div className="flex min-w-0 flex-wrap items-center gap-2 text-[13px] text-[var(--color-error-700)]">
          <span className={`min-w-0 ${WORDS}`}>Couldn’t load the work for {record?.name || "this card"}. {opsErrorWords(read.error)}</span>
          <Button variant="secondary" size="sm" className="min-h-11" onClick={read.retry}>Try again</Button>
        </div>
      ) : all.length > 0 ? (
        <ul className="-mx-2 flex min-w-0 flex-col">
          {[...cards, ...closed].map((c) => <li key={c.id} className="min-w-0"><HostToDoRow card={c} today={today} onUnlink={unlink} unlinking={linkBusy === c.id} disabled={!online || (!!linkBusy && linkBusy !== c.id)} /></li>)}
        </ul>
      ) : null}

      {/* #4847 (Seth 11 Dec): one line adds a task; its details are chips that open small menus. */}
      <form data-host-add-form="" onSubmit={submit} noValidate
        className={`min-w-0 rounded-xl border transition-[border-color,box-shadow] ${adding ? "border-[var(--gray-300)] bg-[var(--color-background-primary)] shadow-[0_1px_3px_rgba(0,0,0,0.06)]" : "border-dashed border-[var(--gray-300)] hover:border-[var(--gray-400)]"}`}
        onKeyDown={(e) => { if (e.key === "Escape" && adding && !e.defaultPrevented) { e.preventDefault(); e.stopPropagation(); cancel(); } }}>
        <label htmlFor={fid("title")} className="flex min-h-10 min-w-0 items-center gap-2.5 px-3">
          <Plus className={`h-4 w-4 shrink-0 ${adding ? "text-[var(--color-brand-700)]" : "text-[var(--color-text-tertiary)]"}`} aria-hidden="true" />
          <span className="sr-only">New task</span>
          <input id={fid("title")} maxLength={160} value={form.title} disabled={busy || !online}
            placeholder={all.length ? "Add a task" : `Add the first task for this ${isCreator ? "creator" : "host"}`}
            aria-invalid={bad("title") || undefined} aria-describedby={firstProblem ? fid("err") : undefined}
            onFocus={open} onChange={(e) => { if (!adding) open(); set({ title: e.target.value }); }}
            className="h-10 min-w-0 flex-1 bg-transparent text-[13.5px] text-[var(--color-text-primary)] outline-none placeholder:text-[var(--color-text-tertiary)]" />
          {adding && form.title.trim() && <CornerDownLeft className="h-3.5 w-3.5 shrink-0 text-[var(--color-text-tertiary)]" aria-label="Press Enter to add" />}
        </label>
        {adding && (
          <div className="flex min-w-0 flex-wrap items-center gap-1.5 border-t border-[var(--gray-100)] px-2.5 py-2">
            <Popover label="Due" dataAttr="task-due" width="w-44" help="When it's due."
              buttonClassName={CHIP(!!form.due, bad("due_on"))}
              button={<><CalendarDays className="h-3.5 w-3.5" aria-hidden="true" />{dueLabel}</>}>
              {(close) => dueChoices(today).map((c) => (
                <button key={c.value} type="button" aria-pressed={form.due === c.value} onClick={() => { set({ due: c.value }); close(); }}
                  className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left hover:bg-[var(--gray-50)] ${form.due === c.value ? "font-semibold text-[var(--color-text-primary)]" : "text-[var(--color-text-secondary)]"}`}>
                  {c.label}<span className="text-[11.5px] tabular-nums text-[var(--color-text-tertiary)]">{dayLabel(c.value)}</span>
                </button>
              ))}
            </Popover>
            <Popover label="Owners" dataAttr="task-owners" width="w-72" help={`Who does it: ${form.owners.map(nameOf).join(", ") || "nobody yet"}.`}
              buttonClassName={CHIP(form.owners.length > 0, bad("owners"))}
              button={form.owners.length ? <><OwnerFaces emails={form.owners} team={team} max={3} /><span className="sr-only">Owners</span></> : <><Users className="h-3.5 w-3.5" aria-hidden="true" />Owner</>}>
              <div className="p-1.5"><PeopleField id={fid("owners")} label="Owners" max={10} min={1} minWords={lastOwnerWords} hint={OWNERS_HINT} value={form.owners} team={team} me={me} suggested={defaultOwners} exclude={form.watchers} onChange={(owners) => set({ owners })} /></div>
            </Popover>
            <Popover label="Watching" dataAttr="task-watchers" width="w-72" help={`Kept in the loop: ${form.watchers.map(nameOf).join(", ") || "nobody yet"}.`}
              buttonClassName={CHIP(form.watchers.length > 0, bad("watchers"))}
              button={<><Eye className="h-3.5 w-3.5" aria-hidden="true" />{form.watchers.length ? <>{form.watchers.length}<span className="sr-only"> watching</span></> : "Add a watcher"}</>}>
              <div className="p-1.5"><PeopleField id={fid("watchers")} label="Watching" max={10} hint={WATCHERS_HINT} minWords={lastWatcherWords} value={form.watchers} team={team} me={me} suggested={[me].filter(Boolean)} exclude={form.owners} onChange={(watchers) => set({ watchers })} /></div>
            </Popover>
            <Popover label="Files link" dataAttr="task-files" width="w-72" help="Link a file or folder for this task (optional)."
              buttonClassName={CHIP(!!form.filesUrl.trim(), bad("files_url"))}
              button={<><Paperclip className="h-3.5 w-3.5" aria-hidden="true" /><span className={form.filesUrl.trim() ? "" : "sr-only"}>File</span></>}>
              <div className="p-1.5">
                <input id={fid("files")} type="url" inputMode="url" maxLength={2000} value={form.filesUrl} disabled={busy} placeholder="https:// a Drive or Dropbox link" aria-label="Files link"
                  onChange={(e) => set({ filesUrl: e.target.value })} className={INPUT} />
              </div>
            </Popover>
            {!isCreator && (
              <button type="button" role="switch" aria-checked={form.hostSees} id={fid("host-sees")} disabled={busy} onClick={() => set({ hostSees: !form.hostSees })}
                data-help="Show this task to the host on their plan in the Host app. Off: only the team sees it."
                className={CHIP(form.hostSees, false) + (form.hostSees ? " !border-[var(--color-success-500)] !bg-[var(--color-success-50)] !text-[var(--color-success-700)]" : "")}>
                Host sees
              </button>
            )}
            <span className="ml-auto flex items-center gap-1">
              <Button type="button" variant="ghost" size="sm" className="h-7 px-2 max-sm:h-11" disabled={busy} onClick={cancel}>Cancel</Button>
              <Button type="submit" size="sm" className="h-7 px-3 max-sm:h-11" loading={busy} disabled={!online || busy || !form.title.trim()}>{busy ? "Adding…" : "Add"}</Button>
            </span>
          </div>
        )}
        {adding && (firstProblem || fixes.length > 0 || refused?.status === "duplicate" || !online) && (
          <div className="flex flex-col gap-1.5 px-3 pb-2.5">
            {!online && <p role="status" className="text-[12px] font-semibold text-[var(--color-warning-700)]">You’re offline</p>}
            {firstProblem && <p id={fid("err")} role="alert" className="text-[12px] text-[var(--color-error-700)]">{firstProblem}</p>}
            {fixes.length > 0 && <FixesList title={`Not added: ${fixes.length} ${fixes.length === 1 ? "thing" : "things"} to fix`} fixes={fixes} />}
            {refused?.status === "duplicate" && <p role="alert" className="rounded-lg bg-[var(--color-warning-50)] px-3 py-2 text-[12.5px] text-[var(--color-warning-700)]">{refused.message}</p>}
          </div>
        )}
      </form>
      {/* Seth 12 Dec: the brand's plan sits under the add-a-task line. */}
      {plan}
    </section>
  );
}
