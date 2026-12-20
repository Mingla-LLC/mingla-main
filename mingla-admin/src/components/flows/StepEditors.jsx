// #4847 S4 — the six step editors of the Build tab: About you, Questions,
// Route, Booking, Page and Hand-off. Each edits one step of the draft through
// `onPatch(patch)`; the builder saves the draft and the server's checks
// (flows_definition_problems) come back as `problems` for this step.
//
// What is fixed on purpose: the score is never shown to the visitor (a locked
// toggle, off); Route's Otherwise is last and cannot be deleted; a Route cannot
// move a card's stage; a Booking uses a shared calendar, not its own.
import { ArrowDown, ArrowUp, Lock, Plus, Trash2 } from "lucide-react";
import { Button } from "../ui/Button";
import { Input, Select } from "../ui/Input";
import { LimitedText, Panel, ToggleRow } from "../forms/formsUi";
import {
  CARD_CHOICES, defaultCard, detailKeys, toggleDetailField, movedFormFields, CONDITION_KINDS, HANDOFF_TARGETS, ROUTE_ACTIONS, addAction, addPath, movePath, patchPath, removePath, routePaths, stepLabel,
} from "../../lib/flowsModel";

const FIELD_CHOICES = [
  { key: "name", label: "Name" }, { key: "whatsapp", label: "WhatsApp number" }, { key: "email", label: "Email" },
  { key: "city", label: "City" }, { key: "business", label: "Brand or business" }, { key: "social", label: "Instagram or TikTok" },
];

function StepProblems({ problems }) {
  if (!problems?.length) return null;
  return (
    <ul role="alert" data-step-problems="" className="grid gap-1 rounded-xl bg-[var(--a-stop-bg)] px-3 py-2 text-sm text-[var(--a-stop-ink)]">
      {problems.map((p, i) => <li key={`${p.code}-${i}`}>{p.words}</li>)}
    </ul>
  );
}

function Locked({ children }) {
  return <p className="flex items-center gap-1.5 text-[12.5px] text-[var(--a-text2)]"><Lock aria-hidden="true" className="h-3.5 w-3.5" />{children}</p>;
}

export function DetailsEditor({ step, onPatch, canEdit, audience }) {
  const moved = movedFormFields(step);
  const fields = detailKeys(step.fields);
  // #4847 S9: one shape, objects { key, required }, whichever way the step was saved before.
  const toggle = (key) => onPatch({ fields: toggleDetailField(step.fields, key) });
  if (moved) {
    return (
      <div className="grid gap-4" data-step-editor="details" data-moved-form-fields="">
        <Panel title="About you: the form's own fields">
          <p className="mb-3 text-sm text-[var(--color-text-secondary)]">This flow was a form. It asks the same fields, in the same order and words, so nothing changes for visitors.</p>
          <ol className="grid gap-1 text-sm">
            {moved.map((f, i) => (
              <li key={f.key} className="flex min-h-9 flex-wrap items-center gap-2 border-b border-[var(--a-line)] py-1 last:border-0">
                <span className="tabular-nums text-[var(--a-text2)]">{i + 1}.</span>
                <span className="min-w-0 break-words font-medium">{f.label}</span>
                <span className="text-xs text-[var(--a-text2)]">{f.required ? "Required" : "Optional"}</span>
              </li>
            ))}
          </ol>
        </Panel>
      </div>
    );
  }
  return (
    <div className="grid gap-4" data-step-editor="details">
      <Panel title="About you">
        <p className="mb-3 text-sm text-[var(--color-text-secondary)]">Asked first, so a person who leaves partway still leaves a way to reach them.</p>
        <fieldset className="grid gap-2" disabled={!canEdit}>
          <legend className="mb-1 text-[12.5px] font-semibold text-[var(--a-text2)]">Fields</legend>
          {FIELD_CHOICES.map((f) => (
            <label key={f.key} className="flex min-h-11 items-center gap-2 text-sm">
              <input type="checkbox" checked={fields.includes(f.key)} onChange={() => toggle(f.key)} disabled={!canEdit || (["whatsapp", "email"].includes(f.key) && fields.filter((k) => ["whatsapp", "email"].includes(k)).length === 1 && fields.includes(f.key))} />
              {f.label}
            </label>
          ))}
        </fieldset>
        <p className="mt-2 text-[12.5px] text-[var(--a-text2)]">At least one of WhatsApp or email stays on.</p>
      </Panel>
      <Panel title="How it behaves">
        <div className="grid gap-1">
          <ToggleRow title="Contact first" hint="WhatsApp and email come before any question." checked={step.contact_first !== false} onChange={(v) => onPatch({ contact_first: v })} disabled={!canEdit} />
          <ToggleRow title="Prefill from a link" hint="A person who arrives from an outreach link sees their details masked, with Not you?" checked={step.prefill !== false} onChange={(v) => onPatch({ prefill: v })} disabled={!canEdit} />
          <ToggleRow title="Save as they type" hint="Keeps what they have given if they leave. They show under Unfinished." checked={step.save_as_you_type !== false} onChange={(v) => onPatch({ save_as_you_type: v })} disabled={!canEdit} />
        </div>
      </Panel>
      {/* #4847 M60: the only card setting. The old "Make or match a card" switch was read by nothing (a dead tap). */}
      <Panel title="Cards">
        <Select label="Cards" value={audience === "local" ? "none" : (step.card || defaultCard(audience))} disabled={!canEdit || audience === "local"}
          data-cards-select="" onChange={(e) => onPatch({ card: e.target.value, make_or_match_card: undefined })} options={CARD_CHOICES}
          helper="Cards are made only when the lead is fully graded. Links by WhatsApp, email or handle first. Never by name." />
      </Panel>
      <Panel title="Lead label">
        <Select label="Label on the lead" value={step.lead_label || ""} disabled={!canEdit} onChange={(e) => onPatch({ lead_label: e.target.value || null })}
          options={[{ value: "", label: audience && audience !== "none" ? `The flow's audience (${audience})` : "Pick an audience for the flow first" }, { value: "host", label: "Host lead" }, { value: "creator", label: "Creator lead" }, { value: "local", label: "Local lead" }]} />
      </Panel>
    </div>
  );
}

