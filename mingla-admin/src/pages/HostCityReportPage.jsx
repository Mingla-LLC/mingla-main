// Issue #5023: Admin › Business › Host city report (#/host-city-report). What else is on in each city, for hosts there:
// which cities have it, which sites each one checks, what it costs, and who changed what.
// Staff only: the page default (lib/access.js) and is_admin_user on the server.
import { useCallback, useEffect, useRef, useState } from "react";
import { PageHeader } from "../components/ui/PageHeader";
import { Tabs } from "../components/ui/Tabs";
import { Badge } from "../components/ui/Badge";
import { Input, Select } from "../components/ui/Input";
import { LoadError } from "../components/ui/LoadError";
import { Modal, ModalBody, ModalFooter } from "../components/ui/Modal";
import { Skeleton } from "../components/ui/Skeleton";
import { CityReportEditor } from "../components/cityReport/CityReportEditor";
import { Act, Row, Say, Switch } from "../components/cityReport/parts";
import { useHashTab } from "../hooks/useHashTab";
import { useOpsPoll } from "../hooks/useOpsWork";
import { useToast } from "../context/ToastContext";
import { formatDateTime } from "../lib/formatters";
import { createPoller } from "../lib/pollGate";
import {
  TICKET_SITES, and, changeWords, changedBy, cityAndShared, cityReportErrorWords, cityRows, countryName, dollars, filterCounts, isBusy, listName, nextMonday, originWords, spendNotice,
} from "../lib/cityReportAdmin";
import { addCityReport, fetchCityReportOverview, retryCityReport, setCityReport, switchCityReport, undoCityReportChange } from "../services/cityReportAdminService";

const TABS = [{ id: "cities", label: "Cities" }, { id: "lists", label: "Country lists" }, { id: "changes", label: "Changes" }];
const FILTERS = [["all", "All"], ["on", "On"], ["off", "Off"], ["look", "Needs a look"]];
const BUSY_MS = 20_000;
const CALM_MS = 180_000;
const KNOWN_SITES = new Set(TICKET_SITES);

function Masthead({ data, busy, onSet }) {
  const share = Math.min(100, (data.spent_microusd / data.cap_microusd) * 100 || 0);
  const cell = "flex min-w-0 flex-1 basis-[230px] items-center justify-between gap-3 bg-[var(--color-background-primary)] px-4 py-3";
  const small = "text-[13px] text-[var(--color-text-tertiary)]";
  const strong = "font-semibold text-[var(--color-text-primary)]";
  return (
    <div className="flex flex-wrap gap-px overflow-hidden rounded-2xl border border-[var(--a-line)] bg-[var(--a-line)]">
      <div className={cell}>
        <div><p className={strong}>Show it to hosts</p><p className={small}>{data.visible ? "Hosts see their city's report" : "Hidden from every host"}</p></div>
        <Switch on={data.visible} label="Show it to hosts" disabled={busy} onChange={(on) => onSet("visible", on)} />
      </div>
      <div className={cell}>
        <div><p className={strong}>Scan the web</p><p className={small}>{data.scanning ? `Next: ${nextMonday()}, 4 AM` : "All scans are stopped"}</p></div>
        <Switch on={data.scanning} label="Scan the web" disabled={busy} onChange={(on) => onSet("scanning", on)} />
      </div>
      <div className={cell}>
        <div className="w-full">
          <p className={strong}>{`${dollars(data.spent_microusd)} of ${dollars(data.cap_microusd)} this month`}</p>
          <p className={small}>{data.scanning && !data.can_scan ? "Limit reached" : `Scanning stops at $${Math.round(data.cap_microusd / 1_000_000)}`}</p>
          <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-[var(--gray-200)]"><div className="h-full rounded-full bg-[var(--a-text)]" style={{ width: `${share}%` }} /></div>
        </div>
      </div>
    </div>
  );
}

