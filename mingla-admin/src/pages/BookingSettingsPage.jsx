// #4820 — Outreach › Booking (#/booking): when people can book a call with
// Mingla, who takes it, and which calendars block a time. Owners and admins
// only: the menu entry and the route are gated in lib/access.js
// (OWNER_ADMIN_PAGES), and every RPC checks scheduler_settings_can_edit again.
import { useCallback } from "react";
import { PageHeader } from "../components/ui/PageHeader";
import { LoadError } from "../components/ui/LoadError";
import { Skeleton } from "../components/ui/Skeleton";
import { SchedulerCard } from "../components/settings/SchedulerSettingsPanel";
import { useServerRead } from "../hooks/useServerRead";
import { getSchedulerSettings } from "../services/schedulerSettingsService";

/** #4847 S4: the calendars themselves, shown by Booking's page, by Flows › Calendars and by the Calendars side panel. */
export function BookingCards() {
  const load = useCallback(() => getSchedulerSettings(), []);
  const read = useServerRead(load);
  const schedulers = Array.isArray(read.data?.schedulers) ? read.data.schedulers : [];
  const eligible = Array.isArray(read.data?.eligible_teammates) ? read.data.eligible_teammates : [];
  return (
    <div className="flex min-w-0 flex-col gap-4" data-booking-cards="">
      {read.status === "loading" && (
        <div aria-busy="true" aria-label="Loading the booking settings" className="flex flex-col gap-4">
          {[0, 1, 2].map((i) => <Skeleton key={i} height={220} />)}
        </div>
      )}
      {read.status === "error" && !read.data && (
        <LoadError title="Couldn’t load the booking settings." message={read.error?.message} onRetry={read.retry} />
      )}
      {read.data && schedulers.map((card) => (
        <SchedulerCard key={`${card.key}:${card.updated_at}`} card={card} eligible={eligible} onReload={read.retry} />
      ))}
    </div>
  );
}

export function BookingSettingsPage() {
  return (
    <div className="flex min-w-0 flex-col gap-6" data-booking-page="">
      <PageHeader
        title="Booking"
        description="When people can book a call with Mingla, who takes it, and which calendars block a time. Saved changes apply to the next person who opens a booking page."
      />
      <BookingCards />
    </div>
  );
}
