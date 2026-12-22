// Issue #4847 (+ #4959): People on one screen. Seth approved the design on 21 Dec 2026.
//
//   - The page never scrolls; only the list scrolls under a fixed header (data-fit-view, globals.css).
//   - One header row: title and live count, Save view, Export (the Owner only), Upload a list, and
//     "Email these N · M can receive".
//   - A row of views (saved filters) replaces the tabs: Everyone, Explorers, Hosts, Leads no app, Uploaded,
//     Signing up, Buyers and contacts, then views saved from here (plays, so Email offers them too).
//   - One filter row: search, then a chip per filter (Who, Came in via and Can be emailed always; "+ Filter" adds
//     the rest). Each chip opens a multi-select list with a count per option. The row scrolls sideways on a narrow
//     screen and never wraps.
//   - Everything on screen comes from ONE call, admin_people_page, over the same rows and predicate Email counts.
//     While a filter changes the last rows stay, dimmed; the list never blanks.
//   - Every row opens the person panel with Previous / Next (usePublishList / ListNavProvider).
//   - Addresses: #/people?tab=<view>&f=<filter>&person=<u:id | e:email>; old ?tab=explorers / noaccount /
//     staff / incomplete ... still land on the matching filter; #/people?view=record&userId=<id> is the full record.
import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, Download, Mail, Plus, RefreshCw, Search, Upload, X } from "lucide-react";
import { Badge } from "../components/ui/Badge";
import { PageHeader } from "../components/ui/PageHeader";
import { Button } from "../components/ui/Button";
import { LoadError } from "../components/ui/LoadError";
import { Modal, ModalBody, ModalFooter } from "../components/ui/Modal";
import { PersonDrawer } from "../components/people/PersonDrawer";
import { ListNavProvider } from "../components/ui/ListNavStrip";
import { ListSheet } from "../components/email/ListSheet";
import { listNav, usePublishList } from "../lib/listNav";
import { PeopleConsolePage } from "./PeopleConsolePage";
import { useAuth } from "../context/AuthContext";
import { useToast } from "../context/ToastContext";
import { isFullAdmin, isOwner } from "../lib/access";
import { exportPeople, getPeoplePage, refreshPeopleRows, requestPeopleRefresh } from "../services/peopleService";
import { listAudiences, saveAudience, savePlayGroup } from "../services/audienceService";
import { exportCsv } from "../lib/exportCsv";
import { personDisplayName } from "../lib/peopleSegments";
import {
  FILTER_LABELS,
  PEOPLE_VIEWS,
  PEOPLE_CSV_COLUMNS,
  activityLabel,
  chipText,
  cleanFilter,
  csvRow,
  emailHrefFor,
  emailListHrefFor,
  emailStatusLabel,
  viaLines,
  filterValues,
  optionLabel,
  peopleHash,
  placeLabel,
  readPeopleHash,
  sameFilter,
  stageLabel,
  flipFilterValue,
  viewForFilter,
  whoOfRow,
} from "../lib/peopleFilter";
import { timeAgo } from "../lib/formatters";

const PAGE_SIZE = 50;
const SAVED_VIEW_GROUP = "People views";

/** Chips always in the row, then the ones "+ Filter" adds (in this order). */
const DEFAULT_CHIPS = Object.freeze(["who", "via", "emails_ok"]);
const MORE_CHIPS = Object.freeze([
  "upload", "card", "activity_status", "country", "city", "joined_window", "stage", "source",
  "payout_country", "bank_connected", "brand_id", "stopped_step",
]);
/** "Stage" is one chip over two keys. */
const CHIP_KEYS = Object.freeze({ stage: ["explorer_stage", "host_next_step"] });
const CHIP_LABELS = Object.freeze({ stage: "Stage" });
const GROUP_TITLES = Object.freeze({ explorer_stage: "Explorer stage", host_next_step: "Host next step" });
const keysOf = (chip) => CHIP_KEYS[chip] || [chip];

const WHO_BADGE = Object.freeze({ explorer: "brand", host: "info", both: "info", lead_no_app: "sched" });