export function QuestionsEditor({ step, onPatch, canEdit, questionSets, openSide }) {
  const picked = questionSets.find((q) => q.id === step.question_set_id);
  return (
    <div className="grid gap-4" data-step-editor="questions">
      <Panel title="Question set" action={<Button size="sm" variant="secondary" onClick={() => openSide("flowpanel", "host-types")}>Host types</Button>}>
        <Select label="Shared question set" value={step.question_set_id || ""} disabled={!canEdit}
          onChange={(e) => {
            const q = questionSets.find((x) => x.id === e.target.value);
            onPatch({ question_set_id: q?.id ?? null, question_set_version: q?.version ?? null, mode: q ? "graded" : step.mode });
          }}
          options={[{ value: "", label: "Pick a question set" }, ...questionSets.map((q) => ({ value: q.id, label: `${q.name} (v${q.version})` }))]} />
        {picked ? (
          <p className="mt-2 text-sm text-[var(--color-text-secondary)]" data-used-by="">
            {picked.cards} {picked.cards === 1 ? "card is" : "cards are"} graded by it. Editing it changes this for every flow that uses it.
          </p>
        ) : <p className="mt-2 text-sm text-[var(--color-text-tertiary)]">Questions are graded by a shared set, so a call and a form grade the same way.</p>}
        <div className="mt-3 flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" disabled={!picked} title={picked ? undefined : "Pick a question set first"} onClick={() => openSide("qset", picked.rubricId)}>Edit questions, cut-offs and rules</Button>
        </div>
      </Panel>
      <Panel title="What the visitor sees">
        <div className="grid gap-1">
          <ToggleRow title="One question per screen" hint="Easier on a phone." checked={step.one_per_screen !== false} onChange={(v) => onPatch({ one_per_screen: v })} disabled={!canEdit} />
          <div className="flex min-h-11 items-center justify-between gap-3 py-2">
            <div><p className="text-sm font-semibold text-[var(--color-text-primary)]">Show the score to the visitor</p><Locked>Locked off. The grade and score stay with the team.</Locked></div>
            <span aria-label="Off, locked" className="rounded-full bg-[var(--a-soft)] px-2.5 py-1 text-xs font-semibold text-[var(--a-text2)]">Off</span>
          </div>
        </div>
      </Panel>
    </div>
  );
}