export function CityList({ data, busy, search, filter, onSearch, onFilter, onSwitch, onRetry, onOpen, onAdd }) {
  const rows = cityRows(data, { search, filter });
  const counts = filterCounts(data);
  const none = search.trim()
    ? { title: `No city matches "${search.trim()}"`, text: "Check the spelling, or add it as a new city.", label: "Add a city", act: onAdd }
    : { title: "Nothing here", text: filter === "look" ? "Every city is working." : filter === "off" ? "No city is turned off." : "No city has a report yet.", label: filter === "all" ? "Add a city" : "Show all cities", act: filter === "all" ? onAdd : () => onFilter("all") };
  const TH = "border-b border-[var(--a-line)] py-2 pr-3 text-left text-[13px] font-medium text-[var(--color-text-tertiary)]";
  const small = "text-[13px] text-[var(--color-text-tertiary)]";
  return (
    <div className="@container">
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-[200px] flex-1"><Input type="search" aria-label="Find a city" placeholder="Find a city" value={search} onChange={(event) => onSearch(event.target.value)} /></div>
        <div className="flex flex-wrap gap-1.5">
          {FILTERS.map(([id, label]) => (
            <button
              key={id} type="button" aria-pressed={filter === id} onClick={() => onFilter(id)}
              className={`min-h-11 cursor-pointer rounded-full border px-3.5 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-brand-500)] ${filter === id ? "border-[var(--a-text)] bg-[var(--a-text)] text-[var(--a-panel)]" : "border-[var(--a-line)] text-[var(--color-text-primary)] hover:bg-[var(--a-soft)]"}`}
            >{`${label} ${counts[id]}`}</button>
          ))}
        </div>
      </div>
      {rows.length === 0 ? (
        <div className="px-3 py-12 text-center text-sm text-[var(--color-text-tertiary)]">
          <p className="text-base font-semibold text-[var(--color-text-primary)]">{none.title}</p>
          <p>{none.text}</p>
          <Act className="mt-4" onClick={none.act}>{none.label}</Act>
        </div>
      ) : (
        <table className="mt-3 block w-full text-sm @[640px]:table">
          <thead className="hidden @[640px]:table-header-group">
            <tr><th scope="col" className={TH}>City</th><th scope="col" className={TH}>Report</th><th scope="col" className={TH}>Scan</th><th scope="col" className={TH}>Events ahead</th><th scope="col" className={TH}>Sites</th><th scope="col" className={TH}><span className="sr-only">Open</span></th></tr>
          </thead>
          <tbody className="block @[640px]:table-row-group">
            {rows.map((city) => (
              <tr key={city.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 border-b border-[var(--gray-200)] py-3 @[640px]:table-row @[640px]:py-0">
                <td className="@[640px]:py-2.5 @[640px]:pr-3"><p className="text-[15px] font-semibold text-[var(--color-text-primary)]">{city.name}</p><p className={small}>{originWords(city)}</p></td>
                <td className="@[640px]:pr-3"><Switch on={city.is_on} label={`${city.name} report`} disabled={busy} onChange={(on) => onSwitch(city, on)} /></td>
                <td className="@[640px]:py-2.5 @[640px]:pr-3">
                  <Badge variant={city.status.tone}>{city.status.label}</Badge>
                  {city.status.detail ? <p className={`mt-0.5 ${small}`}>{city.status.detail}</p> : null}
                  {city.is_on && city.failed_dates ? <p className={`mt-0.5 ${small}`}>{`${city.failed_dates} date ${city.failed_dates === 1 ? "check" : "checks"} failed`}</p> : null}
                  {city.is_on && (city.status.canRetry || city.failed_dates) ? <Act className="mt-2" disabled={busy} aria-label={`Try ${city.name} again`} onClick={() => onRetry(city)}>Try again</Act> : null}
                </td>
                <td className="hidden tabular-nums @[640px]:table-cell">{city.is_on ? city.events : "-"}</td>
                <td className="hidden tabular-nums @[640px]:table-cell">{city.sites.length}</td>
                <td className="text-right"><Act aria-label={`Open ${city.name}`} onClick={() => onOpen(city)}>Open</Act></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

export function CountryLists({ lists, onOpen }) {
  return lists.map((list) => (
    <Row key={list.key} title={listName(list.key)} detail={list.used_by.length ? `Used by ${and(list.used_by.map((city) => city.name))}` : list.key === "any" ? "Used when a country has no list" : "No city uses it now"}>
      <span className="text-sm text-[var(--color-text-secondary)]">{`${list.sites.length} ${list.sites.length === 1 ? "site" : "sites"}`}</span>
      <Act aria-label={`Open the ${listName(list.key)} list`} onClick={() => onOpen(list)}>Open</Act>
    </Row>
  ));
}

export function Changes({ changes, busy, onUndo }) {
  if (!changes.length) return <p className="py-12 text-center text-sm text-[var(--color-text-tertiary)]">Nothing has been changed yet.</p>;
  return changes.map((entry) => (
    <Row key={entry.id} title={changeWords(entry)} detail={`${changedBy(entry)}, ${formatDateTime(entry.at)}${entry.undone ? ". Undone" : ""}`}>
      {entry.can_undo ? <Act disabled={busy} aria-label={`Undo: ${changeWords(entry)}`} onClick={() => onUndo(entry)}>Undo</Act> : null}
    </Row>
  ));
}

function AddCity({ data, onAdd, onClose }) {
  const [cityId, setCityId] = useState(data.addable[0]?.id || "");
  const [copy, setCopy] = useState("");
  const [busy, setBusy] = useState("");
  const [problem, setProblem] = useState("");
  const city = data.addable.find((option) => option.id === cityId);
  const add = async (on) => {
    setBusy(on ? "on" : "off");
    setProblem("");
    try {
      await onAdd(city, on, copy || null);
    } catch (error) {
      setProblem(cityReportErrorWords(error));
      setBusy("");
    }
  };
  return (
    <Modal open onClose={onClose} title="Add a city" size="sm">
      <ModalBody className="flex flex-col gap-4">
        <p className="text-sm text-[var(--color-text-secondary)]">Launch cities are added by themselves.</p>
        {city ? (
          <>
            <Select label="City" value={cityId} onChange={(event) => setCityId(event.target.value)}>
              {data.addable.map((option) => <option key={option.id} value={option.id}>{`${option.name}${option.country_code ? `, ${countryName(option.country_code)}` : ""}`}</option>)}
            </Select>
            <Select label="Start with these sites" value={copy} onChange={(event) => setCopy(event.target.value)}>
              <option value="">{`The ${listName(city.list)} list`}</option>
              {data.cities.map((option) => <option key={option.id} value={option.id}>{`A copy of ${option.name}'s sites`}</option>)}
            </Select>
          </>
        ) : <Say>Every city Mingla knows already has a report. Add the city to Launch cities first.</Say>}
        {problem ? <Say tone="error">{problem}</Say> : null}
      </ModalBody>
      <ModalFooter className="flex-wrap">
        {city ? (
          <>
            <Act className="flex-1" disabled={!!busy} loading={busy === "off"} onClick={() => add(false)}>Add, but keep it off</Act>
            <Act className="flex-1" variant="primary" disabled={!!busy} loading={busy === "on"} onClick={() => add(true)}>{data.can_scan ? "Add and scan now" : "Add and turn on"}</Act>
          </>
        ) : <Act onClick={onClose}>Close</Act>}
      </ModalFooter>
    </Modal>
  );
}

const CONFIRM = {
  visible: { title: "Hide it from every host?", text: "The report disappears for hosts in every city. Scans carry on.", yes: "Hide it", done: "Hidden from every host." },
  scanning: { title: "Stop every scan?", text: "No city is scanned until you turn this back on. Hosts keep seeing the last reports.", yes: "Stop scans", done: "Every scan is stopped." },
};
const confirmWords = (ask) => (ask.city ? {
  title: `Turn off ${ask.city.name}?`, yes: "Turn off", done: `${ask.city.name} is off.`,
  text: `Hosts in ${cityAndShared(ask.city)} stop seeing the report, and Monday scans stop. Its sites and past events are kept.`,
} : CONFIRM[ask.setting]);

export function HostCityReportPage() {
  const { addToast } = useToast();
  const [requested, openTab] = useHashTab("host-city-report");
  const tab = TABS.some((option) => option.id === requested) ? requested : "cities";
  // A read that a change overtook would put the old switch back, so it reads again.
  const changes = useRef(0);
  const load = useCallback(async () => {
    for (;;) {
      const before = changes.current;
      const overview = await fetchCityReportOverview();
      if (before === changes.current) return overview;
    }
  }, []);
  const { data, error, loading, refetch, setData } = useOpsPoll(load, { key: "host-city-report", intervalMs: CALM_MS });
  const reload = useCallback(async () => setData(await load()), [load, setData]);
  const running = !!data && isBusy(data);
  useEffect(() => {
    if (!running) return undefined; // a scan is running, so look again sooner
    const poller = createPoller({ refresh: () => refetch({ quiet: true }).then((next) => ({ skipped: !next })), intervalMs: BUSY_MS, initial: false });
    poller.start();
    return () => poller.stop();
  }, [running, refetch]);

  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const [opened, setOpened] = useState(null); // { list: bool, id }
  const [asking, setAsking] = useState(null); // { setting } or { city }
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);

  // Runs one change, shows its answer at once and offers Undo when the server recorded something to undo. Throws a refusal.
  const change = async (work, words, { undo = true } = {}) => {
    const before = data.changes[0]?.id;
    const next = await work();
    changes.current += 1;
    setData(next);
    const made = next.changes[0];
    addToast({
      variant: "success", title: words, duration: 7000,
      action: undo && made?.can_undo && made.mine && made.id !== before ? {
        label: "Undo",
        onClick: () => undoCityReportChange(made.id).then(
          (undone) => { changes.current += 1; setData(undone); addToast({ variant: "success", title: "Undone." }); },
          (problem) => addToast({ variant: "error", title: "Couldn't undo that", description: cityReportErrorWords(problem) }),
        ),
      } : undefined,
    });
    return next;
  };

  const run = async (work, words, options) => {
    setBusy(true);
    try {
      return await change(work, words, options);
    } catch (problem) {
      addToast({ variant: "error", title: "That didn't go through", description: cityReportErrorWords(problem) });
      return null;
    } finally {
      setBusy(false);
    }
  };
  const set = (setting, on) => (on ? run(() => setCityReport({ [setting]: true }), setting === "visible" ? "Hosts can see the report." : "Scanning is on.") : setAsking({ setting }));
  const turn = (city, on) => (on ? run(() => switchCityReport(city.id, true), `${city.name} is on.`) : setAsking({ city }));
  const retry = (city) => run(async () => { if (!(await retryCityReport(city.id))) throw new Error("city_report_not_found"); return fetchCityReportOverview(); }, `Trying ${city.name} again.`, { undo: false });
  const confirm = async () => {
    const { city, setting } = asking;
    const words = confirmWords(asking).done;
    setAsking(null);
    await run(() => (city ? switchCityReport(city.id, false) : setCityReport({ [setting]: false })), words);
  };
  const add = async (city, on, copy) => {
    await change(() => addCityReport(city.id, on, copy), !on ? `${city.name} is added and off.` : data.can_scan ? `${city.name} is on. Its first scan is running.` : `${city.name} is on. It waits for the next scan.`, { undo: false });
    setAdding(false);
    openTab("cities");
    setFilter("all");
    setSearch(city.name);
  };

  const target = opened && data ? (opened.list ? data.lists.find((list) => list.key === opened.id) : data.cities.find((city) => city.id === opened.id)) : null;
  const notice = data ? spendNotice(data) : "";
  const ask = asking ? confirmWords(asking) : null;
  return (
    <div className="flex min-w-0 flex-col gap-6">
      <PageHeader
        title="Host city report" description="What else is on in each city, for hosts there."
        actions={data ? <Act variant="primary" onClick={() => setAdding(true)}>Add a city</Act> : null}
        tabs={<Tabs tabs={TABS} activeTab={tab} onChange={openTab} />}
      />
      {!data ? (
        error ? <LoadError title="Couldn't load the cities" message={`${cityReportErrorWords(error)} Nothing has changed.`} onRetry={() => refetch()} />
          : <div aria-busy={loading} aria-label="Loading" className="flex flex-col gap-4"><Skeleton height={72} /><Skeleton height={44} /><Skeleton height={56} /><Skeleton height={56} /><Skeleton height={56} /></div>
      ) : (
        <div role="tabpanel" id={`tabpanel-${tab}`} aria-labelledby={`tab-${tab}`} className="flex min-w-0 flex-col gap-4">
          {tab === "cities" ? (
            <>
              <Masthead data={data} busy={busy} onSet={set} />
              {notice ? <Say tone="warning">{notice}</Say> : null}
              <CityList
                data={data} busy={busy} search={search} filter={filter} onSearch={setSearch} onFilter={setFilter} onSwitch={turn} onRetry={retry}
                onOpen={(city) => setOpened({ list: false, id: city.id })} onAdd={() => setAdding(true)}
              />
            </>
          ) : null}
          {tab === "lists" ? <div><CountryLists lists={data.lists} onOpen={(list) => setOpened({ list: true, id: list.key })} /></div> : null}
          {tab === "changes" ? <div><Changes changes={data.changes} busy={busy} onUndo={(entry) => run(() => undoCityReportChange(entry.id), "Undone.", { undo: false })} /></div> : null}
        </div>
      )}
      {target ? (
        <CityReportEditor
          key={`${opened.list}:${opened.id}`} target={target} isList={opened.list} overview={data} knownSites={KNOWN_SITES} change={change} reload={reload}
          onSwitch={(on) => turn(target, on)} onClose={() => setOpened(null)} suspended={!!asking}
        />
      ) : null}
      {ask ? (
        <Modal open onClose={() => setAsking(null)} title={ask.title} size="sm">
          <ModalBody><p className="text-sm text-[var(--color-text-secondary)]">{ask.text}</p></ModalBody>
          <ModalFooter className="flex-wrap">
            <Act className="flex-1" onClick={() => setAsking(null)}>Keep it on</Act>
            <Act className="flex-1" variant="danger" onClick={confirm}>{ask.yes}</Act>
          </ModalFooter>
        </Modal>
      ) : null}
      {adding && data ? <AddCity data={data} onAdd={add} onClose={() => setAdding(false)} /> : null}
    </div>
  );
}
