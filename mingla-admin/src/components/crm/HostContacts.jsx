// #4847 B1 (Seth, 12 Dec): Contacts on a host card, just above Brands · Offerings · Venues · Library. Two tabs,
// Host · Team (Host first, the same strip as the tabbed box):
//   Host  the host row (initials, the card's person, role and business, the contact rule) and their phones, emails,
//         handles and website (Copy / Email / Open; a wrong one red and struck through with its reason; a handle's
//         followers edited inline).
//   Team  the people on every brand the host is on, in Mingla, by name and role only (never an email or a phone),
//         and the other host cards on those brands. "Card" opens that person's own host card beside.
// Edit turns the box into fields in place: the person (the M29 person save), the identifiers editor and the
// contact rule (with its reason). Each field saves by itself; Done or Esc returns to the read view.
import { useEffect, useId, useState } from "react";
import { Copy, ExternalLink, Globe, Mail, Pencil, Phone } from "lucide-react";
import { useToast } from "../../context/ToastContext";
import { badRouteWords, errorWords, loadErrorWords, quickLinks } from "../../lib/crmModel";
import { personChange } from "../../lib/personCardModel";
import { contactsCountWords, hostRoleLine, teamLine } from "../../lib/hostContactsModel";
import { initials } from "../../lib/hostLibraryModel";
import { setPerson } from "../../services/crmService";
import { IdentifiersField } from "./IdentifiersField";
import { ContactRuleField } from "./ContactRuleField";
import { AddPersonChip } from "./PersonLine";
import { CONTROL_CLASS } from "./fields";

const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-brand-700)] focus-visible:ring-offset-2";
const BOX = "flex min-w-0 flex-col overflow-hidden rounded-xl border border-[var(--gray-200)] bg-[var(--color-background-primary)] shadow-[0_1px_2px_rgba(0,0,0,0.04)]";
const ACT = `inline-flex min-h-11 shrink-0 items-center gap-1 rounded-lg border border-[var(--gray-200)] px-2.5 text-[12.5px] font-semibold text-[var(--color-text-primary)] hover:bg-[var(--gray-50)] disabled:opacity-50 sm:min-h-7 ${FOCUS}`;
const DISC = "grid shrink-0 place-items-center rounded-full bg-[var(--a-chip,var(--gray-100))] font-bold text-[var(--a-chip-ink,var(--color-text-secondary))]";
const ROUTE_ICONS = { website: Globe, phone: Phone, email: Mail };
const PLATFORM_WORDS = { instagram: "Instagram", tiktok: "TikTok", facebook: "Facebook", x: "X", youtube: "YouTube", linkedin: "LinkedIn", snapchat: "Snapchat", threads: "Threads" };

