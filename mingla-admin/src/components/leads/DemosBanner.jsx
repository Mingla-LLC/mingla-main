// #4571 W4 — the Hosts board banner: "N demo bookings aren't on a host card
// yet" (#4847 M47 words; Review opens Demos to link itself), from crm_demo_inbox_count (the same rule and limit as Demos to link,
// so the two numbers agree). Nothing shows when every demo is linked; a failed
// check says so with Retry, never a silent zero.
import { useCallback, useEffect, useState } from "react";
import { Flag } from "lucide-react";
import { AlertCard } from "../ui/Card";
import { Button } from "../ui/Button";
import { demoInboxCount } from "../../services/crmService";
import { DEMOS_TO_LINK_HREF, bannerWords } from "./demoLinkModel";
import { useAuth } from "../../context/AuthContext";
import { canOpenPage } from "../../lib/access";

export function DemosBanner({ compact = false }) {
  // #4820: owners and admins also get the Booking settings link.
  const { access } = useAuth();
  const canBooking = canOpenPage(access, "booking");
  const [state, setState] = useState({ status: "loading", count: 0 });
  const load = useCallback(async () => {
    setState((s) => ({ ...s, status: "loading" }));
    try {
      const count = await demoInboxCount();
      setState({ status: "ready", count: Number(count) || 0 });
    } catch (error) {
      console.error("[crm] demo inbox count failed:", error?.token || error?.message || error);
      setState({ status: "error", count: 0 });
    }
  }, []);
  useEffect(() => { void load(); }, [load]);
  if (state.status === "error" && compact) {
    // #4847 P9: Work › Pipeline keeps the notice to one line.
    return (
      <p role="alert" data-demos-banner="error" className="flex h-9 min-w-0 shrink-0 items-center gap-2 rounded-lg border-[1.5px] border-[var(--a-rule)] px-2.5 text-[12.5px]">
        <span className="min-w-0 truncate">Couldn’t check for demos that need linking.</span>
        <button type="button" onClick={load} className="shrink-0 whitespace-nowrap font-semibold underline">Retry</button>
      </p>
    );
  }
  if (state.status === "error") {
    return (
      <AlertCard variant="warning" title="Couldn't check for booked demos that need linking"
        action={<Button variant="secondary" size="sm" className="min-h-11" onClick={load}>Retry</Button>}>
        Demos to link in Leads still lists them.
      </AlertCard>
    );
  }
  const words = state.status === "ready" ? bannerWords(state.count) : "";
  if (!words) return null;
  if (compact) {
    // #4847 P9 (S3.3): one line with an orange left edge, its link at the end.
    return (
      <p role="note" data-demos-banner={state.count} className="flex h-9 min-w-0 shrink items-center gap-2 rounded-lg border-l-[3px] border-[var(--a-acc)] bg-[var(--a-sched-bg)] pl-2.5 pr-1 text-[12.5px] text-[var(--a-sched-ink)]">
        <Flag aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
        <b title="They came in from the scheduler, and Mingla could not be sure which host they belong to." className="min-w-0 truncate">{words}</b>
        <a href={DEMOS_TO_LINK_HREF} className="inline-flex h-7 shrink-0 items-center whitespace-nowrap rounded-md px-2 font-semibold underline">Review</a>
      </p>
    );
  }
  return (
    <div role="note" data-demos-banner={state.count} className="flex min-w-0 flex-wrap items-center gap-3 rounded-xl bg-[var(--a-sched-bg)] px-4 py-3 text-[var(--a-sched-ink)]">
      <Flag aria-hidden="true" className="h-4 w-4 shrink-0" />
      <div className="min-w-0 flex-1">
        <b className="text-[14px]">{words}</b>
        <p className="text-[12.5px]">They came in from the scheduler, and Mingla could not be sure which host they belong to.</p>
      </div>
      <a href={DEMOS_TO_LINK_HREF} className="inline-flex min-h-11 items-center rounded-lg border border-current px-3 text-[13px] font-semibold hover:opacity-80">Review demo bookings</a>
      {canBooking && <a href="#/booking" data-booking-settings-link="" className="inline-flex min-h-11 items-center whitespace-nowrap text-[13px] font-semibold underline hover:opacity-80">Booking settings</a>}
    </div>
  );
}
