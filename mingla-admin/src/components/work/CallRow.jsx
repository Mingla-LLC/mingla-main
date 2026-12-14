// Issue #4847 S29.6, S29.7, S29.9 — a call in the card's History: length, who, the summary, the
// outcome ("Set from the call · Undo" when Mingla set it), Play and Read transcript (admins and the
// card's owners only), and "cut off" when the recording ended mid-call.
//
// #4847 P9 (S29.7, Seth 11 Dec): Read transcript opens INLINE under the call, collapsed at first, and
// toggles (Read transcript / Hide transcript, aria-expanded; Enter or Space). The lines are labelled
// Host or Mingla, in their own box of about 320px that scrolls inside; the summary and Play stay above.
// TranscriptToggle is the same control on every call row: History, Calls (Needs linking) and Next up.
import { useId, useState } from "react";
import { ChevronDown } from "lucide-react";
import { transcriptLines } from "../../lib/transcriptLines";
import * as crm from "../../services/crmService";
import { errorWords } from "../../lib/crmModel";
import { useToast } from "../../context/ToastContext";
import { callLine, OUTCOME_WORDS, recordingWords } from "../../lib/channelsModel";
import { Chip, FOCUS } from "./WorkKit";

const BTN = `min-h-9 whitespace-nowrap rounded-lg border border-[var(--a-line)] px-2.5 text-[12.5px] font-semibold ${FOCUS}`;

/** Read transcript / Hide transcript, and the transcript under it (S29.7). */
export function TranscriptToggle({ callId }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [state, setState] = useState({ status: "idle", lines: [], error: "" });
  const load = async () => {
    setState({ status: "loading", lines: [], error: "" });
    try {
      const r = await crm.fetchCallTranscript(callId);
      setState({ status: "ready", lines: transcriptLines(r?.transcript || ""), error: "" });
    } catch (e) {
      setState({ status: "error", lines: [], error: errorWords(e) });
    }
  };
  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (next && (state.status === "idle" || state.status === "error")) void load();
  };
  return (
    <div data-transcript-toggle={callId} className="flex min-w-0 flex-col gap-1.5">
      <button type="button" data-call-read="" aria-expanded={open ? "true" : "false"} aria-controls={`${id}-t`} onClick={toggle}
        className={`inline-flex min-h-9 items-center gap-1 self-start whitespace-nowrap rounded-lg border border-[var(--a-line)] px-2.5 text-[12.5px] font-semibold ${FOCUS}`}>
        {open ? "Hide transcript" : "Read transcript"}
        <ChevronDown aria-hidden="true" className={`h-3.5 w-3.5 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <div id={`${id}-t`} role="region" aria-label="Call transcript" data-call-transcript=""
          className="relative max-h-[320px] min-w-0 overflow-y-auto rounded-[10px] border-[1.5px] border-[var(--a-rule)] bg-[var(--a-well)] p-2.5 text-[13px]">
          {state.status === "loading" ? <p role="status" className="text-[var(--a-text2)]">Loading the transcript…</p>
            : state.status === "error" ? (
              <p role="alert" className="text-[var(--a-text2)]">Couldn’t read the transcript. {state.error} <button type="button" onClick={load} className={`font-semibold underline ${FOCUS}`}>Try again</button></p>
            ) : state.lines.length === 0 ? <p className="text-[var(--a-text2)]">No transcript yet.</p> : (
              <ol className="flex flex-col gap-1.5">
                {state.lines.map((l, i) => (
                  <li key={i} data-speaker={l.speaker || "unknown"} className="grid min-w-0 grid-cols-[4.5rem_1fr] gap-2">
                    <span className={`text-[12px] font-bold ${l.speaker === "Mingla" ? "text-[var(--a-ink)]" : "text-[var(--a-text2)]"}`}>{l.speaker || "—"}</span>
                    <span className="min-w-0 whitespace-pre-wrap break-words text-[var(--a-ink)]">{l.text}</span>
                  </li>
                ))}
              </ol>
            )}
        </div>
      )}
    </div>
  );
}

export function CallRow({ call, onChanged }) {
  const { addToast } = useToast();
  const [src, setSrc] = useState(null);
  const [busy, setBusy] = useState("");
  const play = async () => {
    setBusy("play");
    try { const r = await crm.playCallRecording(call.id); setSrc(r.url); }
    catch (e) { addToast({ variant: "error", title: "Can’t play this call", description: errorWords(e) }); }
    finally { setBusy(""); }
  };
  const undo = async () => {
    setBusy("undo");
    try { await crm.undoCallOutcome(call.id); addToast({ variant: "success", title: "Undone", description: "Set the outcome yourself: it is in Next up." }); onChanged?.(); }
    catch (e) { addToast({ variant: "error", title: "Not undone", description: errorWords(e) }); }
    finally { setBusy(""); }
  };
  return (
    <div data-call-row={call.id} className="flex min-w-0 flex-col gap-1.5">
      <span className="text-[var(--a-text2)]">{callLine(call)}</span>
      {call.summary && <p data-call-summary="" className="break-words text-[var(--a-ink)]">{call.summary}</p>}
      <span className="flex flex-wrap items-center gap-1.5">
        {call.applied && call.applied_outcome && <Chip tone="ink" data-call-applied="">Set from the call: {OUTCOME_WORDS[call.applied_outcome] || call.applied_outcome}</Chip>}
        {call.applied && <button type="button" data-call-undo="" disabled={busy === "undo"} onClick={undo} className={BTN}>Undo</button>}
        {call.undone && <Chip>Undone</Chip>}
        {call.cut_off && <Chip tone="due">Recording cut off: confirm how it ended</Chip>}
        {!call.applied && call.needs_human_check && !call.cut_off && <Chip tone="due">Outcome needs you (Next up)</Chip>}
        {call.recording && call.recording !== "stored" && recordingWords(call.recording) && <Chip>{recordingWords(call.recording)}</Chip>}
        {call.recording === "stored" && call.can_hear && <button type="button" data-call-play="" disabled={busy === "play"} onClick={play} className={BTN}>{busy === "play" ? "Opening…" : "Play"}</button>}
      </span>
      {Array.isArray(call.promises) && call.promises.length > 0 && <span className="text-[12.5px] text-[var(--a-text2)]">Promised: {call.promises.join(" · ")}</span>}
      {src && <audio data-call-audio="" controls autoPlay src={src} className="w-full max-w-[420px]" />}
      {call.has_transcript && call.can_hear && <TranscriptToggle callId={call.id} />}
    </div>
  );
}