function useHashRoute() {
  const [route, setRoute] = useState(() => readPeopleHash(window.location.hash));
  useEffect(() => {
    const sync = () => setRoute(readPeopleHash(window.location.hash));
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);
  return route;
}

function go({ filter, personKey = null }) {
  const view = viewForFilter(filter);
  window.location.hash = peopleHash({ viewId: view?.id || null, filter, personKey });
}

/** The options a chip offers: the server's values with counts, plus any chosen value no one has now (0). */
function chipOptions(key, facets, chosen) {
  const list = Array.isArray(facets?.[key]) ? facets[key] : [];
  const out = list
    .filter((o) => o && o.value !== null && o.value !== undefined && o.value !== "")
    .map((o) => ({ value: String(o.value), label: optionLabel(key, String(o.value), o.label || undefined), count: Number(o.count) || 0 }));
  for (const v of chosen) if (!out.some((o) => o.value === v)) out.unshift({ value: v, label: optionLabel(key, v), count: 0 });
  return out;
}

function usePopoverDismiss(ref, anchor, onClose, focusSelector) {
  useEffect(() => {
    const onDown = (e) => { if (ref.current && !ref.current.contains(e.target) && !anchor?.contains(e.target)) onClose(); };
    const onKey = (e) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    ref.current?.querySelector(focusSelector)?.focus();
    return () => { document.removeEventListener("mousedown", onDown); document.removeEventListener("keydown", onKey); };
  }, [ref, anchor, onClose, focusSelector]);
}

function popoverStyle(anchor) {
  const rect = anchor?.getBoundingClientRect();
  return rect ? { left: Math.max(8, Math.min(rect.left, window.innerWidth - 296)), top: rect.bottom + 6 } : {};
}

const POPOVER = "fixed z-50 max-h-[360px] w-[288px] overflow-auto rounded-xl border border-[var(--gray-300)] bg-[var(--color-background-primary)] p-2 text-sm shadow-xl";

function FilterPopover({ chip, filter, facets, anchor, onChoose, onClose }) {
  const ref = useRef(null);
  usePopoverDismiss(ref, anchor, onClose, "input");
  return (
    <div ref={ref} role="dialog" aria-label={CHIP_LABELS[chip] || FILTER_LABELS[chip]} data-people-popover={chip} style={popoverStyle(anchor)} className={POPOVER}>
      {keysOf(chip).map((key) => {
        const chosen = filterValues(filter, key);
        const options = chipOptions(key, facets, chosen);
        return (
          <fieldset key={key} className="m-0 border-0 p-0">
            <legend className="px-2 pb-1 pt-1 text-xs font-medium text-[var(--color-text-tertiary)]">{GROUP_TITLES[key] || FILTER_LABELS[key]}</legend>
            {options.length === 0 && <p className="px-2 py-2 text-[var(--color-text-secondary)]">No one in this list has a value here.</p>}
            {options.map((o) => (
              <label key={o.value} className="flex min-h-10 cursor-pointer items-center gap-2.5 rounded-lg px-2 hover:bg-[var(--a-soft)]">
                <input type="checkbox" className="h-4 w-4 accent-[var(--color-brand-500)]" checked={chosen.includes(o.value)} onChange={() => onChoose(key, o.value)} />
                <span className="min-w-0 flex-1 break-words py-1.5">{o.label}</span>
                <span className="tabular-nums text-[var(--color-text-tertiary)]">{o.count.toLocaleString()}</span>
              </label>
            ))}
          </fieldset>
        );
      })}
    </div>
  );
}

function AddFilterPopover({ shown, anchor, onPick, onClose }) {
  const ref = useRef(null);
  usePopoverDismiss(ref, anchor, onClose, "button");
  const left = MORE_CHIPS.filter((c) => !shown.includes(c));
  return (
    <div ref={ref} role="dialog" aria-label="Add a filter" style={popoverStyle(anchor)} data-people-add-filter="" className={POPOVER}>
      <p className="px-2 pb-1 pt-1 text-xs font-medium text-[var(--color-text-tertiary)]">Add a filter</p>
      {left.length === 0 && <p className="px-2 py-2 text-[var(--color-text-secondary)]">Every filter is already in the row.</p>}
      {left.map((c) => (
        <button key={c} type="button" onClick={() => onPick(c)} className="flex min-h-10 w-full items-center rounded-lg px-2 text-left hover:bg-[var(--a-soft)]">
          {CHIP_LABELS[c] || FILTER_LABELS[c]}
        </button>
      ))}
    </div>
  );
}

function SaveViewModal({ open, filter, onClose, onSaved }) {
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  useEffect(() => {
    if (!open) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- a new sheet starts empty
    setName("");
    setError(null);
  }, [open]);
  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const data = await listAudiences();
      const groups = Array.isArray(data?.groups) ? data.groups : [];
      let group = groups.find((g) => String(g.name || "").trim().toLowerCase() === SAVED_VIEW_GROUP.toLowerCase());
      if (!group) group = await savePlayGroup(SAVED_VIEW_GROUP);
      const row = await saveAudience({
        payload: {
          kind: "play",
          name: name.trim(),
          description: "Saved from People",
          group_id: group.id,
          definition: { v: 1, lists: [], exclude_lists: [], rules: [cleanFilter(filter)] },
          goal: null,
          goal_label: null,
          message: "",
        },
      });
      onSaved(row);
    } catch (e) {
      const text = `${e?.code || ""} ${e?.message || ""}`;
      setError(/name_taken/.test(text) ? "A view or play with this name already exists. Pick another name." : e?.message || "Couldn't save this view.");
    } finally {
      setSaving(false);
    }
  };
  return (
    <Modal open={open} onClose={onClose} title="Save this view">
      <ModalBody>
        <form id="people-save-view" onSubmit={(e) => { e.preventDefault(); if (name.trim()) void save(); }} className="flex flex-col gap-2">
          <label htmlFor="people-view-name" className="text-sm font-medium text-[var(--color-text-primary)]">Name</label>
          <input id="people-view-name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)}
            className="min-h-11 rounded-lg border border-[var(--gray-300)] bg-[var(--color-background-primary)] px-3 text-base" />
          <p className="text-sm text-[var(--color-text-secondary)]">It shows in the row of views here, and in Email&apos;s plays under &quot;{SAVED_VIEW_GROUP}&quot;.</p>
          {error && <p role="alert" className="text-sm text-[var(--color-error-700)]">{error}</p>}
        </form>
      </ModalBody>
      <ModalFooter>
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        <Button type="submit" form="people-save-view" loading={saving} disabled={!name.trim()}>Save view</Button>
      </ModalFooter>
    </Modal>
  );
}

