// Issue #4931 — "Alerts on this computer". Shown only once it is switched on for the team. The
// browser's own question appears only after a click here; Not now is remembered on this browser and
// the choice stays in Settings.
import { BellRing } from "lucide-react";
import { useState } from "react";
import { DESKTOP_MOMENT, askDesktopAlerts, desktopChoice, playAlertSound, saveDesktopChoice } from "../../lib/desktopAlerts";
import { useDesktopState, useStaffMoments } from "../../hooks/useStaffMoments";

const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--a-acc)] focus-visible:ring-offset-1";
const BTN = `inline-flex min-h-9 shrink-0 items-center whitespace-nowrap rounded-lg border-[1.5px] border-[var(--a-rule)] px-3 text-[13px] font-semibold text-[var(--a-ink)] hover:bg-[var(--a-well)] disabled:opacity-50 ${FOCUS}`;
const INK = `inline-flex min-h-9 shrink-0 items-center whitespace-nowrap rounded-lg bg-[var(--a-ink)] px-3 text-[13px] font-semibold text-[var(--a-panel)] disabled:opacity-50 ${FOCUS}`;
const WORDS = {
  on: "On: you get an alert and a sound while Admin is open.",
  off: "Get an alert and a sound while Admin is open.",
  blocked: "Your browser is blocking alerts from Admin. Allow notifications for this site in its settings, then reload.",
  unsupported: "This browser can’t show alerts.",
};

/** `prompt`: the one-time line above Alerts. Without it: the row in Settings. */
export function DesktopAlertsRow({ userId, prompt = false }) {
  const live = useStaffMoments(userId).includes(DESKTOP_MOMENT);
  const [state, again] = useDesktopState(userId);
  const [busy, setBusy] = useState(false);
  if (!live || !userId) return null;
  if (prompt && (state !== "off" || desktopChoice(userId))) return null;
  const turnOn = async () => {
    setBusy(true);
    try { if ((await askDesktopAlerts(userId)) === "on") playAlertSound(); }
    finally { setBusy(false); again(); }
  };
  const turnOff = () => { saveDesktopChoice(userId, "off"); again(); };
  return (
    <div data-desktop-alerts={prompt ? "prompt" : "setting"} data-desktop-state={state}
      className={`flex min-w-0 shrink-0 flex-wrap items-center gap-2.5 text-[13px] text-[var(--a-ink)] ${prompt ? "max-[599.98px]:hidden border-b-[1.5px] border-[var(--a-line)] bg-[var(--a-well)] px-3 py-2" : "mb-3 rounded-lg border border-[var(--a-line)] p-3"}`}>
      <span className="flex min-w-[12rem] flex-1 items-start gap-2">
        <BellRing aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
        <span className="min-w-0"><b>Alerts on this computer</b><span className="block text-[12.5px] text-[var(--a-text2)]">{WORDS[state]}</span></span>
      </span>
      {state === "off" && <button type="button" disabled={busy} onClick={turnOn} className={INK}>Turn on</button>}
      {state === "off" && prompt && <button type="button" disabled={busy} onClick={turnOff} className={BTN}>Not now</button>}
      {state === "on" && <button type="button" onClick={turnOff} className={BTN}>Turn off</button>}
    </div>
  );
}
