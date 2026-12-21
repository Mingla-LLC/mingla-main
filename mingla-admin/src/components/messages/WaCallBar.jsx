// Issue #4847 S40 — incoming WhatsApp calls, answered in Admin (people with WhatsApp calls on).
//
// A ringing bar on top of every page: who is calling (card name or number), how long it has rung,
// Answer and Decline (S40.1). The owner hears it first; everyone with calls on after 10 seconds
// (S40.2, decided by the database). Answer takes the call (first wins), asks for the microphone
// (S40.8), answers Meta's offer with WebRTC and shows the in-call bar: timer, Mute, End (S40.3).
// Recording is off: it needs the approved "This call is recorded by Mingla" announcement first
// (S40.4), which is not built. A missed call lands in Next up from the server (S40.6).
// There is no outbound WhatsApp call button anywhere (S40.7).
//
// #4943 B9: the bar is pushed, not polled. lib/waRingingLive owns when it reads (a private
// 'wa-ringing' broadcast, +10 s and +90 s after a ring, page return, channel rejoin, a 5-minute
// safety read) and never reads while the tab is hidden; with calls off there is no channel.
import { useEffect, useRef, useState } from "react";
import * as crm from "../../services/crmService";
import { supabase } from "../../lib/supabase";
import * as pageReturn from "../../lib/pageReturn";
import { tabPollGate } from "../../lib/pollGate";
import { createRingingLive, WA_RINGING_TOPIC } from "../../lib/waRingingLive";
import { errorWords } from "../../lib/crmModel";
import { useToast } from "../../context/ToastContext";
import { useWorkspacePanels } from "../../hooks/useWorkspacePanels";
import { FOCUS } from "../work/WorkKit";

const secs = (from) => Math.max(0, Math.floor((Date.now() - new Date(from).getTime()) / 1000));
const mmss = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

// The private channel: only people with Hosts and Creators access and calls on may join (the
// realtime.messages policy). The access token is set before joining a private channel.
function openRingingChannel(onMessage, onStatus) {
  let channel = null;
  let closed = false;
  void (async () => {
    try { await supabase.realtime.setAuth(); }
    catch (error) { console.warn("[WaCallBar] live ringing could not sign in:", error?.message || error); }
    if (closed) return;
    channel = supabase
      .channel(WA_RINGING_TOPIC, { config: { private: true } })
      .on("broadcast", { event: "*" }, (message) => onMessage(message))
      .subscribe((status, error) => {
        if (error || status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
          console.warn(`[WaCallBar] live ringing ${status}:`, error?.message || error || "");
        }
        onStatus(status);
      });
  })();
  return () => { closed = true; if (channel) void supabase.removeChannel(channel); };
}