// Nothing in a row is ever cut off (no "…", no clipped letters): cells keep their whole text and the list scrolls
// sideways when it is wider than the screen. "Came in via" shows an upload's list and date on the first line and who
// uploaded it on the second, so the column stays short without hiding anything.
function ViaCell({ label }) {
  const { first, second } = viaLines(label);
  if (!first) return "—";
  return (
    <>
      <span className="block">{first}</span>
      {second && <span className="block text-[13px] text-[var(--color-text-tertiary)]">{second}</span>}
    </>
  );
}

function EmailCell({ status }) {
  if (status === "ok") return <Badge variant="success">Can email</Badge>;
  const label = emailStatusLabel(status);
  if (!label) return <span className="text-[var(--color-text-muted)]">—</span>;
  return <Badge variant={status === "warm_intro_only" || status === "no_consent" ? "warning" : "error"}>{label}</Badge>;
}

const TH = "sticky top-0 z-[1] whitespace-nowrap border-b border-[var(--gray-200)] bg-[var(--color-background-primary)] px-3 py-2 text-left text-[13px] font-medium text-[var(--color-text-tertiary)]";
const TD = "whitespace-nowrap border-b border-[var(--gray-200)] px-3 py-2";
const COLUMNS = Object.freeze([
  ["name", "Person"], [null, "Who"], [null, "Stage"], ["via", "Came in via"], [null, "Place"], [null, "Card"], [null, "Email"],
  ["last_active_at", "Activity"],
]);

