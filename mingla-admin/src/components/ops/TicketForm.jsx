// Issue #4420 (step 4) — make a ticket from the Work board ("+ New", then
// Ticket). A ticket is a Work card labelled Ticket: Type, Title, What is wrong,
// Product area, the Owner and the Watcher (chosen by the person making it, with
// the card form's fields and the #4398 one-owner-one-watcher rule) and a due
// date filled in at 7 days. As the title is typed, similar open tickets are
// offered first, each with "Link here" (when a source conversation is attached)
// or "Open". The server checks everything; a refused ticket keeps the form
// filled and says what to fix next to each field.
import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "../ui/Button";
import { useToast } from "../../context/ToastContext";
import * as ops from "../../services/opsService";
import { dayLabel, opsErrorWords, requestKey, todayIso } from "../../lib/opsModel";
import {
  SIMILAR_DEBOUNCE_MS,
  TICKET_SUBMIT_FAILED_WORDS,
  TICKET_TYPES,
  TITLE_MAX,
  WRONG_MAX,
  buildTicketPayload,
  defaultTicketDue,
  fixesByField,
  initialTicketWatchers,
  nextTicketWatchers,
  shouldSearchSimilar,
  similarWords,
  ticketDuplicateNotice,
  ticketFormProblems,
  ticketNumber,
} from "../../lib/ticketModel";
import { PRODUCT_AREAS } from "../support/supportOptions";
import { PeopleField } from "../people/PeopleField";
import { OWNERS_HINT, WATCHERS_HINT, lastOwnerWords, lastWatcherWords } from "../../lib/peopleField";
import { usePeopleDirectory } from "../../hooks/usePeopleDirectory";
import { AUTO_GROW_CLASS, useAutoGrow } from "./useAutoGrow";
import { CalendarInput } from "@mingla/calendar-web";

const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-brand-700)] focus-visible:ring-offset-2";
const INPUT = `min-h-11 w-full rounded-lg border border-[var(--gray-300)] bg-[var(--color-background-primary)] px-3 text-[13px] text-[var(--color-text-primary)] ${FOCUS}`;
const LABEL = "text-[11px] font-semibold uppercase tracking-wide text-[var(--color-text-tertiary)]";

function FieldError({ id, words }) {
  return words ? <span id={id} role="alert" className="text-[12px] text-[var(--color-error-700)]">{words}</span> : null;
}

/**
 * Props: config (ops config: me, team), online, headingRef, onCreated(card),
 * onCancel, onOpenCard(id, { number, title }) (opens that ticket, links nothing),
 * onLinked(id) (only after the server confirmed "Link here"), and optionally the conversation the ticket comes
 * from: conversation { id, label }, createdFrom ("board" | "conversation" |
 * "brand_group"), brandId, initialTitle, initialWhatIsWrong, initialType, initialProductArea,
 * onDirtyChange(dirty): told when the form gains or loses edits, and
 * stickyActions: keep Make ticket / Cancel in view at the bottom of a
 * scrolling side panel. #4677: heading and submitLabel let New request reuse
 * this form for Internal only (defaults unchanged everywhere else); wrongSuffix
 * (links text added under What is wrong), extraFields (photos and links),
 * submitBlocked, onPasteFiles and afterCreate(card) (awaited once the ticket is
 * made, before onCreated; it never throws into the form) are New request's too.
 */
