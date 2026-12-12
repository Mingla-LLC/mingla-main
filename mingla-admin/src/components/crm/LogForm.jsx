import { useEffect, useId, useRef, useState } from "react";
import { Button } from "../ui/Button";
import { Handshake, Instagram, MessageCircle, Phone, StickyNote } from "lucide-react";
import { CONTROL_CLASS, Field, LABEL_CLASS, Segmented, Select, TEXTAREA_CLASS } from "./fields";
import { newRequestKey } from "../../services/crmService";
import { CALL_OUTCOMES, callOutcomeForKey, callSuggestionWords, isOutboundCall, logRuleWarning, parseCallLength, usablePhones } from "../../lib/crmModel";
import { usePanelDraft } from "../../hooks/usePanelDraft";
import { DraftKeptNote } from "../ui/PanelStack";

const KINDS = [
  { value: "note", label: "Note" },
  { value: "touch", label: "Touch" },
];
const AUTO_LOGGED = new Set(["whatsapp", "email"]);
const TYPE_ORDER = ["__note", "phone", "instagram_dm", "tiktok_dm", "in_person"];
const TYPE_ICONS = { __note: StickyNote, phone: Phone, instagram_dm: Instagram, tiktok_dm: MessageCircle, in_person: Handshake };
const DIRECTIONS = [
  { value: "outbound", label: "I reached out" },
  { value: "inbound", label: "They replied" },
];

/**
 * Add a note or a touch to a card's log. A touch keeps the channel, the
 * direction, an optional message link and (for a reply) what kind of reply it
 * was as separate values, so they can be counted later.
 *
 * #4571 W2: a call the rep made (phone, I reached out) also takes its outcome
 * (keys 1 to 6), its length, the PressOne link, the number that was wrong
 * (for Wrong number) and, optionally, the Work card it belongs to. Each is
 * its own field; nothing is written into the note.
 */
