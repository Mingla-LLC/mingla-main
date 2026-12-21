// Issue #4847 S14, S17, S32.1 — the workspace panels, drawn by the app shell.
//
// The view and every open panel sit in ONE row with one sideways scroll (the
// row itself). Panels are 440px, opened straight after their opener; an
// already-open panel scrolls into view and flashes. ⇤ folds a panel to a 44px
// spine. The panel bar along the bottom has the count, ‹ ›, and Close all.
// Keys: [ and ] move focus between panels, Esc closes the focused one (a field
// lets go first). Below 900px one panel at a time fills the screen and the
// arrows step through them; below 600px it is full screen with Back.
//
// Panels live in the shell, not the page, so switching views or pages keeps
// them (S14.9). Each panel's content is the item's ordinary drawer (Drawer
// reads PanelSlotContext and draws itself docked) or, for Messages, the inbox
// and one chat (S17).
import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, ChevronsLeft, X } from "lucide-react";
import { PanelLinksContext, PanelSlotContext } from "./PanelStack";
import { SidePanel } from "../panels/SidePanel";
import { MessagesBody } from "../messages/MessagesBody";
import { TeamChats } from "../messages/TeamChats";
import { useMessages } from "../../hooks/useMessages";
import { useWorkspacePanels } from "../../hooks/useWorkspacePanels";
import { useAuth } from "../../context/AuthContext";
import { firstRefusedPanel, flowPanelAllowed } from "../../lib/flowsModel";
import { ONE_PANEL_BELOW_PX, PHONE_BELOW_PX, WORKSPACE_KIND_WORDS, panelKey, positionWords } from "../../lib/workspacePanels";
import { ListNavContext } from "./ListNavStrip";
import { listNav, rowKey } from "../../lib/listNav";

/** #4847 M60: Previous / Next shows the row in place of this panel, and the new panel stays bound to the same list. */
function listNavFor(ws, panel, index) {
  const key = panelKey(panel);
  return {
    panelKey: key,
    go: (row) => {
      const list = listNav.listFor(key);
      if (list) listNav.bind(rowKey(row), list.id);
      if (list?.open) list.open(row, key); else ws.replace(index, { kind: row.kind, id: row.id });
    },
  };
}

const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--a-acc)] focus-visible:ring-offset-2";
const FIELD_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT"]);

