// Issue #4847 M48 — the small line tag on a chat (blue Mingla US, green Mingla Nigeria). The short label shows; the
// full name is the title and the screen-reader name.
import { lineTagStyle } from "../../lib/whatsappLines";

export function WhatsAppLineTag({ lineKey, short, label }) {
  if (!lineKey) return null;
  return (
    <span data-wa-line-tag={lineKey} title={label || undefined} aria-label={label || undefined} style={lineTagStyle(lineKey)}
      className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[5px] px-1.5 py-px text-[10.5px] font-bold">
      <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-current" />
      {short || String(lineKey).toUpperCase()}
    </span>
  );
}