function ConditionRow({ cond, onChange, onRemove, canEdit }) {
  const kind = CONDITION_KINDS.find((k) => k.kind === cond.kind) || CONDITION_KINDS[0];
  const value = Array.isArray(cond.in) ? cond.in.join(", ") : "";
  return (
    <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_auto]" data-condition="">
      <Select aria-label="Condition" value={cond.kind} disabled={!canEdit} onChange={(e) => onChange({ kind: e.target.value, in: [] })} options={CONDITION_KINDS.map((k) => ({ value: k.kind, label: k.label }))} />
      {kind.options ? (
        <Select aria-label="Value" value={cond.in?.[0] || ""} disabled={!canEdit} onChange={(e) => onChange({ ...cond, in: e.target.value ? [e.target.value] : [] })} options={[{ value: "", label: "Pick one" }, ...kind.options.map((o) => ({ value: o, label: o }))]} />
      ) : (
        <Input aria-label="Value" value={value} disabled={!canEdit} placeholder="One or more, separated by commas" onChange={(e) => onChange({ ...cond, in: e.target.value.split(",").map((x) => x.trim()).filter(Boolean) })} />
      )}
      <Button variant="ghost" size="sm" icon={Trash2} aria-label="Remove condition" disabled={!canEdit} onClick={onRemove} />
    </div>
  );
}

export function RouteEditor({ step, draft, onStep, canEdit }) {
  const paths = routePaths(step);
  const later = (draft.steps || []).slice((draft.steps || []).findIndex((s) => s.id === step.id) + 1);
  const nextOptions = [{ value: "", label: "Pick where they go" }, ...later.map((s) => ({ value: s.id, label: `${stepLabel(s)} (${s.id})` }))];
  return (
    <div className="grid gap-4" data-step-editor="route">
      <p className="text-sm text-[var(--color-text-secondary)]">People take the first path that matches. Otherwise catches everyone else, and is always last.</p>
      {paths.map((p, i) => (
        <Panel key={p.id} data-route-path={p.id} title={p.otherwise ? "Otherwise" : `Path ${i + 1}`}
          action={p.otherwise ? <span className="text-xs text-[var(--a-text2)]">Always last</span> : (
            <span className="flex gap-1">
              <Button variant="ghost" size="sm" icon={ArrowUp} aria-label={`Move path ${i + 1} up`} disabled={!canEdit || i === 0} onClick={() => onStep(movePath(step, p.id, -1))} />
              <Button variant="ghost" size="sm" icon={ArrowDown} aria-label={`Move path ${i + 1} down`} disabled={!canEdit || i >= paths.length - 2} onClick={() => onStep(movePath(step, p.id, 1))} />
              <Button variant="ghost" size="sm" icon={Trash2} aria-label={`Remove path ${i + 1}`} disabled={!canEdit} onClick={() => onStep(removePath(step, p.id))} />
            </span>
          )}>
          <div className="grid gap-3">
            {!p.otherwise && (
              <div className="grid gap-2">
                {(p.conditions || []).map((c, ci) => (
                  <ConditionRow key={ci} cond={c} canEdit={canEdit}
                    onChange={(next) => onStep(patchPath(step, p.id, { conditions: p.conditions.map((x, xi) => (xi === ci ? next : x)) }))}
                    onRemove={() => onStep(patchPath(step, p.id, { conditions: p.conditions.filter((_, xi) => xi !== ci) }))} />
                ))}
                <div><Button size="sm" variant="secondary" icon={Plus} disabled={!canEdit} onClick={() => onStep(patchPath(step, p.id, { conditions: [...(p.conditions || []), { kind: "grade", in: [] }] }))}>Add a condition</Button></div>
              </div>
            )}
            <Select label="Then they go to" value={p.next || ""} disabled={!canEdit} onChange={(e) => onStep(patchPath(step, p.id, { next: e.target.value || null }))} options={nextOptions} />
            <div>
              <p className="mb-1 text-[12.5px] font-semibold text-[var(--a-text2)]">Flow-only actions</p>
              <div className="flex flex-wrap gap-2">
                {ROUTE_ACTIONS.map((a) => {
                  const on = (p.actions || []).some((x) => x.kind === a.kind);
                  return <button key={a.kind} type="button" aria-pressed={on} disabled={!canEdit} onClick={() => onStep(on ? patchPath(step, p.id, { actions: p.actions.filter((x) => x.kind !== a.kind) }) : addAction(step, p.id, a.kind))}
                    className={`min-h-9 rounded-full border-[1.5px] px-3 text-[12.5px] font-semibold disabled:opacity-60 ${on ? "border-[var(--a-text)] bg-[var(--a-text)] text-[var(--a-panel)]" : "border-[var(--a-line)] text-[var(--a-text2)]"}`}>{a.label}</button>;
                })}
              </div>
              <p className="mt-1 text-[12.5px] text-[var(--a-text2)]">A Route cannot move a card's stage. The card's own rules do that.</p>
            </div>
          </div>
        </Panel>
      ))}
      <div><Button icon={Plus} variant="secondary" disabled={!canEdit} onClick={() => onStep(addPath(step))}>Add a path</Button></div>
    </div>
  );
}

