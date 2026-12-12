// Seth 11 Dec (#4847): hovering or focusing anything marked data-help="…" shows a
// small help box that says what that thing does in the pipeline. One instance,
// mounted by the app shell; it follows the pointer target and never blocks clicks.
import { useEffect, useRef, useState } from "react";

const DELAY_MS = 350;

// Every action in a card panel explains itself: an element's own data-help wins,
// otherwise a button or link inside a panel is matched by its words.
const HELP_BY_LABEL = {
  "Call": "Call this host now from your phone. The number is also copied. Log the outcome afterwards so the next step is set.",
  "WhatsApp": "Open a WhatsApp chat with this host. Log it as a touch so the cadence counts it.",
  "Email": "Write an email from your Mingla address. It is tracked on the card (opens and clicks) and a reply stops running emails.",
  "Park": "Hide this card from Next up until a return date (90 days if you leave it empty). It keeps its stage.",
  "Unpark": "Bring this parked card back into Next up now.",
  "Demo booked": "They agreed to a demo. Logs the call and asks you to link the booking, which moves the card to Demo booked.",
  "Spoke – follow up": "You spoke and agreed a follow-up. Logs the call and sets when to call next.",
  "Call back": "They asked you to call back later. Logs the call and schedules the next one.",
  "No answer": "Nobody picked up. Counts as one of the 6 call tries and schedules the next try.",
  "Not interested": "They said no. Logs it and offers to mark the card as Lost in this pipeline.",
  "Wrong number": "The number is wrong. Logs it and asks for a better contact.",
  "WhatsApp sent": "Log that you sent them a WhatsApp. It counts toward this round of outreach.",
  "Instagram DM": "Log that you sent them an Instagram DM. It counts toward this round of outreach.",
  "They replied": "Log that they answered. A reply stops the emails running on this card in both pipelines.",
  "I reached out": "Log that you contacted them. It counts toward this round of outreach.",
  "Grade by hand": "Set A, B or C yourself, with a reason. The card shows 'set by hand' until someone answers the questions again.",
  "Pause 7 days": "Pause the automation emails on this card for 7 days. They pick up where they left off.",
  "Resume": "Restart the paused automation on this card.",
  "Skip next…": "Skip only the next automation step on this card; the rest still runs.",
  "Stop…": "Stop this automation on this card for good. Asks for a reason.",
  "Open automation": "Open the automation itself, to see or change its steps for every card.",
  "Tick…": "Mark this demo step done. Asks for a short note.",
  "Tick it": "Mark this demo step done.",
  "Link a booked demo": "Attach a demo booking to this card. That unlocks Demo booked.",
  "Copy scheduler link": "Copy this host's personal booking link to send them.",
  "Note": "Write a note for the team on this card.",
  "Touch": "Log a message you sent or got, outside Mingla (WhatsApp, Instagram, a visit).",
  "Log what happened": "Add the note or touch to the card's History.",
  "Older": "Show earlier History.",
  "Open chat": "Open this WhatsApp conversation in Messages.",
  "Browse": "Pick files to attach to this card: pictures, documents, up to 25 MB each.",
  "Add link": "Attach a link (a website, a menu, a Google Doc) to this card.",
  "Remove": "Remove this from the card.",
  "Undo": "Undo the last change.",
  "Undo review": "Put back the stage this card had before it was reviewed.",
  "Archive": "Hide this card everywhere. It can be unarchived later.",
  "Archive…": "Hide this card everywhere. It can be unarchived later.",
  "Unarchive": "Bring this archived card back.",
  "Merge a duplicate…": "Fold another card for the same host into this one. History and contacts are kept.",
  "Mark as lost": "Close this card as Lost in this pipeline. It stays in the other pipeline if it is in both.",
  "Mark as lost…": "Close this card for good: they said no or are not a fit. For 'not now', use Park instead; a parked card comes back by itself.",
  "Assign to me": "Make yourself an owner of this card.",
  "Fill in": "Jump to the missing field so you can fill it in.",
  "Try again": "Send the change again.",
  "Retry": "Try loading this again.",
  "+ Add owner": "Add a teammate who follows up on this card.",
  "+ New ICP…": "Create a new kind of host and set it as this card's ICP.",
  "Add from place pool": "Add a venue from Mingla's Google Places list as a new card."
};

function helpFor(el) {
  const own = el.getAttribute("data-help");
  if (own) return own;
  const words = (el.getAttribute("aria-label") || el.textContent || "").replace(/\s+/g, " ").trim();
  return HELP_BY_LABEL[words] || HELP_BY_LABEL[words.replace(/^\+\s*/, "+ ")] || "";
}
const TARGET = "[data-help], [data-panel-slot] button, [data-panel-slot] a[href], [data-workspace-panel] button, [data-workspace-panel] a[href]";

export function HelpTips() {
  const [tip, setTip] = useState(null); // { text, x, y, below }
  const timer = useRef(null);
  const current = useRef(null);
  useEffect(() => {
    const show = (el) => {
      const text = helpFor(el);
      if (!text) return;
      const r = el.getBoundingClientRect();
      const below = r.top < 120;
      const x = Math.min(Math.max(r.left + r.width / 2, 150), window.innerWidth - 150);
      setTip({ text, x, y: below ? r.bottom + 8 : r.top - 8, below });
    };
    const enter = (e) => {
      let el = e.target?.closest?.(TARGET);
      while (el && !helpFor(el)) el = el.parentElement?.closest?.(TARGET) || null;
      if (!el || el === current.current) return;
      current.current = el;
      clearTimeout(timer.current);
      setTip(null);
      timer.current = setTimeout(() => show(el), e.type === "focusin" ? 0 : DELAY_MS);
    };
    const leave = (e) => {
      const el = current.current;
      if (!el) return;
      const to = e.relatedTarget;
      if (to && el.contains(to)) return;
      current.current = null;
      clearTimeout(timer.current);
      setTip(null);
    };
    const hide = () => { current.current = null; clearTimeout(timer.current); setTip(null); };
    document.addEventListener("pointerover", enter);
    document.addEventListener("pointerout", leave);
    document.addEventListener("focusin", enter);
    document.addEventListener("focusout", leave);
    document.addEventListener("pointerdown", hide, true);
    window.addEventListener("scroll", hide, true);
    return () => {
      document.removeEventListener("pointerover", enter);
      document.removeEventListener("pointerout", leave);
      document.removeEventListener("focusin", enter);
      document.removeEventListener("focusout", leave);
      document.removeEventListener("pointerdown", hide, true);
      window.removeEventListener("scroll", hide, true);
      clearTimeout(timer.current);
    };
  }, []);
  if (!tip) return null;
  return (
    <div role="tooltip" data-help-tip=""
      style={{ left: tip.x, top: tip.y, transform: `translate(-50%, ${tip.below ? "0" : "-100%"})` }}
      className="pointer-events-none fixed z-[90] max-w-[280px] rounded-lg bg-[var(--gray-900,#111)] px-3 py-2 text-[12.5px] leading-[18px] text-white shadow-[var(--shadow-lg)] motion-safe:animate-[fadeIn_120ms_ease-out] dark:bg-[var(--gray-100,#f2f2f2)] dark:text-[var(--gray-900,#111)]">
      {tip.text}
    </div>
  );
}