export function TicketForm({ heading = "New ticket", submitLabel = "Make ticket", config, online, headingRef, onCreated, onCancel, onOpenCard, onLinked, onDirtyChange, stickyActions = false, conversation = null, createdFrom = "board", brandId = null, initialTitle = "", initialWhatIsWrong = "", initialType = "bug", initialProductArea = "", wrongSuffix = "", extraFields = null, submitBlocked = false, onPasteFiles, afterCreate }) {
  const { addToast } = useToast();
  const directory = usePeopleDirectory();
  const team = directory.people.length ? directory.people : (config?.team || []);
  const me = config?.me?.email;
  const today = todayIso();
  const [type, setType] = useState(initialType);
  const [title, setTitle] = useState(initialTitle);
  const titleGrow = useAutoGrow(title);
  const [whatIsWrong, setWhatIsWrong] = useState(initialWhatIsWrong);
  const [productArea, setProductArea] = useState(initialProductArea);
  // The person making the ticket picks its owner, like any card; they usually suggest themselves.
  const [owners, setOwners] = useState(me ? [me] : []);
  // One watcher who is not the owner, like any card: the creator is filled in
  // only when they are not the owner; otherwise the person picks one.
  const [watchers, setWatchers] = useState(() => initialTicketWatchers(me ? [me] : [], me));
  const changeOwners = (next) => { setOwners(next); setWatchers((w) => nextTicketWatchers(next, w, me)); };
  // Due is filled in at 7 days and editable; clearing it leaves the server's 7-day default.
  const [due, setDue] = useState(() => defaultTicketDue(today));
  const [source, setSource] = useState(conversation);
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState(null);
  const [duplicate, setDuplicate] = useState(null);
  // #4420 rework 3 (G4): a failed request, said beside Make ticket.
  const [submitFailed, setSubmitFailed] = useState(null);
  const [touched, setTouched] = useState(false);
  const keyRef = useRef({ key: null, value: null });

  const form = { type, title, whatIsWrong: whatIsWrong + wrongSuffix, productArea, owners, watchers, due, conversationIds: source ? [source.id] : [], brandId };
  const payload = useMemo(() => buildTicketPayload(form, { createdFrom: source && createdFrom === "board" ? "conversation" : createdFrom }), [type, title, whatIsWrong, wrongSuffix, productArea, owners, watchers, due, source, brandId, createdFrom]); // eslint-disable-line react-hooks/exhaustive-deps
  const problems = touched ? ticketFormProblems(form) : {};
  // Edits: the form differs from how it opened (a side panel asks before discarding them).
  const snapshot = JSON.stringify(form);
  const [openedAs] = useState(snapshot);
  const dirty = snapshot !== openedAs;
  useEffect(() => { onDirtyChange?.(dirty); }, [dirty, onDirtyChange]);
  const serverWords = refused?.status === "refused" ? fixesByField(refused.fixes) : {};
  const wordsFor = (field) => serverWords[field] || problems[field] || "";

  // Similar open tickets, offered first (debounced, 3+ characters).
  const [similar, setSimilar] = useState({ text: "", rows: [], error: null });
  const seq = useRef(0);
  const searched = title.trim();
  useEffect(() => {
    if (!shouldSearchSimilar(searched)) return undefined;
    const mine = ++seq.current;
    const timer = setTimeout(async () => {
      try {
        const rows = await ops.similarTickets(searched, 5);
        if (mine === seq.current) setSimilar({ text: searched, rows: Array.isArray(rows) ? rows : [], error: null });
      } catch (error) {
        if (mine === seq.current) setSimilar({ text: searched, rows: [], error });
      }
    }, SIMILAR_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [searched]);
  const similarShown = shouldSearchSimilar(searched) && similar.text === searched;

  const [linkingId, setLinkingId] = useState(null);
  const linkHere = async (row) => {
    if (!source) return;
    setLinkingId(row.id);
    try {
      const read = await ops.getWork(row.id);
      const answer = await ops.linkTicketConversation(row.id, source.id, read?.card?.revision);
      addToast({ variant: "success", title: answer?.changed === false ? `Already a reporter on ${ticketNumber(row.number)}` : `Added as a reporter on ${ticketNumber(row.number)}` });
      onLinked?.(row.id);
    } catch (error) {
      addToast({ variant: "error", title: "Couldn’t link here", description: opsErrorWords(error) });
    } finally {
      setLinkingId(null);
    }
  };

  const submit = async (e) => {
    e.preventDefault();
    setTouched(true);
    if (Object.keys(ticketFormProblems(form)).length > 0) return;
    const value = JSON.stringify(payload);
    if (keyRef.current.value !== value) keyRef.current = { key: requestKey("web_ticket"), value };
    setBusy(true);
    setDuplicate(null);
    setSubmitFailed(null);
    try {
      const answer = await ops.createTicket(payload, keyRef.current.key);
      if (answer?.status === "added") {
        setRefused(null);
        keyRef.current = { key: null, value: null };
        addToast({ variant: "success", title: `Ticket ${ticketNumber(answer.card?.number)} made`, description: [...owners, ...watchers].some((o) => o !== me) ? "The people on it were told." : undefined });
        try { await afterCreate?.(answer.card); } catch { /* the caller says what didn't attach */ }
        onCreated?.(answer.card);
      } else if (answer?.status === "duplicate") {
        setRefused(null);
        setDuplicate(answer);
      } else {
        setRefused(answer || { status: "refused", fixes: [] });
      }
    } catch (error) {
      // The request key is kept, so Try again is safe (the same request never makes two tickets).
      setSubmitFailed(`${TICKET_SUBMIT_FAILED_WORDS} (${opsErrorWords(error)})`);
    } finally {
      setBusy(false);
    }
  };

  const dupNotice = duplicate ? ticketDuplicateNotice(duplicate, { hasSource: Boolean(source) }) : null;
  const unplaced = refused?.status === "refused" ? (refused.fixes || []).filter((f) => !["type", "title", "what_is_wrong", "product_area", "due_on", "owners", "watchers"].includes(f.field)) : [];

  return (
    <form onSubmit={submit} noValidate data-ticket-form="" className="flex min-w-0 flex-col gap-3 rounded-xl border border-[var(--gray-200)] bg-[var(--color-background-primary)] p-4 shadow-[var(--shadow-sm)]">
      {/* #4677: New request's drawer already names it, so it passes no heading (never "New request" twice). */}
      {heading ? <h2 ref={headingRef} tabIndex={-1} className="text-[15px] font-semibold text-[var(--color-text-primary)]">{heading}</h2> : null}

      <fieldset className="flex min-w-0 flex-col gap-1">
        <legend className={LABEL}>Type</legend>
        <div role="radiogroup" aria-label="Type" className="flex min-w-0 flex-wrap gap-1.5">
          {TICKET_TYPES.map((t) => (
            <button key={t.value} type="button" role="radio" aria-checked={type === t.value} onClick={() => setType(t.value)}
              className={`min-h-11 rounded-lg px-3 text-[13px] font-semibold ${type === t.value ? "bg-[var(--color-brand-800)] text-white" : "bg-[var(--gray-100)] text-[var(--color-text-secondary)] hover:bg-[var(--gray-200)]"} ${FOCUS}`}>
              {t.label}
            </button>
          ))}
        </div>
        <FieldError id="ticket-type-error" words={wordsFor("type")} />
      </fieldset>

      <div className="flex min-w-0 flex-col gap-1">
        {/* #4677 polish: one label, tied by htmlFor, so a screen reader says "Title" once. */}
        <label id="new-ticket-title-label" htmlFor="new-ticket-title" className={LABEL}>Title</label>
        <textarea
          id="new-ticket-title"
          aria-describedby={wordsFor("title") ? "ticket-title-error" : undefined}
          value={title}
          ref={titleGrow}
          rows={1}
          maxLength={TITLE_MAX}
          aria-invalid={wordsFor("title") ? "true" : undefined}
          onChange={(e) => setTitle(e.target.value.replace(/[\r\n]+/g, " "))}
          onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }}
          className={`min-h-11 w-full whitespace-pre-wrap break-words rounded-lg border border-[var(--gray-300)] bg-[var(--color-background-primary)] px-3 py-2.5 text-[13px] leading-snug text-[var(--color-text-primary)] ${AUTO_GROW_CLASS} ${FOCUS}`}
        />
        <FieldError id="ticket-title-error" words={wordsFor("title")} />
      </div>

      {shouldSearchSimilar(searched) && (
        <div data-similar-tickets="" aria-live="polite" className="flex min-w-0 flex-col gap-1.5 rounded-xl border border-[var(--gray-200)] bg-[var(--color-background-secondary)] p-2">
          <p className={LABEL}>Similar open tickets</p>
          {!similarShown ? (
            <p className="px-1 text-[13px] text-[var(--color-text-tertiary)]">Looking…</p>
          ) : similar.error ? (
            <p role="alert" className="px-1 text-[13px] text-[var(--color-error-700)]">{opsErrorWords(similar.error)}</p>
          ) : similar.rows.length === 0 ? (
            <p className="px-1 text-[13px] text-[var(--color-text-tertiary)]">No similar open ticket.</p>
          ) : (
            <ul className="flex min-w-0 flex-col">
              {similar.rows.map((row) => (
                <li key={row.id} className="flex min-w-0 flex-wrap items-center justify-between gap-2 px-1 py-1">
                  <span className="min-w-0"><span className="block break-words text-[13px] font-medium text-[var(--color-text-primary)]">{row.title}</span><span className="text-[12px] text-[var(--color-text-tertiary)]">{similarWords(row)}</span></span>
                  {source ? (
                    <Button type="button" variant="secondary" className="min-h-11" loading={linkingId === row.id} disabled={!online || !!linkingId} onClick={() => linkHere(row)}>Link here</Button>
                  ) : (
                    <Button type="button" variant="ghost" className="min-h-11" onClick={() => onOpenCard?.(row.id, { number: row.number, title: row.title, type: row.type })}>Open</Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <label className="flex min-w-0 flex-col gap-1">
        <span className={LABEL}>What is wrong</span>
        <textarea value={whatIsWrong} maxLength={WRONG_MAX} aria-invalid={wordsFor("what_is_wrong") ? "true" : undefined}
          onChange={(e) => setWhatIsWrong(e.target.value)} onPaste={onPasteFiles} placeholder="What happened, and what should have happened?"
          className={`min-h-[88px] w-full rounded-lg border border-[var(--gray-300)] bg-[var(--color-background-primary)] p-2 text-[13px] ${FOCUS}`} />
        <FieldError id="ticket-wrong-error" words={wordsFor("what_is_wrong")} />
      </label>

      <label className="flex min-w-0 flex-col gap-1">
        <span className={LABEL}>Product area</span>
        <input value={productArea} maxLength={120} list="ticket-product-areas" placeholder="Pick one or type your own"
          aria-invalid={wordsFor("product_area") ? "true" : undefined}
          onChange={(e) => setProductArea(e.target.value)} className={INPUT} />
        <datalist id="ticket-product-areas">{PRODUCT_AREAS.map((area) => <option key={area} value={area} />)}</datalist>
        <FieldError id="ticket-area-error" words={wordsFor("product_area")} />
      </label>

      <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-1">
          {/* #4571: 1 to 10 owners and 1 to 10 watchers, nobody in both. */}
          <PeopleField id="new-ticket-owner" label="Owners" max={10} fitMenu value={owners} team={team} me={directory.me || me}
            suggested={[directory.me || me].filter(Boolean)} exclude={watchers} min={1} minWords={lastOwnerWords} hint={OWNERS_HINT} onChange={changeOwners} />
          <FieldError id="ticket-owner-error" words={wordsFor("owner") || wordsFor("owners")} />
        </div>
        <div className="flex min-w-0 flex-col gap-1">
          <PeopleField id="new-ticket-watcher" label="Watching" max={10} fitMenu min={0} hint={WATCHERS_HINT} minWords={lastWatcherWords}
            value={watchers} team={team} me={directory.me || me} suggested={[directory.me || me].filter(Boolean)} exclude={owners} onChange={(next) => setWatchers(next)} />
          <FieldError id="ticket-watcher-error" words={wordsFor("watchers")} />
        </div>
        <label className="flex min-w-0 flex-col gap-1">
          <span className={LABEL}>Due</span>
          <CalendarInput mode="date" value={due} onChange={(e) => setDue(e.target.value)} className={INPUT} aria-describedby="ticket-due-note" />
          <span id="ticket-due-note" className="text-[12px] text-[var(--color-text-tertiary)]">{due ? `Due ${dayLabel(due)}` : "No date picked: it will be due in 7 days."}</span>
          <FieldError id="ticket-due-error" words={wordsFor("due_on")} />
        </label>
      </div>

      {extraFields}

      <div className="flex min-w-0 flex-col gap-1.5">
        <span className={LABEL}>Source conversation (optional)</span>
        {source ? (
          <span className="inline-flex max-w-full items-center gap-1 self-start rounded-full bg-[var(--gray-100)] py-0.5 pl-2.5 pr-0.5 text-[13px]">
            <span className="min-w-0 break-words">{source.label}</span>
            <button type="button" aria-label={`Remove ${source.label}`} onClick={() => setSource(null)} className={`inline-grid min-h-8 min-w-8 place-items-center rounded-full hover:bg-[var(--gray-200)] ${FOCUS}`}>×</button>
          </span>
        ) : picking ? (
          <ConversationPicker onPick={(pick) => { setSource(pick); setPicking(false); }} onClose={() => setPicking(false)} />
        ) : (
          <button type="button" onClick={() => setPicking(true)} className={`min-h-11 self-start rounded-lg px-2 text-[13px] font-semibold text-[var(--color-brand-700)] hover:bg-[var(--color-brand-50)] ${FOCUS}`}>+ Link a conversation</button>
        )}
      </div>

      <div data-ticket-actions="" className={`flex flex-wrap gap-2 ${stickyActions ? "sticky bottom-0 -mx-4 -mb-4 rounded-b-xl border-t border-[var(--gray-200)] bg-[var(--color-background-primary)] px-4 py-3" : ""}`}>
        {/* #4420 rework 3 (G4): what the server said about this submit sits beside Make ticket, announced. */}
        {unplaced.length > 0 && (
          <div role="alert" data-ticket-submit-notice="" className="w-full rounded-xl bg-[var(--color-error-50)] p-3 text-[13px] text-[var(--color-error-700)]">
            {unplaced.map((f, i) => <p key={`${f.field}-${i}`} className="break-words">{f.message}</p>)}
          </div>
        )}
        {dupNotice && (
          <div role="alert" data-ticket-submit-notice="" className="flex w-full min-w-0 flex-col gap-2 rounded-xl bg-[var(--color-warning-50)] p-3 text-[13px] text-[var(--color-warning-700)]">
            <p className="break-words">{dupNotice.words}</p>
            {dupNotice.existingId ? (
              <div className="flex flex-wrap gap-2">
                {dupNotice.canLink ? (
                  <Button type="button" variant="secondary" className="min-h-11" loading={linkingId === dupNotice.existingId} disabled={!online || !!linkingId}
                    onClick={() => linkHere({ id: dupNotice.existingId, number: dupNotice.number })}>Link here</Button>
                ) : null}
                <Button type="button" variant="secondary" className="min-h-11" onClick={() => onOpenCard?.(dupNotice.existingId, { number: dupNotice.number, title: dupNotice.title })}>Open {dupNotice.number != null ? ticketNumber(dupNotice.number) : "it"}</Button>
              </div>
            ) : null}
          </div>
        )}
        {submitFailed && (
          <p role="alert" data-ticket-submit-notice="" className="w-full break-words text-[13px] text-[var(--color-error-700)]">{submitFailed}</p>
        )}
        <Button type="submit" className="min-h-11" loading={busy} disabled={!online || busy || submitBlocked}>{submitLabel}</Button>
        <Button type="button" variant="ghost" className="min-h-11" onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}

/** Search a support conversation by customer name or conversation number. */
function ConversationPicker({ onPick, onClose }) {
  const [q, setQ] = useState("");
  const [found, setFound] = useState({ query: null, rows: [], error: null });
  const seq = useRef(0);
  const query = q.trim();
  useEffect(() => {
    if (query.length < 2) return undefined;
    const mine = ++seq.current;
    const timer = setTimeout(async () => {
      try {
        const rows = await ops.searchConversations(query);
        if (mine === seq.current) setFound({ query, rows: Array.isArray(rows) ? rows : [], error: null });
      } catch (error) {
        if (mine === seq.current) setFound({ query, rows: [], error });
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [query]);
  const current = found.query === query;
  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-xl border border-[var(--gray-200)] bg-[var(--color-background-secondary)] p-2">
      <input type="search" autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Customer name or conversation number" aria-label="Search conversations" className={INPUT} />
      <div aria-live="polite" className="min-w-0">
        {query.length < 2 ? <p className="px-1 text-[13px] text-[var(--color-text-tertiary)]">Type at least 2 letters or a number.</p>
          : !current ? <p className="px-1 text-[13px] text-[var(--color-text-tertiary)]">Searching…</p>
          : found.error ? <p role="alert" className="px-1 text-[13px] text-[var(--color-error-700)]">{opsErrorWords(found.error)}</p>
          : found.rows.length === 0 ? <p className="px-1 text-[13px] text-[var(--color-text-tertiary)]">Nothing found.</p>
          : (
            <ul className="flex min-w-0 flex-col">
              {found.rows.map((r) => (
                <li key={r.id}>
                  <button type="button" onClick={() => onPick({ id: r.id, label: r.label })} className={`flex min-h-11 w-full min-w-0 flex-col justify-center rounded-lg px-2 py-1 text-left hover:bg-[var(--gray-100)] ${FOCUS}`}>
                    <span className="break-words text-[13px] font-medium text-[var(--color-text-primary)]">{r.label}</span>
                    {r.customer_name && <span className="break-words text-[12px] text-[var(--color-text-tertiary)]">{r.customer_name}</span>}
                  </button>
                </li>
              ))}
            </ul>
          )}
      </div>
      <button type="button" onClick={onClose} className={`min-h-11 self-start rounded-lg px-2 text-[13px] font-semibold text-[var(--color-text-secondary)] hover:bg-[var(--gray-100)] ${FOCUS}`}>Cancel</button>
    </div>
  );
}
