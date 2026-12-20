// Issue #4959 §5.3 row 2 — Email / Text / Both. A radiogroup: arrow keys move the choice; the selected thumb slides
// (180 ms, off under reduced motion). `disabledIds` locks choices (a scheduled email being edited keeps its channel).
import { useRef } from "react";
import { Layers, Mail, MessageSquare } from "lucide-react";

const CHANNELS = [
  { id: "email", label: "Email", icon: Mail },
  { id: "text", label: "Text", icon: MessageSquare },
  { id: "both", label: "Both", icon: Layers },
];

export function ChannelSwitch({ value, onChange, disabledIds = [], label = "Send as" }) {
  const refs = useRef({});
  const index = Math.max(CHANNELS.findIndex((c) => c.id === value), 0);
  const enabled = CHANNELS.filter((c) => !disabledIds.includes(c.id));
  function move(step) {
    if (!enabled.length) return;
    const at = Math.max(enabled.findIndex((c) => c.id === value), 0);
    const next = enabled[(at + step + enabled.length) % enabled.length];
    onChange?.(next.id);
    refs.current[next.id]?.focus?.();
  }
  return (
    <div
      role="radiogroup"
      aria-label={label}
      data-channel-switch={value}
      onKeyDown={(event) => {
        if (event.key === "ArrowRight" || event.key === "ArrowDown") { event.preventDefault(); move(1); }
        if (event.key === "ArrowLeft" || event.key === "ArrowUp") { event.preventDefault(); move(-1); }
      }}
      className="relative inline-grid h-8 shrink-0 grid-cols-3 items-center rounded-[9px] bg-[var(--gray-100)] p-0.5"
    >
      <span
        aria-hidden="true"
        className="absolute bottom-0.5 left-0.5 top-0.5 w-[calc((100%-4px)/3)] rounded-[7px] bg-[var(--color-background-primary)] shadow-[var(--shadow-sm)] transition-transform duration-[180ms] ease-[cubic-bezier(.2,.8,.2,1)] motion-reduce:transition-none"
        style={{ transform: `translateX(${index * 100}%)` }}
      />
      {CHANNELS.map((channel) => {
        const Icon = channel.icon;
        const selected = channel.id === value;
        const disabled = disabledIds.includes(channel.id);
        return (
          <button
            key={channel.id}
            ref={(node) => { refs.current[channel.id] = node; }}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={selected ? 0 : -1}
            disabled={disabled}
            onClick={() => onChange?.(channel.id)}
            data-channel={channel.id}
            className={`relative z-[1] inline-flex h-7 items-center justify-center gap-1.5 whitespace-nowrap rounded-[7px] px-2.5 text-xs ${selected ? "font-semibold text-[var(--color-text-primary)]" : "font-medium text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]"} disabled:cursor-not-allowed disabled:opacity-45`}
          >
            <Icon className="h-3.5 w-3.5" aria-hidden="true" />
            {channel.label}
          </button>
        );
      })}
    </div>
  );
}