export function WaCallBar() {
  const { addToast } = useToast();
  const ws = useWorkspacePanels();
  const [ringing, setRinging] = useState([]);
  const [on, setOn] = useState(false);
  const [call, setCall] = useState(null);     // {call_id, name, started}
  const [muted, setMuted] = useState(false);
  const [, tick] = useState(0);
  const pc = useRef(null), stream = useRef(null), audio = useRef(null);

  useEffect(() => {
    const ringingLive = createRingingLive({
      read: () => crm.fetchRinging(),
      onResult: ({ on: isOn, items }) => { setOn(isOn); setRinging(items); },
      onOff: () => { setOn(false); setRinging([]); },   // no Hosts and creators access: nothing rings
      openChannel: openRingingChannel,
      pageReturn,
      gate: tabPollGate,
    });
    ringingLive.start();
    return () => ringingLive.stop();
  }, []);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(t); }, []);

  const hangUp = () => {
    try { pc.current?.close(); } catch { /* already closed */ }
    stream.current?.getTracks().forEach((t) => t.stop());
    pc.current = null; stream.current = null; setCall(null); setMuted(false);
  };
  const answer = async (r) => {
    try {
      const taken = await crm.whatsAppCall(r.call_id, "answer");
      let mic;
      try { mic = await navigator.mediaDevices.getUserMedia({ audio: true }); }
      catch { addToast({ variant: "error", title: "Microphone blocked", description: "Allow the microphone for Admin in your browser, then answer again." }); await crm.whatsAppCall(r.call_id, "end"); return; }
      const peer = new RTCPeerConnection({ iceServers: [{ urls: "stun:stun.l.google.com:19302" }] });
      mic.getTracks().forEach((t) => peer.addTrack(t, mic));
      peer.ontrack = (e) => { if (audio.current) audio.current.srcObject = e.streams[0]; };
      await peer.setRemoteDescription({ type: "offer", sdp: taken.offer_sdp });
      await peer.setLocalDescription(await peer.createAnswer());
      await new Promise((res) => { if (peer.iceGatheringState === "complete") res(); else { peer.onicegatheringstatechange = () => { if (peer.iceGatheringState === "complete") res(); }; setTimeout(res, 2500); } });
      await crm.whatsAppCall(r.call_id, "accept", peer.localDescription?.sdp || "");
      pc.current = peer; stream.current = mic;
      setCall({ call_id: r.call_id, name: r.name || r.number, started: new Date().toISOString(), record_id: r.record_id });
      if (r.record_id) ws.open({ kind: "host", id: r.record_id });
    } catch (e) {
      hangUp();
      addToast({ variant: "error", title: "Couldn’t answer", description: errorWords(e) });
    }
  };
  const decline = async (r) => {
    try { await crm.whatsAppCall(r.call_id, "decline"); setRinging((x) => x.filter((y) => y.call_id !== r.call_id)); }
    catch (e) { addToast({ variant: "error", title: "Couldn’t decline", description: errorWords(e) }); }
  };
  const end = async () => {
    const id = call?.call_id;
    hangUp();
    if (id) { try { await crm.whatsAppCall(id, "end"); } catch (e) { addToast({ variant: "error", title: "The call may still be open", description: errorWords(e) }); } }
    addToast({ variant: "success", title: "Call ended", description: "It is logged on the card. Set the outcome there." });
  };

  if (call) {
    return (
      <div role="region" aria-label="WhatsApp call" data-wa-incall="" className="flex flex-wrap items-center gap-2 bg-[var(--a-ink)] px-3 py-2 text-[13px] text-[var(--a-panel)]">
        <b>WhatsApp call · {call.name}</b><span className="tabular-nums">{mmss(secs(call.started))}</span>
        <span className="ml-auto flex gap-2">
          <button type="button" onClick={() => { stream.current?.getAudioTracks().forEach((t) => { t.enabled = muted; }); setMuted(!muted); }}
            className={`h-9 rounded-lg border border-[var(--a-panel)] px-3 font-semibold ${FOCUS}`}>{muted ? "Unmute" : "Mute"}</button>
          <button type="button" onClick={end} className={`h-9 rounded-lg bg-[var(--a-acc)] px-3 font-semibold text-[var(--a-ink)] ${FOCUS}`}>End</button>
        </span>
        <audio ref={audio} autoPlay />
      </div>
    );
  }
  if (!on || ringing.length === 0) return null;
  const r = ringing[0];
  return (
    <div role="alert" data-wa-ringing={r.call_id} className="flex flex-wrap items-center gap-2 border-b-2 border-[var(--a-acc)] bg-[var(--a-ink)] px-3 py-2 text-[13px] text-[var(--a-panel)]">
      <span className="min-w-0 flex-1 break-words"><b>Incoming WhatsApp call</b> · {r.name || r.number} · ringing {mmss(secs(r.started_at))}</span>
      <button type="button" data-wa-answer="" onClick={() => answer(r)} className={`h-9 rounded-lg bg-[var(--a-acc)] px-4 font-semibold text-[var(--a-ink)] ${FOCUS}`}>Answer</button>
      <button type="button" data-wa-decline="" onClick={() => decline(r)} className={`h-9 rounded-lg bg-[var(--a-panel)] px-4 font-semibold text-[var(--a-ink)] ${FOCUS}`}>Decline</button>
    </div>
  );
}