/** canCalendars: #4820 canOpenCalendars (owners and admins); without it there is no Calendars button. */
export function BookingEditor({ step, onPatch, canEdit, calendars, openSide, canCalendars = false }) {
  const carry = step.carry_over || {};
  const set = (k, v) => onPatch({ carry_over: { ...carry, [k]: v } });
  return (
    <div className="grid gap-4" data-step-editor="booking">
      <Panel title="Calendar" action={canCalendars ? <Button size="sm" variant="secondary" onClick={() => openSide("flowpanel", "calendars")}>Calendars</Button> : null}>
        <Select label="Shared calendar" value={step.calendar_key || ""} disabled={!canEdit} onChange={(e) => onPatch({ calendar_key: e.target.value || null })}
          options={[{ value: "", label: "Pick a calendar" }, ...calendars.map((c) => ({ value: c.key, label: `${c.name}${c.duration_minutes ? ` · ${c.duration_minutes} min` : ""}` }))]} />
        <p className="mt-2 text-sm text-[var(--color-text-secondary)]">One calendar per audience, shared by every flow that books it, so two flows never double-book a person.</p>
      </Panel>
      <Panel title="Carried over to the booking">
        <div className="grid gap-1">
          <ToggleRow title="Name and WhatsApp" hint="Nobody types them twice." checked={carry.name !== false && carry.phone !== false} onChange={(v) => onPatch({ carry_over: { ...carry, name: v, phone: v } })} disabled={!canEdit} />
          <ToggleRow title="Email" checked={carry.email !== false} onChange={(v) => set("email", v)} disabled={!canEdit} />
          <ToggleRow title="Their answers" hint="The person taking the call sees them." checked={carry.answers !== false} onChange={(v) => set("answers", v)} disabled={!canEdit} />
        </div>
      </Panel>
      <Panel title="After they book">
        <div className="grid gap-3">
          <Input label="Video to show after booking (a link)" value={step.after_video || ""} disabled={!canEdit} placeholder="https://" onChange={(e) => onPatch({ after_video: e.target.value || undefined })} />
          <Input label="Set-up link (Mingla Host)" value={step.setup_link || ""} disabled={!canEdit} placeholder="https://" onChange={(e) => onPatch({ setup_link: e.target.value || undefined })} />
        </div>
      </Panel>
    </div>
  );
}

