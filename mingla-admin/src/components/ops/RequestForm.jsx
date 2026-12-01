// Issue #4677 — New request ("+ New", then Request; it was "Ticket"). One
// form, two kinds of the same object:
//   * Message a host: pick the host (or a brand team), write the title and
//     the message, pick the owner and watcher. One server call
//     (issue_4677_request_create) opens the host conversation, sends the
//     message to the Host app and makes the request card linked to it. This
//     replaces what the Support inbox's New ticket modal did for a person or
//     a brand.
//   * Internal only: the Work board's ticket form, unchanged
//     (components/ops/TicketForm, ops_ticket_create).
// Both take photos (drop, paste or choose) and links (a name and an address).
// Message a host: links ride in the message; photos are sent to the host right
// after it, as one reply. Internal only: links go under What is wrong; photos
// become picture files on the card (staff only).
// Both are the same request on Work, with an owner, watchers and a quiet timer.
import { useEffect, useRef, useState } from "react";
import { Button } from "../ui/Button";
import { useToast } from "../../context/ToastContext";
import * as ops from "../../services/opsService";
import { searchPeople } from "../../services/supportDeskService";
import { opsErrorWords, requestKey } from "../../lib/opsModel";
import { ticketNumber } from "../../lib/ticketModel";
import { REQUEST_KINDS, hostRequestPayload, hostRequestProblems } from "../../lib/supportRequests";
import { PRODUCT_AREAS } from "../support/supportOptions";
import { PeopleField } from "../people/PeopleField";
import { OWNERS_HINT, WATCHERS_HINT, lastOwnerWords, lastWatcherWords } from "../../lib/peopleField";
import { usePeopleDirectory } from "../../hooks/usePeopleDirectory";
import { TicketForm } from "./TicketForm";
import { RequestAttachments } from "./RequestAttachments";
import { useSupportUploads } from "../support/useSupportUploads";
import { sendSupportMessage, uploadSupportImage } from "../../services/supportDeskService";
import { attachCardPhotos, sendHostPhotos } from "../../lib/requestAttachments";
import { linksAppendix } from "../../lib/safeLinks";

const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-brand-700)] focus-visible:ring-offset-2";
const INPUT = `min-h-11 w-full rounded-lg border border-[var(--gray-300)] bg-[var(--color-background-primary)] px-3 text-[13px] text-[var(--color-text-primary)] ${FOCUS}`;
const LABEL = "text-[11px] font-semibold uppercase tracking-wide text-[var(--color-text-tertiary)]";

function FieldError({ words }) {
  return words ? <span role="alert" className="text-[12px] text-[var(--color-error-700)]">{words}</span> : null;
}

/** Props: config, online, onCreated(card), onCancel, onOpenCard(id), canMessageHosts. */
export function RequestForm({ config, online, onCreated, onCancel, onOpenCard, canMessageHosts = true }) {
  const [kind, setKind] = useState(canMessageHosts ? "host" : "internal");
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div role="radiogroup" aria-label="Kind of request" className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
        {REQUEST_KINDS.map((k) => {
          const disabled = k.value === "host" && !canMessageHosts;
          return (
            <button key={k.value} type="button" role="radio" aria-checked={kind === k.value} disabled={disabled} data-request-kind={k.value}
              onClick={() => setKind(k.value)}
              className={`flex min-h-16 flex-col items-start rounded-xl border p-3 text-left disabled:opacity-50 ${kind === k.value ? "border-[var(--color-brand-500)] bg-[var(--color-brand-50)]" : "border-[var(--gray-200)] hover:bg-[var(--gray-50)]"} ${FOCUS}`}>
              <b className="text-[13px] text-[var(--color-text-primary)]">{k.title}</b>
              <small className="text-[12px] text-[var(--color-text-secondary)]">{disabled ? "Support staff message hosts." : k.body}</small>
            </button>
          );
        })}
      </div>
      {kind === "internal" ? (
        <InternalRequestForm key="internal" config={config} online={online} onCancel={onCancel} onCreated={onCreated} onOpenCard={onOpenCard} />
      ) : (
        <HostRequestForm key="host" config={config} online={online} onCancel={onCancel} onCreated={onCreated} />
      )}
      <p className="text-[12px] text-[var(--color-text-tertiary)]">Both kinds are the same request on Work, with an owner, watchers and a quiet timer.</p>
    </div>
  );
}

function InternalRequestForm({ config, online, onCancel, onCreated, onOpenCard }) {
  const { addToast } = useToast();
  const uploads = useSupportUploads({ ticketId: null, isInternal: true, deferred: true });
  const [links, setLinks] = useState([]);
  const stagedKey = useRef(requestKey("web_photo"));
  const afterCreate = async (card) => {
    const answer = await attachCardPhotos({
      cardId: card?.id, staged: uploads.staged(), deps: { uploadCardFile: ops.uploadCardFile },
      makeFile: (item) => new File([item.blob], item.name, { type: item.mime }),
      keyFor: (i) => `${stagedKey.current}-${i}`.slice(0, 80),
    });
    if (!answer.ok) addToast({ variant: "warning", title: "The request was made, but a photo didn’t upload", description: `${answer.error} Add it from the request’s Files.` });
  };
  return (
    <TicketForm key="internal" config={config} online={online} heading="New request" submitLabel="Create request" initialType="task"
      wrongSuffix={linksAppendix(links, "markdown")} onPasteFiles={uploads.onPaste} submitBlocked={uploads.busy || !uploads.ready} afterCreate={afterCreate}
      extraFields={<RequestAttachments uploads={uploads} links={links} onLinks={setLinks} photosHint="Photos stay on the request for the team. No host sees them." />}
      onCancel={onCancel} onCreated={onCreated} onOpenCard={onOpenCard} />
  );
}

