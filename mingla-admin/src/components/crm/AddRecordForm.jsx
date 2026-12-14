import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Button } from "../ui/Button";
import { CONTROL_CLASS, Field, MISSING_CITY, MISSING_CITY_LABEL, Select } from "./fields";
import { IdentifiersField } from "./IdentifiersField";
import { MissingCityLayer } from "./MissingCityLayer";
import { OwnersField } from "./OwnersField";
import { addFormRuleNote, contactHit, contactRuleView, displayOwners, findDuplicates, identifiersToSend, nameKey, stageLabel } from "../../lib/crmModel";
import { personDuplicates } from "../../lib/personCardModel";
import { contactCheck, newRequestKey } from "../../services/crmService";
import { CalendarInput } from "@mingla/calendar-web";

/** How long after the last key press the contactable check is asked. */
const CONTACT_CHECK_MS = 400;

/**
 * The add form (shown in the drawer at ?card=new). Only the name is required;
 * a new record always starts in the pipeline's first stage. While the name is
 * typed, records already in the pipeline that look like it are shown with a
 * way to open them, and an exact match cannot be submitted. An email, a phone
 * number or a handle that another record holds is shown the same way, with
 * its contact rule; a person may add anyway.
 */
export function AddRecordForm({
  pipeline,
  def,
  config,
  records,
  defaults,
  disabled = false,
  canAddRegion = false,
  onRefreshRegions,
  onCreate,
  onOpenExisting,
  onCancel,
  // #4847 U9 (S27.10 to S27.12): Work's add form. The ICP is a row of one-tap
  // choices with + New ICP… (onNewIcp(label, reason) makes it and returns its
  // id), and the card needs its name plus one way to reach them.
  icpChips = false,
  onNewIcp = null,
  requireReach = false,
}) {
  const isHosts = pipeline === "hosts";
  const [newIcp, setNewIcp] = useState(null); // { label, reason, busy, error }
  // An ICP made here shows at once (the pipeline's list refreshes after the card is added).
  const [madeIcps, setMadeIcps] = useState([]);
  const singular = def.singular;
  const first = def.stages[0];
  const id = useId();
  const nameRef = useRef(null);
  const [values, setValues] = useState(() => ({
    name: "",
    icp: defaults?.icp || "",
    region_id: defaults?.regionId || "",
    owners: defaults?.me ? [defaults.me] : [],
    contact: "",
    channel: "",
    source: "",
    next_action: "",
    due_on: "",
    followers: "",
    agreement: "",
    rate: "",
    identifiers: [],
    business_name: "", // #4847 M29: hosts only
    unknown: false,     // #4847 M29: "contact not known yet" (cold outreach)
  }));
  // The record the contactable check says this looks like, and whether the
  // person chose to add anyway.
  const [hitFor, setHitFor] = useState({ key: "", hit: null });
  const [addAnyway, setAddAnyway] = useState(false);
  const [cityMissing, setCityMissing] = useState(false);
  const regionRef = useRef(null);
  const checkSeq = useRef(0);
  const [error, setError] = useState("");
  const [serverDuplicate, setServerDuplicate] = useState(null);
  const [busy, setBusy] = useState(false);
  // Same key for the same form contents: a second press, or a retry after a
  // dropped connection, cannot add the record twice.
  const keyRef = useRef(newRequestKey());

  const set = (key) => (e) => {
    const value = e?.target ? e.target.value : e;
    setValues((v) => ({ ...v, [key]: value }));
    keyRef.current = newRequestKey();
    if (error) setError("");
    if (key === "name") setServerDuplicate(null);
    if (key === "name" || key === "identifiers") setAddAnyway(false);
  };

  // Ask the server whether this looks like someone already in the pipeline,
  // a moment after the typing stops. The answer to an older question is
  // dropped; a failed check says nothing (the add itself checks again).
  const checkName = values.name.trim();
  const checkIdents = values.identifiers;
  // What is being asked about; "" when there is nothing to ask yet.
  const checkKey =
    disabled || (checkName.length < 3 && checkIdents.length === 0)
      ? ""
      : JSON.stringify([checkName.length >= 3 ? checkName : "", identifiersToSend(checkIdents)]);
  const hit = checkKey && hitFor.key === checkKey ? hitFor.hit : null;
  useEffect(() => {
    const mine = ++checkSeq.current;
    if (!checkKey) return undefined;
    const timer = setTimeout(() => {
      const candidate = {};
      if (checkName.length >= 3) candidate.name = checkName;
      if (checkIdents.length > 0) candidate.identifiers = identifiersToSend(checkIdents);
      contactCheck(pipeline, [candidate]).then(
        (answer) => {
          if (mine === checkSeq.current) setHitFor({ key: checkKey, hit: contactHit(answer?.results?.[0]) });
        },
        () => {
          if (mine === checkSeq.current) setHitFor({ key: checkKey, hit: null });
        }
      );
    }, CONTACT_CHECK_MS);
    return () => clearTimeout(timer);
    // checkKey is checkName and checkIdents as one value.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pipeline, checkKey]);

  const name = values.name.trim();
  const dupes = useMemo(
    () => {
      const found = name.length >= 3 ? findDuplicates(records, name) : { exact: null, similar: [] };
      // #4847 M29: on Hosts the same name at another business is another person's card.
      return isHosts ? personDuplicates(found, { name, business: values.business_name, unknown: values.unknown }, nameKey) : found;
    },
    [records, name, isHosts, values.business_name, values.unknown]
  );
  const exact = serverDuplicate || dupes.exact;
  const lookalikes = exact ? [exact] : dupes.similar;
  // Someone who holds the same email, phone or handle under another name.
  const shared = hit && hit.byIdentifier && !exact && !lookalikes.some((r) => r.id === hit.id) ? hit : null;
  const blockedByShared = !!shared && !addAnyway;
  // A contact rule on any record this one matches is always said, whichever
  // way it matched, and once: not again when the name warning already says it.
  const ruleNote = addFormRuleNote(hit, shared, lookalikes);
  const submitRef = useRef(null);
  useEffect(() => {
    if (addAnyway) submitRef.current?.focus();
  }, [addAnyway]);

  const submit = async (e) => {
    e.preventDefault();
    if (busy || disabled) return;
    if (!name) {
      setError("Add a name first.");
      nameRef.current?.focus();
      return;
    }
    if (requireReach && values.identifiers.length === 0) {
      setError("Add one way to reach them: a phone number, an email or a handle.");
      return;
    }
    if (exact) {
      nameRef.current?.focus();
      return;
    }
    if (blockedByShared) {
      setError(`${shared.line}. Open it, or choose Add anyway.`);
      return;
    }
    const followers = values.followers.trim();
    if (!isHosts && followers !== "" && !/^\d{1,9}$/.test(followers)) {
      setError("Followers must be a whole number, 0 or more.");
      return;
    }
    const fields = { name, owners: values.owners };
    if (values.identifiers.length > 0) fields.identifiers = identifiersToSend(values.identifiers);
    if (addAnyway) fields.allow_shared_identifier = true;
    // #4847 M29: a host card is a person. The name is the person (contact follows it); a business typed here is
    // their business. "Contact not known yet" makes a card titled by the business.
    if (isHosts) {
      if (values.unknown) fields.person_known = false;
      else {
        fields.contact = name;
        if (values.business_name.trim()) fields.business_name = values.business_name.trim();
      }
    }
    for (const key of ["icp", "region_id", ...(isHosts ? [] : ["contact"]), "channel", "source", "next_action", "due_on"]) {
      const v = String(values[key] || "").trim();
      if (v) fields[key] = v;
    }
    if (!isHosts) {
      if (followers !== "") fields.followers = Number(followers);
      if (values.agreement) fields.agreement = values.agreement;
      if (values.rate.trim()) fields.rate = values.rate.trim();
    }
    setError("");
    setBusy(true);
    const result = await onCreate(fields, keyRef.current);
    setBusy(false);
    if (result?.duplicate && result.reason === "identifier") {
      // Someone else holds one of these details: shown like the check's answer.
      setHitFor({
        key: checkKey,
        hit: {
          id: result.duplicate.id,
          name: result.duplicate.name,
          byIdentifier: true,
          line: `Looks like ${result.duplicate.name} (same contact detail)`,
          rule: (() => {
            const rule = contactRuleView(result.duplicate);
            return rule ? `${rule.label}${rule.reason ? `: ${rule.reason}` : ""}` : "";
          })(),
          others: 0,
        },
      });
      setAddAnyway(false);
    } else if (result?.duplicate) {
      setServerDuplicate(result.duplicate);
      nameRef.current?.focus();
    } else if (result?.message) {
      // The form keeps everything that was typed.
      setError(result.message);
    }
  };

  const opt = (list) => (list || []).map((o) => ({ value: o.id, label: o.label }));
  const regionOptions = (config.regions || []).map((r) => ({
    value: r.id,
    label: r.is_live ? r.name : `${r.name} (not live yet)`,
  }));
  regionOptions.push({ value: MISSING_CITY, label: MISSING_CITY_LABEL });

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field
          label={isHosts ? (values.unknown ? "Business name" : "Their name") : "Name"}
          htmlFor={`${id}-name`}
          full
          error={error === "Add a name first." ? error : ""}
        >
          <input
            id={`${id}-name`}
            ref={nameRef}
            type="text"
            autoFocus
            required
            maxLength={160}
            value={values.name}
            disabled={disabled || busy}
            onChange={set("name")}
            aria-describedby={lookalikes.length ? `${id}-dupes` : undefined}
            placeholder={isHosts ? (values.unknown ? "Venue or organizer name" : "The person you talk to") : "@handle"}
            className={CONTROL_CLASS}
          />
          {lookalikes.length > 0 && (
            <div
              id={`${id}-dupes`}
              role="status"
              className="mt-2 flex flex-col gap-2 rounded-lg border border-[var(--color-warning-500)] bg-[var(--color-warning-50)] p-2.5 text-sm text-[var(--color-warning-700)]"
            >
              {exact && <p className="font-semibold">That name is already in {def.label}. Open it instead.</p>}
              {lookalikes.map((r) => (
                <div key={r.id} className="flex flex-wrap items-center justify-between gap-2">
                  <span className="min-w-0 break-words">
                    Already in the pipeline: <b>{r.name}</b> ({stageLabel(def, r.stage)},{" "}
                    {displayOwners(r, config.team)}).
                    {contactRuleView(r) && (
                      <>
                        {" "}
                        <b>{r.name}</b> is marked {contactRuleView(r).label}
                        {contactRuleView(r).reason ? `: ${contactRuleView(r).reason}` : ""}.
                      </>
                    )}
                  </span>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    className="max-sm:h-11"
                    onClick={() => onOpenExisting(r.id)}
                  >
                    Open it
                  </Button>
                </div>
              ))}
            </div>
          )}
        </Field>
        {icpChips ? (
          <div className="flex flex-col gap-1.5 sm:col-span-2" role="group" aria-labelledby={`${id}-icp-label`} data-icp-chips="">
            <span id={`${id}-icp-label`} className="text-[13px] font-semibold text-[var(--a-ink)]">ICP <span className="font-normal text-[var(--a-text2)]">(you can leave it blank: the card arrives with Pick an ICP)</span></span>
            <span className="flex flex-wrap gap-1.5">
              {[...(def.icps || []), ...madeIcps.filter((m) => !(def.icps || []).some((i) => i.id === m.id))].filter((i) => !i.retired).map((i) => (
                <button key={i.id} type="button" data-icp-chip={i.id} aria-pressed={values.icp === i.id} disabled={disabled || busy}
                  onClick={() => set("icp")({ target: { value: values.icp === i.id ? "" : i.id } })}
                  className={`inline-flex min-h-11 items-center whitespace-nowrap rounded-full border-[1.5px] px-3 text-[13px] font-semibold ${values.icp === i.id ? "border-[var(--a-ink)] bg-[var(--a-ink)] text-[var(--a-panel)]" : "border-[var(--a-rule)] text-[var(--a-ink)]"}`}>{i.label}</button>
              ))}
              {onNewIcp && !newIcp && (
                <button type="button" data-new-icp="" disabled={disabled || busy} onClick={() => setNewIcp({ label: "", reason: "", busy: false, error: "" })}
                  className="inline-flex min-h-11 items-center whitespace-nowrap rounded-full border-[1.5px] border-dashed border-[var(--a-rule)] px-3 text-[13px] font-semibold text-[var(--a-ink)]">+ New ICP…</button>
              )}
            </span>
            {newIcp && (
              <span className="flex flex-wrap items-end gap-2 rounded-lg border border-[var(--a-line)] p-2">
                <label className="flex flex-col gap-1 text-[12.5px] font-semibold">New ICP
                  <input data-new-icp-label="" value={newIcp.label} maxLength={60} onChange={(e) => setNewIcp({ ...newIcp, label: e.target.value })} className={CONTROL_CLASS} placeholder="For example Supper clubs" />
                </label>
                <label className="flex flex-col gap-1 text-[12.5px] font-semibold">Why
                  <input data-new-icp-reason="" value={newIcp.reason} maxLength={300} onChange={(e) => setNewIcp({ ...newIcp, reason: e.target.value })} className={CONTROL_CLASS} placeholder="Kept in History" />
                </label>
                <Button type="button" size="sm" className="min-h-11" loading={newIcp.busy} disabled={!newIcp.label.trim() || !newIcp.reason.trim()}
                  onClick={async () => {
                    setNewIcp({ ...newIcp, busy: true, error: "" });
                    const made = await onNewIcp(newIcp.label.trim(), newIcp.reason.trim());
                    if (made?.id) { setMadeIcps((list) => [...list, { id: made.id, label: made.label || newIcp.label.trim() }]); set("icp")({ target: { value: made.id } }); setNewIcp(null); }
                    else setNewIcp({ ...newIcp, busy: false, error: made?.message || "That ICP wasn’t added." });
                  }}>Add ICP</Button>
                <Button type="button" variant="ghost" size="sm" className="min-h-11" onClick={() => setNewIcp(null)}>Cancel</Button>
                {newIcp.error && <span role="alert" className="w-full text-[13px] text-[var(--color-error-700)]">{newIcp.error}</span>}
              </span>
            )}
          </div>
        ) : (
          <Field label="ICP" htmlFor={`${id}-icp`}>
            <Select id={`${id}-icp`} value={values.icp} disabled={disabled || busy} placeholder="Pick later" options={opt(def.icps)} onChange={set("icp")} />
          </Field>
        )}
        <Field label="Region" htmlFor={`${id}-region`}>
          <Select
            id={`${id}-region`}
            ref={regionRef}
            value={values.region_id}
            disabled={disabled || busy}
            placeholder="Pick later"
            options={regionOptions}
            onChange={(e) => {
              if (e.target.value === MISSING_CITY) setCityMissing(true);
              else set("region_id")(e);
            }}
          />
        </Field>
        {cityMissing && (
          <MissingCityLayer
            canAddRegion={canAddRegion}
            onRefresh={onRefreshRegions}
            onClose={() => {
              setCityMissing(false);
              regionRef.current?.focus();
            }}
          />
        )}
        <OwnersField
          labelId={`${id}-owners`}
          team={config.team}
          value={values.owners}
          disabled={disabled || busy}
          onChange={set("owners")}
        />
        {isHosts ? (
          <div className="flex flex-col gap-2 sm:col-span-2" data-add-person-business="">
            {!values.unknown && (
              <Field label="Business" htmlFor={`${id}-business`} full helper="Their venue, brand or business. A brand or place you link later shows instead.">
                <input id={`${id}-business`} type="text" maxLength={160} value={values.business_name} disabled={disabled || busy} onChange={set("business_name")} placeholder="For example Lantern Rooftop Lounge" className={CONTROL_CLASS} />
              </Field>
            )}
            <label className="flex min-h-11 items-center gap-2 text-[13px] text-[var(--color-text-secondary)]">
              <input type="checkbox" data-add-unknown="" checked={values.unknown} disabled={disabled || busy} onChange={(e) => set("unknown")(e.target.checked)} className="h-4 w-4" />
              Contact not known yet (cold outreach): name the business now, add the person later
            </label>
          </div>
        ) : (
          <Field label="Handle and reach" htmlFor={`${id}-contact`} full>
            <input id={`${id}-contact`} type="text" maxLength={300} value={values.contact} disabled={disabled || busy} onChange={set("contact")} placeholder="Who to talk to" className={CONTROL_CLASS} />
          </Field>
        )}
        <IdentifiersField
          value={values.identifiers}
          disabled={disabled || busy}
          onChange={(list) => {
            set("identifiers")(list);
            return { ok: true };
          }}
        />
        {ruleNote && (
          <div
            role="status"
            className="flex min-w-0 flex-col gap-2 rounded-lg border border-[var(--color-warning-500)] bg-[var(--color-warning-50)] p-2.5 text-sm text-[var(--color-warning-700)] sm:col-span-2"
          >
            <p className="min-w-0 break-words">
              <b>{ruleNote.name}</b> is marked {ruleNote.rule}.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" variant="secondary" size="sm" className="max-sm:h-11" onClick={() => onOpenExisting(ruleNote.id)}>
                Open it
              </Button>
            </div>
          </div>
        )}
        {shared && (
          <div
            role="status"
            className="flex min-w-0 flex-col gap-2 rounded-lg border border-[var(--color-warning-500)] bg-[var(--color-warning-50)] p-2.5 text-sm text-[var(--color-warning-700)] sm:col-span-2"
          >
            <p className="min-w-0 break-words">
              <b>{shared.line}</b>
              {shared.rule ? `. Marked ${shared.rule}.` : "."}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" variant="secondary" size="sm" className="max-sm:h-11" onClick={() => onOpenExisting(shared.id)}>
                Open it
              </Button>
              {addAnyway ? (
                <span className="text-xs">You chose to add anyway. Press Add {singular}.</span>
              ) : (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="max-sm:h-11"
                  onClick={() => {
                    setAddAnyway(true);
                    setError("");
                  }}
                >
                  Add anyway
                </Button>
              )}
            </div>
          </div>
        )}
        <Field label="Channel" htmlFor={`${id}-channel`}>
          <Select id={`${id}-channel`} value={values.channel} disabled={disabled || busy} placeholder="Pick later" options={opt(config.channels)} onChange={set("channel")} />
        </Field>
        <Field label="Source" htmlFor={`${id}-source`}>
          <Select id={`${id}-source`} value={values.source} disabled={disabled || busy} placeholder="Pick later" options={opt(config.sources)} onChange={set("source")} />
        </Field>
        <Field label="Next action" htmlFor={`${id}-next`}>
          <input id={`${id}-next`} type="text" maxLength={200} value={values.next_action} disabled={disabled || busy} onChange={set("next_action")} placeholder="What happens next" className={CONTROL_CLASS} />
        </Field>
        <Field label="Due" htmlFor={`${id}-due`}>
          <CalendarInput id={`${id}-due`} mode="date" value={values.due_on} disabled={disabled || busy} onChange={set("due_on")} className={CONTROL_CLASS} />
        </Field>
        {!isHosts && (
          <>
            <Field label="Followers" htmlFor={`${id}-followers`}>
              <input id={`${id}-followers`} type="text" inputMode="numeric" maxLength={9} value={values.followers} disabled={disabled || busy} onChange={set("followers")} placeholder="For example 12000" className={CONTROL_CLASS} />
            </Field>
            <Field label="Agreement" htmlFor={`${id}-agreement`}>
              <Select id={`${id}-agreement`} value={values.agreement} disabled={disabled || busy} placeholder="Pick later" options={opt(config.agreements)} onChange={set("agreement")} />
            </Field>
            <Field label="Rate" htmlFor={`${id}-rate`} full>
              <input id={`${id}-rate`} type="text" maxLength={120} value={values.rate} disabled={disabled || busy} onChange={set("rate")} placeholder="What they charge, in their words" className={CONTROL_CLASS} />
            </Field>
          </>
        )}
      </div>
      {error && error !== "Add a name first." && (
        <p role="alert" className="text-sm text-[var(--color-error-700)]">
          {error}
        </p>
      )}
      {disabled && (
        <p className="text-sm text-[var(--color-warning-700)]">
          You&apos;re offline. What you typed is kept here; add it once you&apos;re back.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button ref={submitRef} type="submit" loading={busy} disabled={disabled || !!exact}>
          Add {singular}
        </Button>
        <Button type="button" variant="ghost" onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
      </div>
      <p className="text-xs text-[var(--color-text-tertiary)]">
        {requireReach ? `The name and one way to reach them are required. It starts in ${first.label}.` : `Only the name is required. It starts in ${first.label}.`}
      </p>
    </form>
  );
}
