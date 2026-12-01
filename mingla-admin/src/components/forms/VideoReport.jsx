// #4238 — the form report's Video section (design board 6): people who saw the
// video card, pressed play, watched 75% or more, and (in a split test) the
// half who got no video, each with how many sent the form, booked a call and
// became a host. Showed up and paying host have no join to a page visit yet;
// the section says so instead of inventing a number.
import { useCallback } from "react";
import { LoadError } from "../ui/LoadError";
import { Skeleton } from "../ui/Skeleton";
import { useServerRead } from "../../hooks/useServerRead";
import { rangeBounds } from "../../lib/formsModel";
import { splitLine, videoDepth, videoReportRows } from "../../lib/videoHeroAdmin";
import { formsErrorWords } from "../../services/formsService";
import { formVideoReport } from "../../services/videoHeroService";
import { Panel } from "./formsUi";

const TH = "whitespace-nowrap border-b border-[var(--a-line)] px-4 py-3 text-left font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-[var(--color-text-tertiary)]";

function Cell({ n, p }) {
  return <td className="px-4 py-3.5 tabular-nums">{n}{p !== null && p !== undefined ? <span className="ml-1.5 text-xs text-[var(--color-text-tertiary)]">{p}%</span> : null}</td>;
}

export function VideoReport({ form, range }) {
  const load = useCallback(() => { const b = rangeBounds(range); return formVideoReport(form.id, b.from, b.to); }, [form.id, range]);
  const { status, data, error, retry } = useServerRead(load);
  return (
    <Panel title="Video" data-video-report="">
      {status === "loading" ? <Skeleton height={160} rounded="12px" /> : status === "error" ? <LoadError message={formsErrorWords(error)} onRetry={retry} /> : (
        <div className="flex flex-col gap-4">
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-sm">
              <thead><tr>{["Visitors", "People", "Sent the form", "Booked a call", "Became a host"].map((h) => <th key={h} className={TH}>{h}</th>)}</tr></thead>
              <tbody>
                {videoReportRows(data).map((r) => (
                  <tr key={r.key} className="border-b border-[var(--a-line)] last:border-0" data-video-row={r.key}>
                    <td className="px-4 py-3.5 font-medium">{r.label}</td>
                    <td className="px-4 py-3.5 tabular-nums">{r.people}</td>
                    <Cell n={r.sent} p={r.sentPct} />
                    <Cell n={r.booked} p={r.bookedPct} />
                    <Cell n={r.host} p={r.hostPct} />
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {splitLine(data) ? <p className="text-sm" data-video-split="">{splitLine(data)} Keep the video if its half books more calls, not just if people watch.</p> : null}
          <div>
            <p className="mb-2 text-[12.5px] font-semibold text-[var(--a-text2)]">How far people watched</p>
            <ol className="flex flex-col gap-2">
              {videoDepth(data).map((d) => (
                <li key={d.key} className="grid grid-cols-[minmax(140px,220px)_minmax(0,1fr)_64px] items-center gap-3 text-sm" data-video-depth={d.key}>
                  <span>{d.label}</span>
                  <span className="h-2 rounded-full bg-[var(--a-soft)]"><span className="block h-2 rounded-full bg-[#eb7825]" style={{ width: `${d.width}%` }} /></span>
                  <span className="text-right tabular-nums">{d.value}{d.pct !== null && d.key !== "played" ? <span className="ml-1 text-xs text-[var(--color-text-tertiary)]">{d.pct}%</span> : null}</span>
                </li>
              ))}
            </ol>
          </div>
          <p className="text-xs text-[var(--color-text-tertiary)]">
            Counted only for visitors who allow analytics, once per visit. A visit is joined to its form send by the form&apos;s own key, then to the booked call, then to the Hosts card reaching Onboarded or Live. Not shown yet: who showed up to the call and who became a paying host, because neither is linked to a page visit today.
          </p>
        </div>
      )}
    </Panel>
  );
}