export function PeoplePage() {
  const route = useHashRoute();
  const { access } = useAuth();
  const { addToast } = useToast();
  const canManage = isFullAdmin(access);
  const canExport = isOwner(access);

  const filter = route.filter;
  const filterKey = JSON.stringify(cleanFilter(filter));
  const [searchInput, setSearchInput] = useState(filter.search || "");
  const [sort, setSort] = useState({ key: "joined_at", dir: "desc" });
  const [page, setPage] = useState(0);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [version, setVersion] = useState(0);
  const [extraChips, setExtraChips] = useState([]);
  const [open, setOpen] = useState(null); // { chip, anchor } | { add: true, anchor }
  const [saveOpen, setSaveOpen] = useState(false);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const reqId = useRef(0);

  // The search box writes the filter (debounced), so the address and Email carry it.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the address is the truth for the search
    setSearchInput(filter.search || "");
  }, [filter.search]);
  useEffect(() => {
    const t = setTimeout(() => {
      const next = searchInput.trim();
      if (next === (filter.search || "")) return;
      const f = { ...cleanFilter(filter) };
      if (next) f.search = next; else delete f.search;
      go({ filter: f, personKey: route.personKey });
    }, 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a typed change starts the timer
  }, [searchInput]);

  // A new filter or sort starts at the first page.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reset on a new filter or sort
    setPage(0);
  }, [filterKey, sort.key, sort.dir]);

  // ONE call per change. The last rows stay on screen (dimmed) until the answer arrives.
  useEffect(() => {
    const id = ++reqId.current;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- load on change, like the other admin pages
    setLoading(true);
    getPeoplePage(JSON.parse(filterKey), { sortKey: sort.key, sortDir: sort.dir, page, pageSize: PAGE_SIZE })
      .then((result) => { if (id === reqId.current) { setData(result); setError(null); } })
      .catch((err) => { if (id === reqId.current) setError(err?.message || "Couldn't load people."); })
      .finally(() => { if (id === reqId.current) setLoading(false); });
  }, [filterKey, sort.key, sort.dir, page, version]);

  // After a refresh was asked for, look again every 15 s until the rows are fresh (at most 2 minutes).
  const refreshRequested = data?.refreshRequested === true;
  useEffect(() => {
    if (!refreshRequested) return undefined;
    let tries = 0;
    const t = setInterval(() => {
      tries += 1;
      if (tries > 8) { clearInterval(t); return; }
      setVersion((v) => v + 1);
    }, 15000);
    return () => clearInterval(t);
  }, [refreshRequested]);

  const rows = useMemo(() => (Array.isArray(data?.rows) ? data.rows : []), [data]);
  const total = data ? data.total : null;
  const canReceive = data ? data.canReceive : null;
  const facets = data?.facets || {};

  usePublishList("people", {
    key: `${filterKey}|${sort.key}|${sort.dir}|${page}`,
    label: "People",
    rows: rows.filter((r) => r.person_key).map((r) => ({ kind: "person", id: r.person_key, label: personDisplayName(r) })),
  });

  const activeView = viewForFilter(filter);
  const savedViews = Array.isArray(data?.saved) ? data.saved : [];
  const withoutSearch = { ...cleanFilter(filter) };
  delete withoutSearch.search;
  const activeSaved = activeView ? null : savedViews.find((s) => sameFilter(s.filter, withoutSearch));
  const shownChips = useMemo(() => {
    const set = new Set(DEFAULT_CHIPS);
    for (const c of extraChips) set.add(c);
    for (const c of MORE_CHIPS) if (keysOf(c).some((k) => filterValues(filter, k).length)) set.add(c);
    return [...set];
  }, [extraChips, filter]);
  const anySet = Object.keys(cleanFilter(filter)).length > 0;
  const staffShown = filterValues(filter, "who").includes("internal") || filter.track === "internal";

  // The full record (edit details, beta, partner) of one person.
  if (route.view === "record" && route.userId) return <PeopleConsolePage />;

  const openPerson = (personKey) => {
    if (!personKey) return;
    listNav.viewed("people", `person:${personKey}`);
    go({ filter, personKey });
  };
  const setFilter = (next) => go({ filter: next, personKey: null });
  const toggle = (key, value) => setFilter(flipFilterValue(filter, key, value));
  const clearChip = (chip) => {
    const next = { ...cleanFilter(filter) };
    for (const k of keysOf(chip)) delete next[k];
    setFilter(next);
  };
  const clearAll = () => { setSearchInput(""); setFilter({}); };
  const onSort = (key) => setSort((s) => (s.key === key
    ? { key, dir: s.dir === "asc" ? "desc" : "asc" }
    : { key, dir: key === "name" || key === "via" ? "asc" : "desc" }));

  const runExport = async () => {
    setExporting(true);
    try {
      const all = await exportPeople(cleanFilter(filter), { sortKey: sort.key, sortDir: sort.dir });
      if (!all.length) { addToast({ variant: "info", title: "Nothing to export: no one matches these filters." }); return; }
      exportCsv(PEOPLE_CSV_COLUMNS, all.map(csvRow), `people_${activeView?.id || "filtered"}`);
    } catch (e) {
      addToast({ variant: "error", title: "Couldn't export", description: e?.message || "Try again." });
    } finally {
      setExporting(false);
    }
  };

  const askRefresh = async () => {
    setRefreshing(true);
    try {
      // Only asks: the minutely job refreshes everyone, and the page looks again until the rows are fresh.
      await requestPeopleRefresh();
      addToast({ variant: "info", title: "Refreshing People", description: "The list updates by itself within a minute." });
      setVersion((v) => v + 1);
    } catch (e) {
      addToast({ variant: "error", title: "Couldn't ask for fresh people", description: e?.message || "Try again." });
    } finally {
      setRefreshing(false);
    }
  };

  const chipLabel = (chip, values) => {
    if (chip === "stage") {
      if (!values.length) return "Stage";
      if (values.length > 1) return `Stage: ${values.length} chosen`;
      return `Stage: ${optionLabel(filterValues(filter, "explorer_stage").length ? "explorer_stage" : "host_next_step", values[0])}`;
    }
    return chipText(chip, values, (v) => {
      const o = (Array.isArray(facets[chip]) ? facets[chip] : []).find((x) => String(x.value) === v);
      return optionLabel(chip, v, o?.label || undefined);
    });
  };

  const sortMark = (key) => (sort.key === key ? (sort.dir === "asc" ? " ↑" : " ↓") : "");
  const from = total ? page * PAGE_SIZE + 1 : 0;
  const to = total ? Math.min((page + 1) * PAGE_SIZE, total) : 0;
  const lastPage = total ? Math.max(0, Math.ceil(total / PAGE_SIZE) - 1) : 0;
  const viewTab = (on) => `shrink-0 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-[13px] ${on ? "bg-[var(--a-soft)] font-semibold text-[var(--color-text-primary)]" : "text-[var(--color-text-secondary)] hover:bg-[var(--a-soft)]"}`;

  return (
    <div data-fit-view="" data-people-page="" className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-[var(--gray-200)] bg-[var(--color-background-primary)]">
      {/* One header row: title and count, then every action. */}
      <div className="shrink-0 px-4 pb-2.5 pt-3.5" data-people-header="">
        <PageHeader
          title="People"
          meta={<span className="text-sm tabular-nums text-[var(--color-text-tertiary)]" aria-live="polite">{total === null ? "" : `${total.toLocaleString()} ${total === 1 ? "person" : "people"}`}</span>}
          actions={(
            <>
              {canManage && <Button variant="secondary" onClick={() => setSaveOpen(true)} disabled={!anySet}>Save view</Button>}
              {canExport && <Button variant="secondary" icon={Download} onClick={() => void runExport()} loading={exporting} disabled={!total} data-people-export="">Export</Button>}
              {canManage && <Button variant="secondary" icon={Upload} onClick={() => setUploadOpen(true)}>Upload a list</Button>}
              <a
                href={emailHrefFor(cleanFilter(filter))}
                aria-disabled={!total}
                onClick={(e) => { if (!total) e.preventDefault(); }}
                className={`inline-flex min-h-10 items-center gap-2 whitespace-nowrap rounded-full px-4 text-sm font-semibold ${total ? "bg-[var(--color-text-primary)] text-[var(--color-background-primary)] hover:opacity-90" : "cursor-not-allowed bg-[var(--gray-200)] text-[var(--color-text-tertiary)]"}`}
                data-email-these=""
              >
                <Mail className="h-4 w-4" aria-hidden="true" />
                {total === null ? "Email these people" : `Email these ${total.toLocaleString()} · ${Math.min(canReceive ?? 0, total).toLocaleString()} can receive`}
              </a>
            </>
          )}
        />
      </div>

      {/* Views: saved filters in place of tabs. */}
      <div className="flex shrink-0 gap-1 overflow-x-auto px-4 pb-2.5" role="tablist" aria-label="Views" data-people-views="">
        {PEOPLE_VIEWS.map((v) => {
          const n = data?.views?.[v.id];
          return (
            <button key={v.id} type="button" role="tab" aria-selected={activeView?.id === v.id} onClick={() => setFilter(v.filter)} className={viewTab(activeView?.id === v.id)}>
              {v.label}
              {Number.isFinite(Number(n)) && <span className="ml-1 font-normal tabular-nums text-[var(--color-text-tertiary)]">{Number(n).toLocaleString()}</span>}
            </button>
          );
        })}
        {savedViews.map((s) => (
          <button key={s.id} type="button" role="tab" aria-selected={activeSaved?.id === s.id} onClick={() => setFilter(s.filter)} className={viewTab(activeSaved?.id === s.id)}>
            {s.name}
            <span className="ml-1 font-normal tabular-nums text-[var(--color-text-tertiary)]">{Number(s.count || 0).toLocaleString()}</span>
          </button>
        ))}
      </div>

      {/* One filter row: search, a chip per filter, + Filter, Clear. Scrolls sideways; never wraps. */}
      <div className="flex shrink-0 flex-nowrap items-center gap-2 overflow-x-auto px-4 pb-2.5" data-people-filters="">
        <label className="flex h-[38px] w-[280px] shrink-0 items-center gap-1.5 rounded-full border border-[var(--gray-200)] px-3">
          <Search className="h-4 w-4 shrink-0 text-[var(--color-text-tertiary)]" aria-hidden="true" />
          <span className="sr-only">Search people</span>
          <input type="search" value={searchInput} onChange={(e) => setSearchInput(e.target.value)} placeholder="Name, email, phone or city"
            className="w-full min-w-0 border-0 bg-transparent text-base outline-none" />
        </label>
        <span className="h-[22px] w-px shrink-0 bg-[var(--gray-200)]" aria-hidden="true" />
        {shownChips.map((chip) => {
          const values = keysOf(chip).flatMap((k) => filterValues(filter, k));
          const set = values.length > 0;
          return (
            <span key={chip} className="inline-flex shrink-0 items-center">
              <button type="button" aria-haspopup="dialog" aria-expanded={open?.chip === chip} data-people-chip={chip}
                onClick={(e) => setOpen(open?.chip === chip ? null : { chip, anchor: e.currentTarget })}
                className={`inline-flex h-[34px] items-center gap-1.5 whitespace-nowrap px-3 text-sm ${set ? "rounded-l-full border border-r-0 border-[var(--color-brand-500)] bg-[var(--color-brand-50)] font-medium text-[var(--color-brand-700)]" : "rounded-full border border-dashed border-[var(--gray-300)] text-[var(--color-text-secondary)]"}`}>
                <span>{chipLabel(chip, values)}</span>
                {!set && <ChevronDown className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
              </button>
              {set && (
                <button type="button" aria-label={`Remove the ${CHIP_LABELS[chip] || FILTER_LABELS[chip]} filter`} onClick={() => clearChip(chip)}
                  className="inline-flex h-[34px] items-center rounded-r-full border border-l-0 border-[var(--color-brand-500)] bg-[var(--color-brand-50)] pl-1 pr-2.5 text-[var(--color-brand-700)]">
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )}
            </span>
          );
        })}
        <button type="button" aria-haspopup="dialog" onClick={(e) => setOpen(open?.add ? null : { add: true, anchor: e.currentTarget })}
          className="inline-flex h-[34px] shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-dashed border-[var(--gray-300)] px-3 text-sm text-[var(--color-text-secondary)]">
          <Plus className="h-3.5 w-3.5" aria-hidden="true" /> Filter
        </button>
        {(anySet || searchInput) && <Button variant="secondary" size="sm" onClick={clearAll}>Clear</Button>}
      </div>

      {open?.chip && <FilterPopover chip={open.chip} filter={filter} facets={facets} anchor={open.anchor} onChoose={toggle} onClose={() => setOpen(null)} />}
      {open?.add && (
        <AddFilterPopover shown={shownChips} anchor={open.anchor} onClose={() => setOpen(null)}
          onPick={(c) => { setExtraChips((x) => [...new Set([...x, c])]); setOpen(null); }} />
      )}

      {error && data && (
        <div role="alert" className="mx-4 mb-2 flex shrink-0 items-center gap-3 rounded-lg bg-[var(--color-error-50)] px-3 py-2 text-sm text-[var(--color-error-700)]">
          <span className="mr-auto">Couldn&apos;t update the list: {error}</span>
          <Button size="sm" variant="secondary" onClick={() => setVersion((v) => v + 1)}>Retry</Button>
        </div>
      )}

      {/* Only the list scrolls. */}
      <div className={`relative min-h-0 flex-1 overflow-auto border-t border-[var(--gray-200)] transition-opacity ${loading && data ? "opacity-60" : ""}`} aria-busy={loading} data-people-list="">
        {!data && error ? (
          <div className="p-4"><LoadError title="Couldn't load people" message={error} onRetry={() => setVersion((v) => v + 1)} /></div>
        ) : !data ? (
          <p className="p-6 text-sm text-[var(--color-text-secondary)]" role="status">Loading people…</p>
        ) : rows.length === 0 ? (
          <div className="flex flex-col items-center gap-2 px-4 py-10 text-center" role="status">
            <strong className="text-sm text-[var(--color-text-primary)]">{anySet ? "Nobody matches these filters" : "No people yet"}</strong>
            {anySet && <span className="text-sm text-[var(--color-text-secondary)]">Each filter only lists values people have, so this combination is empty.</span>}
            {anySet && <Button variant="secondary" size="sm" onClick={clearAll}>Clear filters</Button>}
          </div>
        ) : (
          <table className="w-full min-w-[1040px] border-separate border-spacing-0 text-sm">
            <thead>
              <tr>
                {COLUMNS.map(([key, label]) => (
                  <th key={label} scope="col" className={TH}>
                    {key ? <button type="button" onClick={() => onSort(key)} className="font-medium hover:text-[var(--color-text-primary)]">{label}{sortMark(key)}</button> : label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const selected = route.personKey === row.person_key;
                return (
                  <tr key={row.person_key} tabIndex={0} data-person-row={row.person_key} aria-selected={selected}
                    onClick={() => openPerson(row.person_key)}
                    onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openPerson(row.person_key); } }}
                    className={`cursor-pointer ${selected ? "[&>td]:bg-[var(--color-brand-50)]" : "hover:[&>td]:bg-[var(--a-soft)]"}`}>
                    <td className={TD} data-people-cell="person">
                      <span className="block font-medium text-[var(--color-text-primary)]">{personDisplayName(row)}</span>
                      <span className="block text-[13px] text-[var(--color-text-tertiary)]">{row.email || (row.phone_e164 ? "No email · phone only" : "No email")}</span>
                    </td>
                    <td className={TD}><Badge variant={row.is_internal ? "default" : WHO_BADGE[row.app_status] || "default"}>{whoOfRow(row) || "—"}</Badge></td>
                    <td className={`${TD} text-[var(--color-text-secondary)]`}>{stageLabel(row) || "—"}</td>
                    <td className={`${TD} text-[var(--color-text-secondary)]`} data-people-cell="via"><ViaCell label={row.via_label} /></td>
                    <td className={`${TD} text-[var(--color-text-secondary)]`}>{row.city || row.country ? placeLabel(row) : "—"}</td>
                    <td className={`${TD} text-[var(--color-text-secondary)]`}>{row.card_value && row.card_value !== "none" ? row.card_label : "—"}</td>
                    <td className={TD}><EmailCell status={row.email_status} /></td>
                    <td className={`${TD} text-[var(--color-text-secondary)]`}>{activityLabel(row) || (row.user_id ? "Never active" : "—")}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {/* Footer: where you are in the list, how fresh it is. */}
      <div className="flex shrink-0 flex-wrap items-center gap-3 border-t border-[var(--gray-200)] px-4 py-2 text-[13px] text-[var(--color-text-tertiary)]" data-people-footer="">
        <span className="mr-auto">
          {total ? `Showing ${from.toLocaleString()}–${to.toLocaleString()} of ${total.toLocaleString()}` : "Showing 0"}
          {staffShown ? " · staff and test included" : " · staff and test left out"}
        </span>
        <span>{data?.asOf ? `Updated ${timeAgo(data.asOf)}` : ""}{refreshRequested ? " · refreshing" : ""}</span>
        <Button size="sm" variant="secondary" icon={RefreshCw} onClick={() => void askRefresh()} loading={refreshing}>Refresh</Button>
        <Button size="sm" variant="secondary" onClick={() => setPage((p) => Math.max(0, p - 1))} disabled={page === 0}>Previous</Button>
        <Button size="sm" variant="secondary" onClick={() => setPage((p) => Math.min(lastPage, p + 1))} disabled={page >= lastPage}>Next</Button>
      </div>

      <SaveViewModal open={saveOpen} filter={filter} onClose={() => setSaveOpen(false)}
        onSaved={() => {
          setSaveOpen(false);
          setVersion((v) => v + 1);
          addToast({ variant: "success", title: "View saved. It's also in Email's plays.", action: { label: "Open Email", onClick: () => { window.location.hash = "#/email"; } } });
        }} />

      {uploadOpen && (
        <ListSheet open mode="csv" uploaderName={access?.email || ""} onClose={() => setUploadOpen(false)}
          onSaved={async (list) => {
            setUploadOpen(false);
            addToast({
              variant: "success",
              title: `List saved: ${Number(list?.matched || 0).toLocaleString()} people`,
              description: Number(list?.added) > 0 ? `${Number(list.added).toLocaleString()} new people added to People.` : undefined,
            });
            // The list sheet already refreshed People when it finished (admin_audience_list_finish).
            // #4959: "… and continue to send" opens Email with THIS list as the audience (list rules, so the count
            // equals the review's "will receive"), never a People filter.
            if (list?.id) window.location.hash = emailListHrefFor(list);
            else setVersion((v) => v + 1);
          }} />
      )}

      <ListNavProvider listId="people" current={route.personKey ? `person:${route.personKey}` : ""} go={(row) => openPerson(row.id)}>
        <PersonDrawer
          personKey={route.personKey}
          onClose={() => go({ filter, personKey: null })}
          onChanged={async () => {
            // A write in the panel shows at once: rebuild this person's row only, then reload the list.
            try {
              const result = await refreshPeopleRows([route.personKey]);
              if (result?.refreshed === false) {
                addToast({ variant: "info", title: "Saved. The list catches up within a minute." });
              }
            } catch (e) {
              addToast({ variant: "warning", title: "Saved. The list catches up within a minute.", description: e?.message || undefined });
            }
            setVersion((v) => v + 1);
          }}
        />
      </ListNavProvider>
    </div>
  );
}