function useWidth() {
  const [w, setW] = useState(() => (typeof window === "undefined" ? 1440 : window.innerWidth));
  useEffect(() => {
    const on = () => setW(window.innerWidth);
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);
  return w;
}

/** A panel with its own header (Messages and a chat; drawers draw their own). */
function PlainPanel({ title, onClose, back, children }) {
  return (
    <aside role="dialog" aria-modal="false" aria-label={title} data-panel-focus="" tabIndex={-1}
      className="flex h-full w-full flex-col bg-[var(--a-panel)] outline-none">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b-[1.5px] border-[var(--a-rule)] px-3">
        {back && (
          <button type="button" onClick={back.onClick} title={back.label} className={`inline-flex min-h-11 min-w-0 max-w-[60%] items-center gap-1 whitespace-nowrap rounded-lg px-1 text-[13px] font-semibold ${FOCUS}`}>
            <ChevronLeft aria-hidden="true" className="h-4 w-4 shrink-0" /><span className="min-w-0 truncate">{back.label}</span>
          </button>
        )}
        <h2 className="min-w-0 flex-1 truncate text-[15px] font-semibold text-[var(--a-ink)]">{title}</h2>
        <button type="button" aria-label={`Close ${title}`} onClick={onClose} className={`grid h-11 w-11 place-items-center rounded-lg hover:bg-[var(--a-well)] ${FOCUS}`}>
          <X aria-hidden="true" className="h-4 w-4" />
        </button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col">{children}</div>
    </aside>
  );
}

function InboxPanel({ onClose, onOpenChat, back }) {
  const messages = useMessages();
  const [tab, setTab] = useState("chats");
  return (
    <PlainPanel title="Messages" onClose={onClose} back={back}>
      <div className="flex min-h-0 flex-1 flex-col pt-2">
        <MessagesBody messages={messages} tab={tab} threadId={null}
          onChange={(t, id) => { if (id) onOpenChat(id); else setTab(t); }} />
        <a href="#/messages" className={`m-2 inline-flex min-h-11 shrink-0 items-center justify-center rounded-lg border border-[var(--a-line)] text-[13px] font-semibold ${FOCUS}`}>
          Open the full Messages page
        </a>
      </div>
    </PlainPanel>
  );
}

function ChatPanel({ id, onClose, back }) {
  return (
    <PlainPanel title="Chat" onClose={onClose} back={back}>
      <TeamChats threadId={id} onThreadChange={(next) => { if (!next) onClose(); }} />
    </PlainPanel>
  );
}

function PanelBody({ panel, index, ws, back }) {
  const onClose = () => ws.close(index);
  if (panel.kind === "inbox") return <InboxPanel onClose={onClose} back={back} onOpenChat={(id) => ws.open({ kind: "chat", id }, { from: index })} />;
  if (panel.kind === "chat") return <ChatPanel id={panel.id} onClose={onClose} back={back} />;
  if (panel.kind === "local" || panel.kind === "call") {
    const href = panel.kind === "local" ? "#/work-board?view=pipeline&tab=locals" : "#/content-calendar";
    return (
      <PlainPanel title={WORKSPACE_KIND_WORDS[panel.kind]} onClose={onClose} back={back}>
        <div className="p-4 text-[14px] text-[var(--a-text2)]">
          <p>This {panel.kind === "local" ? "Local" : "call"} opens on its own page.</p>
          <a href={href} className={`mt-3 inline-flex min-h-11 items-center rounded-lg border border-[var(--a-rule)] px-3 font-semibold ${FOCUS}`}>Open it</a>
        </div>
      </PlainPanel>
    );
  }
  return <SidePanel side={{ kind: panel.kind, id: panel.id }} onClose={onClose} onChanged={() => window.dispatchEvent(new Event("mingla:next-up-changed"))} onOpenSide={(kind, id) => ws.open({ kind, id }, { from: index })} />;
}

function Spine({ panel, title, onOpen }) {
  return (
    <button type="button" data-panel-spine={panelKey(panel)} onClick={onOpen} title={`Open ${title}`} aria-label={`Open ${title}`}
      className={`flex h-full w-[44px] shrink-0 flex-col items-center gap-2 border-l-[1.5px] border-[var(--a-rule)] bg-[var(--a-well)] py-3 ${FOCUS}`}>
      <ChevronRight aria-hidden="true" className="h-4 w-4" />
      <span className="text-[12.5px] font-semibold text-[var(--a-ink)] [writing-mode:vertical-rl]">{title}</span>
    </button>
  );
}

/** The panels, after the view (wide), or one at a time (narrow and phone). */
export function WorkspacePanels() {
  const ws = useWorkspacePanels();
  const width = useWidth();
  const phone = width < PHONE_BELOW_PX;
  const narrow = width < ONE_PANEL_BELOW_PX;
  const refs = useRef(new Map());
  const titles = useRef(new Map());
  const [, setTick] = useState(0);
  const count = ws.panels.length;
  // #4820: a panel this person may not open (flowpanel:calendars for anyone but owners and admins),
  // reached by an address or stored panel state, is never drawn and is closed once access is known.
  const { access } = useAuth();
  const refused = firstRefusedPanel(ws.panels, access);
  useEffect(() => { if (refused >= 0) ws.close(refused); }, [refused, ws.panels.map(panelKey).join(",")]); // eslint-disable-line react-hooks/exhaustive-deps

  // An already-open panel scrolls into view and flashes (S14.2).
  useEffect(() => {
    if (!ws.flash.key) return;
    const el = refs.current.get(ws.flash.key);
    if (!el) return;
    el.scrollIntoView?.({ behavior: "smooth", inline: "nearest", block: "nearest" });
    el.setAttribute("data-flash", "1");
    const t = setTimeout(() => el.removeAttribute("data-flash"), 900);
    return () => clearTimeout(t);
  }, [ws.flash.n]); // eslint-disable-line react-hooks/exhaustive-deps

  // A newly focused panel scrolls into view.
  const focusKey = ws.panels[ws.focus] ? panelKey(ws.panels[ws.focus]) : "";
  useEffect(() => {
    if (!focusKey || narrow) return;
    refs.current.get(focusKey)?.scrollIntoView?.({ behavior: "smooth", inline: "nearest", block: "nearest" });
  }, [focusKey, narrow]);

  // [ and ] move focus; Esc closes the focused panel (a field lets go first).
  useEffect(() => {
    if (!count) return undefined;
    const onKey = (e) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      if (document.querySelector('[aria-modal="true"]')) return;
      // An open menu (Popover) takes the Esc first; the panel stays open.
      if (e.key === "Escape" && (e.defaultPrevented || document.querySelector('[data-popover-button][aria-expanded="true"]'))) return;
      const active = document.activeElement;
      const typing = active && (FIELD_TAGS.has(active.tagName) || active.isContentEditable);
      if (e.key === "Escape") {
        if (typing) {
          if (active.closest("[data-workspace-panel]")) { active.blur(); e.preventDefault(); }
          return;
        }
        if (ws.focus >= 0) { e.preventDefault(); ws.close(ws.focus); }
        return;
      }
      if (typing) return;
      if (e.key === "[") { e.preventDefault(); ws.step(-1); }
      if (e.key === "]") { e.preventDefault(); ws.step(1); }
    };
    // Capture phase, so a panel's own handlers cannot swallow the row's keys.
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [count, ws.focus]); // eslint-disable-line react-hooks/exhaustive-deps

  const slots = useMemo(() => ws.panels.map((p, i) => ({
    slot: i + 1,
    register: (entry) => {
      const t = entry?.title || "";
      if (titles.current.get(panelKey(p)) !== t) { titles.current.set(panelKey(p), t); setTick((n) => n + 1); }
    },
    back: phone ? { label: "Back", onClick: () => ws.close(i) } : null,
  })), [ws.panels.map(panelKey).join(","), phone]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!count) return null;
  const titleOf = (p) => titles.current.get(panelKey(p)) || WORKSPACE_KIND_WORDS[p.kind] || "Panel";

  const panelNode = (p, i) => {
    if (!flowPanelAllowed(p, access)) return null;
    const focused = i === ws.focus;
    const links = { openSide: (side) => ws.open(side, { from: i }), openFrom: (_slot, side) => ws.open(side, { from: i }) };
    return (
      <section key={panelKey(p)} ref={(el) => { if (el) refs.current.set(panelKey(p), el); else refs.current.delete(panelKey(p)); }}
        data-workspace-panel={panelKey(p)} data-focused={focused ? "true" : undefined}
        onFocusCapture={() => ws.setFocus(i)} onMouseDown={() => ws.setFocus(i)}
        className={[
          "relative flex h-full min-h-0 shrink-0 flex-col overflow-clip border-l-[1.5px] border-[var(--a-rule)] bg-[var(--a-panel)]", // #4847 P9: nothing inside a panel stretches the row
          narrow ? "w-full" : "w-[440px]",
          "data-[flash]:outline data-[flash]:outline-2 data-[flash]:outline-[var(--a-acc)]",
        ].join(" ")}>
        <div className={`flex h-7 shrink-0 items-center gap-2 px-3 text-[11.5px] font-semibold text-[var(--a-text2)] ${focused ? "border-t-[3px] border-[var(--a-acc)]" : "border-t-[3px] border-transparent"}`}>
          <span data-panel-position="" className="tabular-nums">{positionWords(i, count)}</span>
          <span className="min-w-0 flex-1 truncate">{WORKSPACE_KIND_WORDS[p.kind]}</span>
          {!narrow && (
            <button type="button" aria-label={`Fold ${titleOf(p)}`} title="Fold to the side" onClick={() => ws.toggle(i)}
              className={`grid h-7 w-7 place-items-center rounded hover:bg-[var(--a-well)] ${FOCUS}`}>
              <ChevronsLeft aria-hidden="true" className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
        <div className="min-h-0 flex-1">
          <PanelLinksContext.Provider value={links}>
            <PanelSlotContext.Provider value={slots[i]}>
              <ListNavContext.Provider value={listNavFor(ws, p, i)}>
                <PanelBody panel={p} index={i} ws={ws} back={phone ? slots[i].back : null} />
              </ListNavContext.Provider>
            </PanelSlotContext.Provider>
          </PanelLinksContext.Provider>
        </div>
      </section>
    );
  };

  // Below 900px: the focused panel fills the screen; the arrows step through them.
  if (narrow) {
    const i = ws.focus >= 0 && ws.focus < count ? ws.focus : count - 1;
    return (
      <div data-workspace-panels="one" className="fixed inset-0 flex flex-col bg-[var(--a-panel)]" style={{ zIndex: "var(--z-overlay)", paddingBottom: "env(safe-area-inset-bottom)" }}>
        <div className="min-h-0 flex-1">{panelNode(ws.panels[i], i)}</div>
        {count > 1 && <PanelBar ws={ws} count={count} index={i} />}
      </div>
    );
  }
  return (
    <>
      {ws.panels.map((p, i) => (!flowPanelAllowed(p, access) ? null : p.collapsed
        ? <Spine key={panelKey(p)} panel={p} title={titleOf(p)} onOpen={() => ws.toggle(i)} />
        : panelNode(p, i)))}
    </>
  );
}

/** The thin bar along the bottom while any panel is open (S14.7). */
export function PanelBar({ ws: given = null, count: givenCount = null, index = null }) {
  const own = useWorkspacePanels();
  const ws = given || own;
  const count = givenCount ?? ws.panels.length;
  if (!count) return null;
  const at = index ?? ws.focus;
  return (
    <div data-panel-bar="" className="flex h-11 shrink-0 items-center gap-2 border-t-[1.5px] border-[var(--a-rule)] bg-[var(--a-panel)] px-3 text-[13px]">
      <span className="font-semibold tabular-nums text-[var(--a-ink)]">{count} {count === 1 ? "panel" : "panels"} open</span>
      <button type="button" aria-label="Previous panel" disabled={at <= 0} onClick={() => ws.step(-1)}
        className={`grid h-9 w-9 place-items-center rounded-lg border border-[var(--a-line)] disabled:opacity-40 ${FOCUS}`}><ChevronLeft aria-hidden="true" className="h-4 w-4" /></button>
      <button type="button" aria-label="Next panel" disabled={at >= count - 1} onClick={() => ws.step(1)}
        className={`grid h-9 w-9 place-items-center rounded-lg border border-[var(--a-line)] disabled:opacity-40 ${FOCUS}`}><ChevronRight aria-hidden="true" className="h-4 w-4" /></button>
      <button type="button" onClick={() => ws.closeAll()} className={`ml-auto inline-flex min-h-9 items-center rounded-lg px-2.5 font-semibold hover:bg-[var(--a-well)] ${FOCUS}`}>Close all</button>
    </div>
  );
}
