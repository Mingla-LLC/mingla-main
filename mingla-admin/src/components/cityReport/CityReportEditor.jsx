// Issue #5023: one city, or one country's list, opened from the Host city report page. Site and page changes wait in a
// draft until Save; the switch and the scan act at once.
import { useState } from "react";
import { X } from "lucide-react";
import { Drawer } from "../ui/Drawer";
import { Modal, ModalBody, ModalFooter } from "../ui/Modal";
import { Badge } from "../ui/Badge";
import { Input, Select } from "../ui/Input";
import { timeAgo } from "../../lib/formatters";
import {
  MAX_PAGES, MAX_SEARCHES, and, changedBy, cityReportErrorWords, cityStatus, draftWith, foundWords, isStale, listName, nextMonday, pageLink, pageProblem, pageReadWords, scanNowState, searchCount,
  searchesWords, shortLink,
} from "../../lib/cityReportAdmin";
import { followCountryList, saveCityReport, saveCityReportList, scanCityReport } from "../../services/cityReportAdminService";
import { SiteTry } from "./SiteTry";
import { Act, Row, Say, Section, Switch } from "./parts";

const plain = (sites) => sites.map(({ host, searches }) => ({ host, searches }));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function SiteRow({ site, city, removed, onSearches, onRemove, onKeep }) {
  const detail = removed ? "Removed when you save" : site.fresh ? "Starts with the next scan" : foundWords(site, city);
  return (
    <Row title={site.name} detail={[site.name === site.host ? "" : site.host, detail].filter(Boolean).join(". ")} struck={removed} fresh={site.fresh}>
      {removed ? <Act aria-label={`Keep ${site.name}`} onClick={onKeep}>Keep it</Act> : (
        <>
          <Select className="!w-[148px]" aria-label={`How closely to check ${site.name}`} value={site.searches} onChange={(event) => onSearches(Number(event.target.value))}>
            {[0, 1, 2, 3, 4].filter((n) => n < 4 || site.searches === 4).map((n) => <option key={n} value={n}>{n ? `${n} ${n === 1 ? "search" : "searches"}` : "With others"}</option>)}
          </Select>
          <Act icon={X} className="!w-11 shrink-0" aria-label={`Remove ${site.name}`} onClick={onRemove} />
        </>
      )}
    </Row>
  );
}

function PageList({ city, pages, knownSites, onChange }) {
  const [text, setText] = useState("");
  const [problem, setProblem] = useState("");
  const read = city.pages_read || [];
  const failure = (link) => read.find((page) => page.url === link)?.error;
  const found = read.filter((page) => !page.chosen && !page.error && !pages.includes(page.url));
  const add = (value) => {
    const wrong = pageProblem(value, pages, knownSites);
    setProblem(wrong);
    if (!wrong) { onChange([...pages, pageLink(value)]); setText(""); }
  };
  return (
    <Section title="Pages to read" detail={`Public "what's on" lists. An event only shows if a page like this, or Ticketmaster, lists it. Each scan also finds up to 6 by itself.`}>
      {pages.map((page) => (
        <Row key={page} title={shortLink(page)} detail={failure(page) ? pageReadWords(failure(page)) : city.pages.includes(page) ? "Read on every scan" : "Starts with the next scan"} fresh={!city.pages.includes(page)}>
          <Act icon={X} className="!w-11 shrink-0" aria-label={`Remove ${shortLink(page)}`} onClick={() => { setProblem(""); onChange(pages.filter((other) => other !== page)); }} />
        </Row>
      ))}
      {pages.length ? null : <p className="py-1 text-sm text-[var(--color-text-tertiary)]">None added. The scan still looks for its own.</p>}
      <form className="mt-2 flex items-start gap-2" onSubmit={(event) => { event.preventDefault(); add(text); }}>
        <Input value={text} aria-label="Page link" placeholder="Paste a page link" autoCapitalize="off" autoCorrect="off" spellCheck={false} onChange={(event) => { setText(event.target.value); setProblem(""); }} />
        <Act type="submit" className="shrink-0" disabled={!text.trim()}>Add</Act>
      </form>
      {problem ? <div className="mt-3"><Say tone="error">{problem}</Say></div> : null}
      {found.length ? (
        <div className="mt-4">
          <p className="text-sm font-medium text-[var(--color-text-secondary)]">Found by the last scan</p>
          {found.map((page) => (
            <Row key={page.url} title={page.title || shortLink(page.url)} detail={shortLink(page.url)}>
              <Act disabled={pages.length >= MAX_PAGES} aria-label={`Add page ${shortLink(page.url)}`} onClick={() => add(page.url)}>Add page</Act>
            </Row>
          ))}
        </div>
      ) : null}
    </Section>
  );
}