export function PageEditor({ step, onPatch, canEdit }) {
  const blocks = step.blocks || [];
  const hasButton = blocks.some((b) => b.type === "button");
  const setBlock = (i, patch) => onPatch({ blocks: blocks.map((b, bi) => (bi === i ? { ...b, ...patch } : b)) });
  const addBlock = (type) => onPatch({ blocks: [...blocks, type === "button" ? { type, label: "", to: { handoff: "host_web" } } : type === "list" ? { type, items: [""] } : { type, text: "" }] });
  return (
    <div className="grid gap-4" data-step-editor="page">
      <Panel title="Page">
        <div className="grid gap-3">
          {blocks.map((b, i) => (
            <div key={i} className="grid gap-2 rounded-xl border border-[var(--a-line)] p-3" data-block={b.type}>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12.5px] font-semibold uppercase tracking-wide text-[var(--a-text2)]">{b.type}</span>
                <Button variant="ghost" size="sm" icon={Trash2} aria-label={`Remove ${b.type}`} disabled={!canEdit || blocks.length <= 1} onClick={() => onPatch({ blocks: blocks.filter((_, bi) => bi !== i) })} />
              </div>
              {b.type === "list" ? (
                <LimitedText label="Items (one per line)" multiline value={(b.items || []).join("\n")} limit={600} disabled={!canEdit} onChange={(v) => setBlock(i, { items: v.split("\n") })} />
              ) : b.type === "button" ? (
                <>
                  <LimitedText label="Button words" value={b.label || ""} limit={32} disabled={!canEdit} onChange={(v) => setBlock(i, { label: v })} />
                  <Select label="Where it goes" value={b.to?.handoff || (b.to?.url ? "link" : "")} disabled={!canEdit}
                    onChange={(e) => setBlock(i, { to: e.target.value === "link" ? { url: b.to?.url || "" } : { handoff: e.target.value } })}
                    options={HANDOFF_TARGETS.map((t) => ({ value: t.value, label: t.label }))} />
                  {b.to?.url !== undefined && <Input label="Link" value={b.to.url} disabled={!canEdit} placeholder="https://" onChange={(e) => setBlock(i, { to: { url: e.target.value } })} />}
                </>
              ) : b.type === "video" ? (
                <Input label="Video link" value={b.url || ""} disabled={!canEdit} placeholder="https://" onChange={(e) => setBlock(i, { url: e.target.value })} />
              ) : (
                <LimitedText label={b.type === "heading" ? "Heading" : "Text"} value={b.text || ""} limit={b.type === "heading" ? 90 : 400} multiline={b.type === "text"} disabled={!canEdit} onChange={(v) => setBlock(i, { text: v })} />
              )}
            </div>
          ))}
          <div className="flex flex-wrap gap-2">
            {["heading", "text", "video", "list"].map((t) => <Button key={t} size="sm" variant="secondary" icon={Plus} disabled={!canEdit || blocks.length >= 12} onClick={() => addBlock(t)}>{t[0].toUpperCase() + t.slice(1)}</Button>)}
            <Button size="sm" variant="secondary" icon={Plus} disabled={!canEdit || hasButton} title={hasButton ? "A page has one button" : undefined} onClick={() => addBlock("button")}>Button</Button>
          </div>
          <p className="text-[12.5px] text-[var(--a-text2)]">A page has one button.</p>
        </div>
      </Panel>
    </div>
  );
}

export function HandoffEditor({ step, onPatch, canEdit }) {
  return (
    <div className="grid gap-4" data-step-editor="handoff">
      <Panel title="Hand-off">
        <Select label="Send them to" value={step.target || "host_web"} disabled={!canEdit} onChange={(e) => onPatch({ target: e.target.value })} options={HANDOFF_TARGETS.map((t) => ({ value: t.value, label: t.label }))} />
        <p className="mt-2 text-sm text-[var(--color-text-secondary)]">Their name, brand and host type go with them, so they do not start from nothing. Mingla Host on the web comes first; the phone route follows in a store build.</p>
        {step.target === "link" && <div className="mt-3"><Input label="Link" value={step.url || ""} disabled={!canEdit} placeholder="https://" onChange={(e) => onPatch({ url: e.target.value })} /></div>}
      </Panel>
    </div>
  );
}

/** The editor for the step that is open. */
export function StepEditor({ step, draft, audience, onPatch, onStep, canEdit, choices, openSide, canCalendars = false, problems }) {
  if (!step) return null;
  return (
    <div className="grid gap-4" data-step-editor-wrap={step.type}>
      <StepProblems problems={problems} />
      {step.type === "details" && <DetailsEditor step={step} onPatch={onPatch} canEdit={canEdit} audience={audience} />}
      {step.type === "questions" && <QuestionsEditor step={step} onPatch={onPatch} canEdit={canEdit} questionSets={choices.questionSets} openSide={openSide} />}
      {step.type === "route" && <RouteEditor step={step} draft={draft} onStep={onStep} canEdit={canEdit} />}
      {step.type === "booking" && <BookingEditor step={step} onPatch={onPatch} canEdit={canEdit} calendars={choices.calendars} openSide={openSide} canCalendars={canCalendars} />}
      {step.type === "page" && <PageEditor step={step} onPatch={onPatch} canEdit={canEdit} />}
      {step.type === "handoff" && <HandoffEditor step={step} onPatch={onPatch} canEdit={canEdit} />}
    </div>
  );
}