export function LogForm({ record, config, def = null, disabled = false, onSubmit, callTick = 0, onDone = null, notice = null }) {
  const [kind, setKind] = useState(callTick > 0 ? "touch" : "note");
  // #4255: the note being written is kept per card while panels change beside it.
  const [body, setBody, bodyDraft] = usePanelDraft(record?.id ? `record:${record.id}:log` : "", "");
  const [channel, setChannel] = useState(record.channel || "");
  const [direction, setDirection] = useState("outbound");
  const [messageRef, setMessageRef] = useState("");
  const [replyClass, setReplyClass] = useState("");
  const [outcome, setOutcome] = useState("");
  const [length, setLength] = useState("");
  const [badPhone, setBadPhone] = useState("");
  const [workCard, setWorkCard] = useState("");
  const [suggestion, setSuggestion] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const bodyRef = useRef(null);
  const channelRef = useRef(null);
  const outcomesRef = useRef(null);
  // One key per distinct entry: pressing the button twice, or again after a
  // dropped connection, can never add the same line twice.
  const keyRef = useRef(newRequestKey());
  const freshKey = () => {
    keyRef.current = newRequestKey();
  };
  const id = useId();

  const submit = async (e) => {
    e.preventDefault();
    if (busy || disabled) return;
    const text = body.trim();
    let entry;
    if (kind === "note") {
      if (!text) {
        setError("Write what happened first.");
        bodyRef.current?.focus();
        return;
      }
      entry = { kind: "note", body: text };
    } else {
      if (!channel) {
        setError("Pick how you were in touch first.");
        channelRef.current?.focus();
        return;
      }
      entry = { kind: "touch", channel, direction };
      if (text) entry.body = text;
      if (messageRef.trim()) entry.message_ref = messageRef.trim();
      if (direction === "inbound" && replyClass) entry.reply_class = replyClass;
      if (isOutboundCall(entry)) {
        const parsed = parseCallLength(length);
        if (parsed.error) {
          setError(parsed.error);
          return;
        }
        if (parsed.seconds !== null) entry.duration_seconds = parsed.seconds;
        if (outcome) entry.outcome = outcome;
        if (outcome === "wrong_number") {
          if (!badPhone) {
            setError("Pick the number that was wrong, so nobody calls it again.");
            return;
          }
          entry.identifier_id = badPhone;
        }
        const card = workCard.trim().replace(/^#/, "");
        if (card) {
          if (!/^\d{1,9}$/.test(card)) {
            setError("Write the Work card's number, like 4571.");
            return;
          }
          entry.work_card = Number(card);
        }
      }
    }
    setError("");
    setBusy(true);
    const result = await onSubmit(entry, keyRef.current);
    setBusy(false);
    if (result?.ok) {
      setBody("");
      setMessageRef("");
      setReplyClass("");
      setOutcome("");
      setLength("");
      setBadPhone("");
      setWorkCard("");
      setSuggestion(callSuggestionWords(result.result, def));
      freshKey();
      onDone?.();
    } else if (result?.message) {
      // What was typed stays in the form.
      setError(result.message);
      if (!result.retryable) freshKey();
    }
  };

  const change = (setter) => (e) => {
    setter(e.target.value);
    freshKey();
    if (error) setError("");
    if (suggestion) setSuggestion("");
  };
  const isCall = kind === "touch" && channel === "phone" && direction === "outbound";
  // #4571 rework: "Log call" opens the form as a phone call I made, on its six outcomes.
  useEffect(() => {
    if (!callTick) return;
    setKind("touch");
    setChannel("phone");
    setDirection("outbound");
  }, [callTick]);
  useEffect(() => {
    if (callTick && isCall) outcomesRef.current?.querySelector?.("button")?.focus?.();
  }, [callTick, isCall]);
  const phones = usablePhones(record);
  const pickOutcome = (value) => {
    setOutcome((cur) => (cur === value ? "" : value));
    freshKey();
    if (error) setError("");
  };
  // Keys 1 to 6 pick an outcome while the outcome buttons have focus.
  const outcomeKeys = (e) => {
    const value = callOutcomeForKey(e.key);
    if (!value || e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    pickOutcome(value);
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      {/* Seth 11 Dec: pick what happened. WhatsApp and email are not here: the WhatsApp inbox and the
          Gmail sync log them on the card by themselves. Only what Mingla cannot see is logged by hand. */}
      <div role="group" aria-label="What are you logging" className="grid grid-cols-3 gap-1.5 sm:grid-cols-5">
        {[{ id: "__note", label: "Note" }, ...(config.channels || []).filter((c) => !AUTO_LOGGED.has(c.id))]
          .sort((a, b) => (TYPE_ORDER.indexOf(a.id) + 99) % 99 - (TYPE_ORDER.indexOf(b.id) + 99) % 99)
          .map((c) => {
          const on = c.id === "__note" ? kind === "note" : kind === "touch" && channel === c.id;
          const Icon = TYPE_ICONS[c.id] || MessageCircle;
          return (
            <button key={c.id} type="button" aria-pressed={on} disabled={disabled || busy}
              data-help={c.id === "__note" ? "A note for the team. It goes into History; @mention a teammate to tell them." : c.id === "phone" ? "A call made outside PressOne, for example from your own phone. Pick how it went; the outcome sets the next call." : `A ${c.label} conversation Mingla cannot see by itself. It counts toward this round of outreach.`}
              onClick={() => { if (c.id === "__note") setKind("note"); else { setKind("touch"); setChannel(c.id); } setError(""); freshKey(); }}
              className={`flex h-16 flex-col items-center justify-center gap-1 rounded-xl border text-[12px] font-semibold transition-colors disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-brand-700)] ${on ? "border-[var(--color-text-primary)] bg-[var(--color-text-primary)] text-[var(--color-background-primary)]" : "border-[var(--gray-200)] text-[var(--color-text-secondary)] hover:border-[var(--gray-300)] hover:bg-[var(--gray-50)]"}`}>
              <Icon aria-hidden="true" className="h-4 w-4" />
              <span className="truncate px-1">{c.id === "phone" ? "Call" : c.label.replace(/ DM$/, "")}</span>
            </button>
          );
        })}
      </div>
      {kind === "touch" && (
        <div role="radiogroup" aria-label="Who started it" className="inline-flex self-start rounded-full bg-[var(--gray-100)] p-0.5 text-[12.5px] font-semibold">
          {[["outbound", channel === "phone" ? "I called" : "I messaged"], ["inbound", channel === "phone" ? "They called" : channel === "in_person" ? "They came to us" : "They messaged"]].map(([v, w]) => (
            <button key={v} type="button" role="radio" aria-checked={direction === v} disabled={disabled || busy} onClick={() => { setDirection(v); freshKey(); }}
              className={`h-7 rounded-full px-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-brand-700)] max-sm:h-10 ${direction === v ? "bg-[var(--color-background-primary)] text-[var(--color-text-primary)] shadow-sm" : "text-[var(--color-text-tertiary)]"}`}>{w}</button>
          ))}
        </div>
      )}
      {/* The contact rule only matters for a message we send. */}
      {kind === "touch" && direction === "outbound" && channel !== "phone" && notice}
      {isCall && (
        <div className="flex flex-col gap-3" data-call-fields="">
          <div>
            <span id={`${id}-outcome-label`} className="mb-1.5 block text-[12.5px] font-semibold text-[var(--color-text-secondary)]">How did it go?</span>
            <div ref={outcomesRef} role="group" aria-labelledby={`${id}-outcome-label`} onKeyDown={outcomeKeys} className="flex flex-wrap gap-1.5">
              {CALL_OUTCOMES.map((o) => (
                <button
                  key={o.value}
                  type="button"
                  aria-pressed={outcome === o.value}
                  aria-keyshortcuts={o.key}
                  disabled={disabled || busy}
                  onClick={() => pickOutcome(o.value)}
                  className={`h-9 rounded-full border px-3 text-[12.5px] font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-brand-700)] disabled:opacity-60 max-sm:h-11 ${outcome === o.value ? "border-[var(--color-text-primary)] bg-[var(--color-text-primary)] text-[var(--color-background-primary)]" : "border-[var(--gray-300)] bg-[var(--color-background-primary)] text-[var(--color-text-secondary)] hover:bg-[var(--gray-100)]"}`}
                >
                  {o.label}
                </button>
              ))}
            </div>
          </div>
          {outcome === "wrong_number" && (
            phones.length ? (
              <Field label="Which number was wrong" htmlFor={`${id}-bad`}>
                <Select
                  id={`${id}-bad`}
                  value={badPhone}
                  disabled={disabled || busy}
                  placeholder="Pick the number"
                  options={phones.map((p) => ({ value: p.id, label: p.value }))}
                  onChange={change(setBadPhone)}
                />
              </Field>
            ) : (
              <p role="status" className="text-xs text-[var(--color-text-secondary)]">This card has no usable phone number to mark. Add the number first.</p>
            )
          )}
        </div>
      )}
      <div>
        <label htmlFor={`${id}-body`} className="sr-only">
          {kind === "note" ? "Note" : "What was said (optional)"}
        </label>
        <textarea
          id={`${id}-body`}
          ref={bodyRef}
          rows={2}
          value={body}
          maxLength={4000}
          disabled={disabled || busy}
          onChange={change(setBody)}
          placeholder={kind === "note" ? "Add a note for the team… (@ mentions a teammate)" : isCall ? "What was said? (optional)" : "What did the message say? (optional)"}
          className={TEXTAREA_CLASS}
        />
        <DraftKeptNote kept={bodyDraft.kept} onDiscard={bodyDraft.clear} />
      </div>
      {suggestion && (
        <p role="status" data-call-suggestion="" className="rounded-lg bg-[var(--color-info-50)] p-2.5 text-xs text-[var(--color-info-700)]">
          {suggestion}
        </p>
      )}
      {logRuleWarning(record, { kind, direction }) && (
        <p role="status" className="rounded-lg bg-[var(--color-warning-50)] p-2.5 text-xs text-[var(--color-warning-700)]">
          {logRuleWarning(record, { kind, direction })}
        </p>
      )}
      {error && (
        <p role="alert" className="text-xs text-[var(--color-error-700)]">
          {error}
        </p>
      )}
      <div className="-mx-6 -mb-6 mt-1 flex items-center justify-end gap-2 border-t border-[var(--gray-200)] px-6 py-3">
        {onDone && <Button type="button" variant="ghost" size="sm" className="max-sm:h-11" onClick={onDone}>Cancel</Button>}
        <Button type="submit" size="sm" className="max-sm:h-11" loading={busy} disabled={disabled || (kind === "note" && !body.trim())}>
          {kind === "note" ? "Add note" : isCall ? "Log call" : "Log message"}
        </Button>
      </div>
    </form>
  );
}
