// Issue #4847 S29.6, S29.7, S29.9 — a call in the card's History: length, who, the summary, the
// outcome ("Set from the call · Undo" when Mingla set it), Play and Read transcript (admins and the
// card's owners only), and "cut off" when the recording ended mid-call.
import { useState } from "react";
import * as crm from "../../services/crmService";
import { errorWords } from "../../lib/crmModel";
import { useToast } from "../../context/ToastContext";
import { callLine, OUTCOME_WORDS, recordingWords } from "../../lib/channelsModel";
import { Chip, FOCUS } from "./WorkKit";

const BTN = `min-h-9 whitespace-nowrap rounded-lg border border-[var(--a-line)] px-2.5 text-[12.5px] font-semibold ${FOCUS}`;

export function CallRow({ call, onChanged }) {
  const { addToast } = useToast();
  const [src, setSrc] = useState(null);
  const [text, setText] = useState(null);
  const [busy, setBusy] = useState("");
  const play = async () => {
    setBusy("play");
    try { const r = await crm.playCallRecording(call.id); setSrc(r.url); }
    catch (e) { addToast({ variant: "error", title: "Can’t play this call", description: errorWords(e) }); }
    finally { setBusy(""); }
  };
  const read = async () => {
    setBusy("read");
    try { const r = await crm.fetchCallTranscript(call.id); setText(r.transcript || "No transcript yet."); }
    catch (e) { addToast({ variant: "error", title: "Can’t read the transcript", description: errorWords(e) }); }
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
        {call.has_transcript && call.can_hear && <button type="button" data-call-read="" disabled={busy === "read"} onClick={read} className={BTN}>Read transcript</button>}
      </span>
      {Array.isArray(call.promises) && call.promises.length > 0 && <span className="text-[12.5px] text-[var(--a-text2)]">Promised: {call.promises.join(" · ")}</span>}
      {src && <audio data-call-audio="" controls autoPlay src={src} className="w-full max-w-[420px]" />}
      {text && <pre data-call-transcript="" className="max-h-60 overflow-y-auto whitespace-pre-wrap break-words rounded-lg bg-[var(--a-well)] p-2.5 font-sans text-[12.5px]">{text}</pre>}
    </div>
  );
}