function RouteRows({ record, disabled, onFollowers }) {
  const { addToast } = useToast();
  const links = quickLinks(record);
  const handles = new Map((record.identifiers || []).filter((i) => i.kind === "handle" && i.id).map((i) => [i.id, i]));
  const copy = async (value) => {
    try {
      if (!navigator?.clipboard?.writeText) throw new Error("no clipboard");
      await navigator.clipboard.writeText(value);
      addToast({ variant: "success", title: `Copied ${value}` });
    } catch (err) {
      console.error("[crm] copy failed:", err?.message || err);
      addToast({ variant: "error", title: "Couldn’t copy the number", description: `Copy it by hand: ${value}` });
    }
  };
  if (!links.length) return null;
  return (
    <ul aria-label="Phones, emails and handles" data-contacts-list="" className="flex min-w-0 flex-col">
      {links.map((l) => {
        const Icon = ROUTE_ICONS[l.type];
        const handle = l.type === "social" ? handles.get(l.id) : null;
        const value = l.type === "social" ? `@${l.handle}` : l.value;
        const sub = l.bad ? badRouteWords({ status: "bad", bad_reason: l.bad_reason }) || l.badWords || "Marked bad"
          : l.type === "social" ? `${PLATFORM_WORDS[l.platform] || l.label}${l.followers ? ` · ${l.followers} followers` : ""}`
            : l.type === "phone" ? "Phone · copies for PressOne" : l.type === "email" ? "Email" : "Website";
        return (
          <li key={`${l.type}:${l.id}`} data-contact-row={l.type} className="grid min-h-9 min-w-0 grid-cols-[20px_minmax(0,1fr)_auto] items-center gap-2 border-t border-[var(--gray-100)] py-1.5 pl-[42px] pr-3">
            <span aria-hidden="true" className="grid h-5 w-5 place-items-center text-[var(--color-text-tertiary)]">{Icon ? <Icon className="h-3.5 w-3.5" /> : <span className="text-[10px] font-bold">{l.short}</span>}</span>
            <span className={`min-w-0 text-[13px] ${l.bad ? "text-[var(--color-error-700)]" : "text-[var(--color-text-primary)]"}`}>
              <span className={`break-words [overflow-wrap:anywhere] ${l.bad ? "line-through" : ""}`}>{value}</span>
              <small className={`block text-[11.5px] ${l.bad ? "" : "text-[var(--color-text-tertiary)]"}`}>{sub}</small>
              {/* Seth, 12 Dec: the followers count is edited inline on the card. */}
              {handle && (
                <label className="mt-1 flex items-center gap-1.5 text-[11.5px] text-[var(--color-text-tertiary)]">
                  <span>Followers</span>
                  <input type="text" inputMode="numeric" maxLength={9} defaultValue={handle.followers ?? ""} disabled={disabled}
                    aria-label={`Followers of ${handle.value}`} placeholder="e.g. 2400" data-followers=""
                    onBlur={(e) => { if (String(handle.followers ?? "") !== e.target.value.trim()) onFollowers(handle, e.target.value); }}
                    className={`${CONTROL_CLASS} !h-7 !min-h-0 w-24 !rounded-md !py-0 text-[12px] max-sm:!h-11`} />
                </label>
              )}
            </span>
            <span className="flex shrink-0 items-center gap-1">
              {l.type === "phone" ? (
                <button type="button" className={ACT} disabled={l.bad} onClick={() => copy(l.value)} aria-label={l.bad ? `${l.value}, ${sub}` : `Copy ${l.value}`}><Copy aria-hidden="true" className="h-3.5 w-3.5" />Copy</button>
              ) : l.type === "email" ? (
                <a className={ACT} href={l.href} aria-label={`Email ${l.value}`}><Mail aria-hidden="true" className="h-3.5 w-3.5" />Email</a>
              ) : (
                <a className={ACT} href={l.href} target="_blank" rel="noopener noreferrer" aria-label={`Open ${value} in a new tab`}><ExternalLink aria-hidden="true" className="h-3.5 w-3.5" />Open</a>
              )}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function PersonEdit({ record, disabled, onChanged }) {
  const { addToast } = useToast();
  const [value, setValue] = useState(record.person_known === false ? "" : record.name || "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const id = useId();
  const save = async () => {
    const ch = personChange(value);
    if (!ch || ch.error) { setError(ch?.error || "Type the person’s name."); return; }
    if (ch.changes.person === record.name && record.person_known !== false) return;
    setBusy(true); setError("");
    try { await setPerson(record.id, ch.changes); addToast({ variant: "success", title: `Saved ${ch.changes.person}` }); onChanged?.(); }
    catch (e) { setError(errorWords(e)); } finally { setBusy(false); }
  };
  return (
    <div className="flex min-w-0 flex-col gap-1 border-b border-[var(--gray-200)] px-3 py-2.5">
      <label htmlFor={id} className="text-[12px] font-semibold text-[var(--color-text-secondary)]">The person (the card’s name)</label>
      <div className="flex min-w-0 gap-2">
        <input id={id} type="text" maxLength={160} value={value} disabled={disabled || busy} placeholder="Who you talk to"
          onChange={(e) => { setValue(e.target.value); setError(""); }} onBlur={save} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); save(); } }}
          className={`${CONTROL_CLASS} h-9 min-w-0 flex-1 max-sm:h-11`} />
      </div>
      {error && <p role="alert" className="text-[12px] text-[var(--color-error-700)]">{error}</p>}
    </div>
  );
}

export function HostContacts({ record, rule = null, disabled = false, contacts, onFollowers, onSaveExtra, identifiersToSend, onOpenRecord, onOpenSide, onChanged }) {
  const [tab, setTab] = useState("host");
  const [editing, setEditing] = useState(false);
  const titleId = useId();
  const routes = quickLinks(record);
  const team = Array.isArray(contacts?.data?.team) ? contacts.data.team : [];
  const more = Number(contacts?.data?.more) || 0;
  const multi = (Number(contacts?.data?.brand_count) || 0) > 1;
  const host = contacts?.data?.host || {};
  const unknown = record.person_known === false;
  useEffect(() => {
    if (!editing) return undefined;
    const onKey = (e) => { if (e.key === "Escape" && !e.defaultPrevented) { e.preventDefault(); e.stopPropagation(); setEditing(false); } };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [editing]);
  const openCard = (id) => (typeof onOpenSide === "function" ? onOpenSide("host", id) : onOpenRecord?.(id));
  const tabs = [["host", "Host", routes.length], ["team", "Team", contacts?.data ? team.length + more : null]];
  return (
    <section aria-labelledby={titleId} data-record-section="contacts" data-host-contacts="" className={BOX}>
      <div className="flex min-h-9 min-w-0 items-center gap-2 px-3">
        <h3 id={titleId} className="text-[13.5px] font-semibold text-[var(--color-text-primary)]">Contacts</h3>
        <span className="rounded-full bg-[var(--gray-100)] px-1.5 text-[11px] font-semibold tabular-nums text-[var(--color-text-secondary)]">{contactsCountWords(contacts?.data, unknown)}</span>
        <span className="flex-1" />
        {editing ? (
          <span role="status" className="text-[11.5px] text-[var(--color-text-tertiary)]">Editing</span>
        ) : (
          <button type="button" disabled={disabled} onClick={() => setEditing(true)} data-contacts-edit-open=""
            data-help={disabled ? "You’re offline. Contacts can be changed once you’re back." : "Change the person, their numbers, emails and handles, and the contact rule."}
            className={`inline-flex h-7 items-center gap-1 rounded-lg px-2 text-[12.5px] font-semibold text-[var(--color-text-secondary)] hover:bg-[var(--gray-100)] disabled:opacity-50 max-sm:h-11 ${FOCUS}`}>
            <Pencil aria-hidden="true" className="h-3.5 w-3.5" />Edit
          </button>
        )}
      </div>
      {editing ? (
        <div data-contacts-edit="" className="flex min-w-0 flex-col border-t border-[var(--gray-200)]">
          <PersonEdit record={record} disabled={disabled} onChanged={onChanged} />
          <IdentifiersField compact value={record.identifiers} disabled={disabled} onOpenRecord={onOpenRecord}
            onChange={(list, options) => onSaveExtra(options?.allowShared ? { identifiers: identifiersToSend(list), allow_shared_identifier: true } : { identifiers: identifiersToSend(list) })} />
          <ContactRuleField compact record={record} disabled={disabled} onSave={onSaveExtra} />
          <div className="flex min-w-0 items-center justify-between gap-2 border-t border-[var(--gray-200)] bg-[var(--gray-50)] px-3 py-1.5">
            <span className="min-w-0 text-[11.5px] text-[var(--color-text-tertiary)]">Team comes from their brands on Mingla and is not edited here.</span>
            <button type="button" onClick={() => setEditing(false)} className={`h-8 shrink-0 rounded-lg border border-[var(--a-line,var(--gray-300))] px-3 text-[12.5px] font-semibold text-[var(--color-text-primary)] hover:bg-[var(--gray-100)] max-sm:h-11 ${FOCUS}`}>Done</button>
          </div>
        </div>
      ) : (
        <>
          <div role="tablist" aria-label="Contacts" className="flex min-w-0 gap-1 border-y border-[var(--gray-200)] bg-[var(--color-background-secondary)] p-1"
            onKeyDown={(e) => { if (e.key === "ArrowRight" || e.key === "ArrowLeft") { e.preventDefault(); setTab((t) => (t === "host" ? "team" : "host")); } }}>
            {tabs.map(([id, label, n]) => (
              <button key={id} type="button" role="tab" aria-selected={tab === id} aria-controls={`${titleId}-${id}`} data-contacts-tab={id} tabIndex={tab === id ? 0 : -1} onClick={() => setTab(id)}
                className={`inline-flex h-7 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-2 text-[12.5px] font-semibold transition-colors max-sm:h-11 ${tab === id ? "bg-[var(--color-background-primary)] text-[var(--color-text-primary)] shadow-[0_1px_2px_rgba(0,0,0,0.08)]" : "text-[var(--color-text-tertiary)] hover:text-[var(--color-text-primary)]"} ${FOCUS}`}>
                {label}{n !== null && <span className="rounded-full bg-[var(--gray-100)] px-1.5 text-[10.5px] font-semibold tabular-nums text-[var(--color-text-secondary)]">{n}</span>}
              </button>
            ))}
          </div>
          {tab === "host" ? (
            <div role="tabpanel" id={`${titleId}-host`} className="flex min-w-0 flex-col">
              <ul aria-label="Host" className="min-w-0">
                <li data-host-row="" className="grid min-h-[52px] min-w-0 grid-cols-[32px_minmax(0,1fr)_auto] items-center gap-2.5 px-3 py-2">
                  <span aria-hidden="true" className={`${DISC} h-8 w-8 text-[11.5px]`}>{initials(record.name, unknown)}</span>
                  <span className="min-w-0">
                    {unknown ? (
                      <>
                        <span className="block text-[13px] font-semibold text-[var(--color-text-primary)]">Person not known yet</span>
                        <span className="block text-[11.5px] text-[var(--color-text-tertiary)]">Add who you talk to before moving past Contacted</span>
                      </>
                    ) : (
                      <>
                        <span className="flex min-w-0 items-center gap-1.5">
                          <span className="truncate text-[13px] font-semibold text-[var(--color-text-primary)]" title={record.name}>{record.name}</span>
                          <span className="shrink-0 rounded-full bg-[var(--a-chip,var(--gray-100))] px-1.5 text-[10.5px] font-semibold text-[var(--a-chip-ink,var(--color-text-secondary))]">Host</span>
                        </span>
                        <span className="block truncate text-[11.5px] text-[var(--color-text-tertiary)]">{hostRoleLine(host, record)}</span>
                      </>
                    )}
                  </span>
                  <span className="flex shrink-0 items-center gap-1">
                    {rule && <span data-contact-rule="" className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${rule.variant === "error" ? "bg-[var(--color-error-50)] text-[var(--color-error-700)]" : "bg-[var(--a-stop-bg,var(--color-warning-50))] text-[var(--a-stop-ink,var(--color-warning-700))]"}`}>{rule.label}</span>}
                    {unknown && <AddPersonChip record={record} disabled={disabled} onChanged={onChanged} />}
                  </span>
                </li>
              </ul>
              <RouteRows record={record} disabled={disabled} onFollowers={onFollowers} />
              {!routes.length && (
                <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-t border-[var(--gray-100)] px-3 py-2 text-[12.5px] text-[var(--color-text-tertiary)]">
                  <span>No phone, email or handle yet.</span>
                  <button type="button" disabled={disabled} onClick={() => setEditing(true)} className={`h-8 rounded-lg border border-[var(--gray-200)] px-2.5 text-[12.5px] font-semibold text-[var(--color-text-primary)] hover:bg-[var(--gray-50)] disabled:opacity-50 max-sm:h-11 ${FOCUS}`}>Add details</button>
                </div>
              )}
            </div>
          ) : (
            <div role="tabpanel" id={`${titleId}-team`} className="flex min-w-0 flex-col">
              {contacts?.loading ? (
                <div role="status" className="p-2"><span className="sr-only">Loading the team…</span><div className="h-9 animate-pulse rounded-md bg-[var(--gray-100)]" /></div>
              ) : contacts?.error ? (
                <div className="flex flex-wrap items-center gap-2 px-3 py-2 text-[12.5px] text-[var(--color-error-700)]" role="alert">
                  <span>Couldn’t load the team. {loadErrorWords(contacts.error)}</span>
                  <button type="button" onClick={contacts.retry} className={`h-8 rounded-lg border border-[var(--gray-200)] px-2 text-[12.5px] font-semibold max-sm:h-11 ${FOCUS}`}>Try again</button>
                </div>
              ) : team.length === 0 ? (
                <p className="px-3 py-2.5 text-[12.5px] text-[var(--color-text-tertiary)]">Nobody else yet. People on their brands in Mingla show here.</p>
              ) : (
                <ul aria-label="Team" data-team-list="" className="flex max-h-56 min-w-0 flex-col divide-y divide-[var(--gray-100)] overflow-y-auto">
                  {team.map((m) => (
                    <li key={m.key} data-team-row={m.source} className="grid min-h-11 min-w-0 grid-cols-[28px_minmax(0,1fr)_auto] items-center gap-2.5 px-3 py-1.5">
                      <span aria-hidden="true" className={`${DISC} h-7 w-7 text-[10.5px]`}>{initials(m.name)}</span>
                      <span className="min-w-0">
                        <span className="block truncate text-[13px] font-semibold text-[var(--color-text-primary)]" title={m.name}>{m.name}</span>
                        <span className="block truncate text-[11.5px] text-[var(--color-text-tertiary)]">{teamLine(m, multi)}</span>
                      </span>
                      {m.card_id ? (
                        <button type="button" onClick={() => openCard(m.card_id)} aria-label={`Open ${m.name}’s card`} className={ACT}>Card</button>
                      ) : <span />}
                    </li>
                  ))}
                  {more > 0 && <li className="px-3 py-1.5 text-[11.5px] text-[var(--color-text-tertiary)]">Plus {more} more. Open a brand to see its whole team.</li>}
                </ul>
              )}
              <p className="border-t border-[var(--gray-100)] px-3 py-1.5 text-[11px] text-[var(--color-text-tertiary)]">From their brands on Mingla · name and role only</p>
            </div>
          )}
        </>
      )}
    </section>
  );
}
