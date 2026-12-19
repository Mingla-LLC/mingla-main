// Issue #4959 §5.3.1 — the text preview: a phone with the thread "Mingla", one grey bubble with the text as Maya
// would get it (her first name, the footer for her country's route) and a time. Chips under the phone switch the
// sample country among those reached, which changes the footer and the count.
import { useState } from "react";
import { countryName, previewText, textMeter } from "../../lib/textMessage";

export function TextPreview({ body, estimate }) {
  const countries = (estimate?.by_country || []).length
    ? estimate.by_country
    : [{ country: "NG", route: "termii" }];
  const [picked, setPicked] = useState(null);
  const sample = countries.find((c) => c.country === picked) || countries[0];
  const text = previewText(body || "Mingla: …", sample.route);
  const meter = textMeter(body, [sample.route]);
  const via = sample.route === "termii" ? "Termii" : sample.route === "toll_free" ? "Toll-free" : "Mingla Marketing";
  return (
    <div className="flex min-h-0 flex-col items-center gap-3" data-text-preview>
      <div className="w-[300px] max-w-full rounded-[36px] border-[10px] border-[var(--gray-900)] bg-[var(--color-background-primary)] shadow-[var(--shadow-sm)] dark:border-[var(--gray-200)]">
        <div className="flex items-center justify-between px-5 pt-2 text-[11px] font-semibold text-[var(--color-text-primary)]" aria-hidden="true">
          <span>10:04</span><span>●●●</span>
        </div>
        <div className="border-b border-[var(--gray-200)] py-2 text-center">
          <span className="mx-auto mb-1 grid h-8 w-8 place-items-center rounded-full bg-[var(--gray-200)] text-xs font-semibold text-[var(--color-text-secondary)]" aria-hidden="true">M</span>
          <p className="text-xs font-semibold text-[var(--color-text-primary)]">Mingla</p>
        </div>
        <div className="flex min-h-[320px] flex-col justify-start gap-1 px-3 py-4">
          <div className="max-w-[78%] whitespace-pre-wrap break-words rounded-[18px] bg-[var(--gray-100)] px-3 py-2 text-[15px] leading-[1.35] text-[var(--color-text-primary)]" data-text-bubble>
            {text}
          </div>
          <p className="pl-1 text-[11px] text-[var(--color-text-tertiary)]">Today 10:04</p>
        </div>
      </div>
      <div className="flex flex-wrap justify-center gap-1.5" role="group" aria-label="Preview country">
        {countries.map((c) => (
          <button
            key={c.country}
            type="button"
            aria-pressed={c.country === sample.country}
            onClick={() => setPicked(c.country)}
            className={`h-7 whitespace-nowrap rounded-full border px-2.5 text-xs ${c.country === sample.country ? "border-[var(--color-text-primary)] font-semibold text-[var(--color-text-primary)]" : "border-[var(--gray-300)] text-[var(--color-text-secondary)]"}`}
          >
            {countryName(c.country)} · {c.route === "termii" ? "Termii" : c.route === "toll_free" ? "Toll-free" : "Mingla Marketing"}
          </button>
        ))}
      </div>
      <p className="text-xs text-[var(--color-text-tertiary)]">{countryName(sample.country)} via {via} · {meter.label}</p>
    </div>
  );
}