function HostRequestForm({ config, online, onCreated, onCancel }) {
  const { addToast } = useToast();
  const directory = usePeopleDirectory();
  const team = directory.people.length ? directory.people : (config?.team || []);
  const me = directory.me || config?.me?.email;
  const [target, setTarget] = useState("person");
  const [host, setHost] = useState(null);
  const [brand, setBrand] = useState(null);
  const [title, setTitle] = useState("");
  const [message, setMessage] = useState("");
  const [productArea, setProductArea] = useState("");
  const [owners, setOwners] = useState(me ? [me] : []);
  const [watchers, setWatchers] = useState([]);
  const [touched, setTouched] = useState(false);
  const uploads = useSupportUploads({ ticketId: null, isInternal: false, deferred: true });
  const [links, setLinks] = useState([]);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState("");
  const keyRef = useRef({ key: null, value: null });
  const form = { host: target === "person" ? host : null, brand: target === "brand" ? brand : null, title, message: message.trim() ? message.trim() + linksAppendix(links, "plain") : message, productArea, owners, watchers };
  const problems = touched ? hostRequestProblems(form) : {};

  const submit = async (e) => {
    e.preventDefault();
    setTouched(true);
    if (Object.keys(hostRequestProblems(form)).length) return;
    const payload = hostRequestPayload(form);
    const value = JSON.stringify(payload);
    // The same request is never sent twice: a retry reuses its key.
    if (keyRef.current.value !== value) keyRef.current = { key: requestKey("web_request"), value };
    setBusy(true);
    setFailed("");
    try {
      const answer = await ops.createRequest(payload, keyRef.current.key);
      keyRef.current = { key: null, value: null };
      // The request exists now: its photos follow the first message in one reply. A failure here never remakes the request.
      const sent = await sendHostPhotos({ supportTicketId: answer?.support_ticket_id, staged: uploads.staged(), deps: { uploadImage: uploadSupportImage, sendMessage: sendSupportMessage } });
      if (!sent.ok) addToast({ variant: "warning", title: "The request was made, but the photos weren’t sent", description: `${sent.error} Add them from the request in Support.` });
      addToast({ variant: "success", title: `${ticketNumber(answer?.card?.number)} made`, description: `${host?.display_name || brand?.label || "The host"} gets your message in the Host app.` });
      onCreated?.(answer?.card);
    } catch (error) {
      setFailed(opsErrorWords(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} noValidate data-request-form="host" className="flex min-w-0 flex-col gap-3 rounded-xl border border-[var(--gray-200)] bg-[var(--color-background-primary)] p-4 shadow-[var(--shadow-sm)]">
      <h2 className="text-[15px] font-semibold text-[var(--color-text-primary)]">New request</h2>
      <div className="flex min-w-0 flex-col gap-1">
        <span className={LABEL}>Who reads it</span>
        <div role="radiogroup" aria-label="Who reads it" className="flex flex-wrap gap-1.5">
          {[{ v: "person", l: "A host" }, { v: "brand", l: "A brand team" }].map((o) => (
            <button key={o.v} type="button" role="radio" aria-checked={target === o.v} onClick={() => setTarget(o.v)}
              className={`min-h-9 rounded-lg px-3 text-[13px] font-semibold ${target === o.v ? "bg-[var(--color-brand-800)] text-white" : "bg-[var(--gray-100)] text-[var(--color-text-secondary)]"} ${FOCUS}`}>{o.l}</button>
          ))}
        </div>
        {target === "person"
          ? <Picker key="person" label="Host" chosen={host} onChoose={setHost} chosenLabel={(p) => p.display_name || p.username || p.email}
              search={async (q) => (await searchPeople(q)).map((p) => ({ ...p, _label: p.display_name || p.username || p.email, _sub: [p.email, p.segment].filter(Boolean).join(" · ") }))} />
          : <Picker key="brand" label="Brand" chosen={brand} onChoose={setBrand} chosenLabel={(b) => b.label}
              search={async (q) => ((await ops.searchLinks("brand", q))?.results || []).map((b) => ({ ...b, _label: b.label, _sub: b.sub || "" }))} />}
        <FieldError words={problems.host} />
      </div>
      <label className="flex min-w-0 flex-col gap-1">
        <span className={LABEL}>Title</span>
        <input value={title} maxLength={160} onChange={(e) => setTitle(e.target.value)} className={INPUT} aria-invalid={problems.title ? "true" : undefined} />
        <FieldError words={problems.title} />
      </label>
      <label className="flex min-w-0 flex-col gap-1">
        <span className={LABEL}>Message to the host</span>
        <textarea value={message} maxLength={8000} onChange={(e) => setMessage(e.target.value)} onPaste={uploads.onPaste} placeholder="They see this in the Host app, as a push."
          aria-invalid={problems.message ? "true" : undefined}
          className={`min-h-[88px] w-full rounded-lg border border-[var(--gray-300)] bg-[var(--color-background-primary)] p-2 text-[13px] ${FOCUS}`} />
        <FieldError words={problems.message} />
      </label>
      <RequestAttachments uploads={uploads} links={links} onLinks={setLinks} disabled={busy} photosHint="The host gets the photos right after your message." />
      <label className="flex min-w-0 flex-col gap-1">
        <span className={LABEL}>Product area (optional)</span>
        <input value={productArea} maxLength={120} list="request-product-areas" onChange={(e) => setProductArea(e.target.value)} className={INPUT} />
        <datalist id="request-product-areas">{PRODUCT_AREAS.map((a) => <option key={a} value={a} />)}</datalist>
      </label>
      <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-1">
          <PeopleField id="new-request-owner" label="Owner" max={1} fitMenu value={owners} team={team} me={me} suggested={[me].filter(Boolean)}
            exclude={watchers} min={1} minWords={lastOwnerWords} hint={OWNERS_HINT} onChange={setOwners} />
          <FieldError words={problems.owners} />
        </div>
        <div className="flex min-w-0 flex-col gap-1">
          <PeopleField id="new-request-watcher" label="Watching" max={10} fitMenu min={0} hint={WATCHERS_HINT} minWords={lastWatcherWords}
            value={watchers} team={team} me={me} suggested={[me].filter(Boolean)} exclude={owners} onChange={setWatchers} />
          <FieldError words={problems.watchers} />
        </div>
      </div>
      {failed && <p role="alert" className="break-words text-[13px] text-[var(--color-error-700)]">{`The request wasn’t made. ${failed}`}</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" className="min-h-11" loading={busy} disabled={!online || busy || uploads.busy || !uploads.ready}>Create request</Button>
        <Button type="button" variant="ghost" className="min-h-11" onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}

/** Search-and-pick one host or brand. */
function Picker({ label, chosen, onChoose, chosenLabel, search }) {
  const [q, setQ] = useState("");
  const [found, setFound] = useState({ query: null, rows: [], error: null });
  const seq = useRef(0);
  // The search is read through a ref: a new function each render must not re-run it.
  const searchRef = useRef(search);
  useEffect(() => { searchRef.current = search; });
  const query = q.trim();
  useEffect(() => {
    if (query.length < 2) return undefined;
    const mine = ++seq.current;
    const timer = setTimeout(async () => {
      try {
        const rows = await searchRef.current(query);
        if (mine === seq.current) setFound({ query, rows: Array.isArray(rows) ? rows.slice(0, 8) : [], error: null });
      } catch (error) {
        if (mine === seq.current) setFound({ query, rows: [], error });
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [query]);
  if (chosen) {
    return (
      <span className="inline-flex max-w-full items-center gap-1 self-start rounded-full bg-[var(--gray-100)] py-0.5 pl-2.5 pr-0.5 text-[13px]">
        <span className="min-w-0 break-words">{chosenLabel(chosen)}</span>
        <button type="button" aria-label={`Change ${label.toLowerCase()}`} onClick={() => onChoose(null)} className={`inline-grid min-h-8 min-w-8 place-items-center rounded-full hover:bg-[var(--gray-200)] ${FOCUS}`}>×</button>
      </span>
    );
  }
  const current = found.query === query;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Search by ${label === "Host" ? "name or email" : "brand name"}`} aria-label={`Search ${label.toLowerCase()}`} className={INPUT} />
      <div aria-live="polite" className="min-w-0">
        {query.length < 2 ? null
          : !current ? <p className="px-1 text-[12.5px] text-[var(--color-text-tertiary)]">Searching…</p>
          : found.error ? <p role="alert" className="px-1 text-[12.5px] text-[var(--color-error-700)]">{found.error?.message || opsErrorWords(found.error)}</p>
          : found.rows.length === 0 ? <p className="px-1 text-[12.5px] text-[var(--color-text-tertiary)]">Nobody matches yet.</p>
          : (
            <ul className="flex min-w-0 flex-col rounded-lg border border-[var(--gray-200)]">
              {found.rows.map((r) => (
                <li key={r.id}>
                  <button type="button" onClick={() => onChoose(r)} className={`flex min-h-11 w-full min-w-0 flex-col justify-center px-2 py-1 text-left hover:bg-[var(--gray-100)] ${FOCUS}`}>
                    <span className="break-words text-[13px] font-medium text-[var(--color-text-primary)]">{r._label}</span>
                    {r._sub && <span className="break-words text-[12px] text-[var(--color-text-tertiary)]">{r._sub}</span>}
                  </button>
                </li>
              ))}
            </ul>
          )}
      </div>
    </div>
  );
}