/** `target` is a city or a list from the overview; `isList` says which. `change(work, words)` runs a call and shows its answer. */
export function CityReportEditor({ target, isList, overview, knownSites, change, reload, onSwitch, onClose, suspended }) {
  const [draft, setDraft] = useState(null); // { sites, pages, rev }: null while nothing is changed, and each part null until that part is
  const [busy, setBusy] = useState("");
  const [problem, setProblem] = useState(null);
  const [leaving, setLeaving] = useState(false);

  const name = isList ? `${listName(target.key)} list` : target.name;
  const sites = draft?.sites || target.sites;
  const kept = sites.filter((site) => !site.gone);
  const pages = draft?.pages || target.pages || [];
  const sitesChanged = !!draft?.sites && !same(plain(kept), plain(target.sites));
  const pagesChanged = !!draft?.pages && !same(pages, target.pages || []);
  const dirty = sitesChanged || pagesChanged;
  const count = searchCount(target, kept);
  const over = count > MAX_SEARCHES;
  const status = isList ? null : cityStatus(target, overview);
  const scan = isList ? null : scanNowState(target, overview);
  const users = isList ? target.used_by.map((city) => city.name) : (overview.lists.find((list) => list.key === target.list)?.used_by || []).filter((city) => city.id !== target.id).map((city) => city.name);
  const follows = !isList && target.list === target.country_list;
  const ownList = !isList && !follows;

  const edit = (next) => { setProblem(null); setDraft(draftWith(draft, target.rev, next)); };
  const setSite = (host, next) => edit({ sites: sites.map((site) => (site.host === host ? { ...site, ...next } : site)) });
  const addSite = (host) => edit({ sites: [...sites.filter((site) => site.host !== host), { host, name: host, searches: 0, fresh: true }] });
  const discard = () => { setDraft(null); setProblem(null); };

  const act = async (kind, work, words, options) => {
    setBusy(kind);
    setProblem(null);
    try {
      await change(work, words, options);
      return true;
    } catch (error) {
      if (isStale(error)) {
        try {
          await reload();
          setProblem({ stale: true, words: cityReportErrorWords(error) });
        } catch (failed) {
          setProblem({ words: cityReportErrorWords(failed) });
        }
      } else setProblem({ words: cityReportErrorWords(error) });
      return false;
    } finally {
      setBusy("");
    }
  };
  const save = async (withScan) => {
    const work = isList
      ? () => saveCityReportList(target.key, draft.rev, plain(kept))
      : () => saveCityReport(target.id, draft.rev, { sites: sitesChanged ? plain(kept) : null, pages: pagesChanged ? pages : null, scan: withScan });
    const saved = await act(withScan ? "savescan" : "save", work, withScan ? `Saved. Scanning ${name} now.` : `Saved. It starts with the next scan, on ${nextMonday()}.`, { undo: !withScan });
    if (!saved) return;
    discard();
    setLeaving(false);
  };
  const lastChange = problem?.stale ? overview.changes.find((entry) => (isList ? entry.list === target.key : entry.city === target.name)) : null;
  const leave = () => (dirty ? setLeaving(true) : onClose());

  return (
    <>
      <Drawer
        open onClose={leave} title={name} suspended={suspended || (leaving && dirty)}
        header={(
          <div className="min-w-0">
            <p aria-hidden="true" className="break-words font-serif text-[28px] leading-[1.1] text-[var(--color-text-primary)]">{name}</p>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-[var(--color-text-tertiary)]">
              {isList ? <span>{users.length ? `Changes reach ${and(users)}` : "No city uses it now"}</span> : (
                <>
                  <Badge variant={status.tone}>{status.label}</Badge>
                  <span>{status.kind === "fail" ? status.detail : target.is_on ? `${target.events} ${target.events === 1 ? "event" : "events"} ahead` : status.detail}</span>
                </>
              )}
            </div>
          </div>
        )}
        footer={dirty ? (
          <div className="flex flex-col gap-3">
            {problem?.stale ? (
              <Say tone="warning">
                <p>{`${isList ? `The ${name} was` : `${name}'s sites were`} changed${lastChange ? ` ${timeAgo(lastChange.at)} by ${changedBy(lastChange).toLowerCase()}` : ""} while you were editing. Look at the new list before you save yours.`}</p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <Act onClick={discard}>See the new list</Act>
                  <Act onClick={() => { setProblem(null); setDraft({ ...draft, rev: target.rev }); }}>Keep editing mine</Act>
                </div>
              </Say>
            ) : (
              <>
                {problem ? <Say tone="error">{`Couldn't save. ${problem.words} Your changes are still here.`}</Say> : (
                  <p className="text-sm text-[var(--color-text-tertiary)]"><strong className="font-semibold text-[var(--color-text-primary)]">Not saved yet.</strong>{` Starts ${nextMonday()}.`}</p>
                )}
                <div className="flex flex-wrap gap-2">
                  <Act className="flex-auto !px-3" disabled={!!busy} onClick={discard}>Discard</Act>
                  {scan?.can ? <Act className="flex-auto !px-3" disabled={over || !!busy} loading={busy === "savescan"} onClick={() => save(true)}>Save and scan now</Act> : null}
                  <Act className="flex-auto !px-3" variant="primary" disabled={over || !!busy} loading={busy === "save"} onClick={() => save(false)}>{problem ? "Save again" : "Save"}</Act>
                </div>
              </>
            )}
          </div>
        ) : null}
      >
        {isList ? null : (
          <>
            <Row title={`Report for ${name}`} detail={`${target.is_on ? "Scanned every Monday and shown to hosts" : "Not scanned and not shown"}${target.shared_with ? `. Shared with ${target.shared_with}` : ""}`}>
              <Switch on={target.is_on} label={`${name} report`} onChange={onSwitch} />
            </Row>
            <Row title="Scan now" detail={scan.words}>
              <Act disabled={!scan.can || dirty || !!busy} loading={busy === "scan"} onClick={() => act("scan", () => scanCityReport(target.id), `Scanning ${name} now.`, { undo: false })}>Scan now</Act>
            </Row>
          </>
        )}
        {!dirty && problem?.words ? <div className="pt-3"><Say tone="error">{problem.words}</Say></div> : null}
        {follows ? <div className="pt-4"><Say>{`${name} uses the ${listName(target.list)} list${users.length ? `, with ${and(users)}` : ""}. If you change sites here, ${name} gets its own list.`}</Say></div> : null}
        {ownList ? (
          <div className="pt-4">
            <Say>
              <p>{`${name} has its own list.`}</p>
              <Act className="mt-2" disabled={dirty || !!busy} loading={busy === "follow"} onClick={() => act("follow", () => followCountryList(target.id, target.rev), `${name} uses the ${listName(target.country_list)} list.`)}>{`Use the ${listName(target.country_list)} list`}</Act>
            </Say>
          </div>
        ) : null}
        <Section title="Sites to search" detail={searchesWords(count, !isList)}>
          {over ? <Say tone="error">{`That's more than ${MAX_SEARCHES} searches. Lower one site, or check it with others.`}</Say> : null}
          {sites.map((site) => (
            <SiteRow
              key={site.host} site={site} city={isList ? null : target} removed={!!site.gone}
              onSearches={(searches) => setSite(site.host, { searches })} onKeep={() => setSite(site.host, { gone: false })}
              onRemove={() => (site.fresh ? edit({ sites: sites.filter((other) => other.host !== site.host) }) : setSite(site.host, { gone: true }))}
            />
          ))}
        </Section>
        <SiteTry
          city={isList ? target.used_by[0] || null : target} sites={kept} onAdd={addSite} addLabel={`Add to ${isList ? "the list" : name}`}
          suggested={isList ? [] : target.suggested.filter((site) => !sites.some((other) => other.host === site.host))}
        />
        {isList ? null : <PageList city={target} pages={pages} knownSites={knownSites} onChange={(next) => edit({ pages: next })} />}
      </Drawer>
      <Modal open={leaving && dirty} onClose={() => setLeaving(false)} title="Leave without saving?" size="sm">
        <ModalBody><p className="text-sm text-[var(--color-text-secondary)]">{`Your changes to ${isList ? `the ${name}` : name} will be lost.`}</p></ModalBody>
        <ModalFooter className="flex-wrap">
          <Act className="flex-1" onClick={() => setLeaving(false)}>Keep editing</Act>
          <Act className="flex-1" variant="danger" onClick={onClose}>Leave</Act>
        </ModalFooter>
      </Modal>
    </>
  );
}
