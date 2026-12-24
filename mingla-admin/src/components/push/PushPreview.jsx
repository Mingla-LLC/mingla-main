// Issue #4931 — what someone sees: the lock screen and the row in their
// notifications, as they type. A drawing of the two apps' own dark look, so
// it has its own tokens (--a-phone-*) and is the same in light and dark.
import { Bell, Megaphone, Sparkles } from "lucide-react";
import { lockScreenText } from "../../lib/pushPage";
import { HINT, LABEL } from "./parts";

const ICONS = { news: Megaphone, alert: Bell, custom: Sparkles };

function Row({ tile, title, body, className, children }) {
  return (
    <div className={`flex gap-2.5 rounded-[18px] px-3 py-[11px] ${className}`}>
      {tile}
      <div className="min-w-0 flex-1">
        <p className="flex justify-between gap-2 font-semibold"><span className="min-w-0 [overflow-wrap:anywhere]">{title}</span><span className="shrink-0 font-normal opacity-80">now</span></p>
        {body}
        {children}
      </div>
    </div>
  );
}

/**
 * `app` is "host" or "explorer"; `sound` "list" means no push at all;
 * `button` is what the row's button says ("" = none).
 */
export function PushPreview({ app, title, body, todo = "", button = "", sound = "sound", icon = "alert", label = "What they see" }) {
  const Icon = ICONS[icon];
  const shownTitle = title.trim() || "Your title";
  const shownBody = body.trim() || "Your message";
  return (
    <div>
      <p className="flex items-baseline justify-between gap-3"><span className={LABEL}>{label}</span><span className="text-[13px] text-[var(--a-muted)]">{app === "host" ? "Host app" : "Explorer app"}</span></p>
      <div className="mt-1.5 text-sm leading-[18px] text-[var(--a-phone-ink)]">
        {sound === "list" ? <p className={`mb-2 ${HINT}`}>No push. It only shows in their notifications.</p> : (
          <div data-preview="lock" className="mb-2 rounded-[18px] bg-[linear-gradient(155deg,var(--a-phone-sky),var(--a-phone-dusk)_62%,var(--a-phone-night))] p-3">
            <Row className="bg-[var(--a-phone-glass)]" title={shownTitle}
              tile={<span aria-hidden="true" className="grid h-9 w-9 shrink-0 place-items-center rounded-[9px] bg-[var(--a-acc)] text-lg font-bold text-[var(--a-hover-ink)]">M</span>}
              body={<p className="mt-px [overflow-wrap:anywhere]">{lockScreenText(shownBody)}</p>} />
          </div>
        )}
        <div data-preview="bell" className="rounded-[18px] bg-[var(--a-phone-bell)] p-3">
          <Row className="bg-[var(--a-phone-row)]" title={shownTitle}
            tile={<span aria-hidden="true" className="grid h-9 w-9 shrink-0 place-items-center rounded-[9px] bg-[var(--a-phone-tile)] text-[var(--a-phone-mark)]"><Icon className="h-[17px] w-[17px]" /></span>}
            body={<p className="mt-px whitespace-pre-line text-[var(--a-phone-dim)] [overflow-wrap:anywhere]">{shownBody}</p>}>
            {todo.trim() ? <p className="mt-3 whitespace-pre-line text-[var(--a-phone-dim)] [overflow-wrap:anywhere]"><strong className="block font-semibold text-[var(--a-phone-ink)]">What you need to do</strong>{todo.trim()}</p> : null}
            {button.trim() ? <span className="mt-[9px] inline-flex min-h-9 max-w-full items-center rounded-[18px] bg-[var(--a-phone-go)] px-[15px] py-1.5 font-semibold text-[var(--a-phone-go-ink)] [overflow-wrap:anywhere]">{button.trim()}</span> : null}
          </Row>
        </div>
      </div>
    </div>
  );
}
