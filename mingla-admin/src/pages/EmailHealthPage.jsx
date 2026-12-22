// Issue #4962 — Email health: every host's sender health against the lines, and a hold lifted only with
// a written reason. Built from Admin's existing pieces (PageHeader, SectionCard, AlertCard, Badge, Button,
// the --a-* tokens). Full admins only (a page with no access entry needs the admin console); every read
// and write is its own RPC that checks the caller again.
//
// Sections (components/emailHealth/EmailHealthSections.jsx): Today's allowance and Sending addresses,
// Brands (worst first), a brand's detail (rates against the lines, recent campaigns, Sends from, Lift
// hold, audit), Settings (each switch moves Off, Shadow, On and needs a reason), Suppressions.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";

import { AlertCard } from "../components/ui/Card";
import { Button } from "../components/ui/Button";
import { Skeleton } from "../components/ui/Skeleton";
import { PageHeader } from "../components/ui/PageHeader";
import {
  AddressesCard,
  BrandDetail,
  BrandsCard,
  SettingsCard,
  SuppressionsCard,
  TodayCard,
} from "../components/emailHealth/EmailHealthSections";
import { timeAgo } from "../lib/formatters";
import { isMissingFunctionError } from "../lib/systemPages";
import { emailHealthErrorMessage, modeLabel, probationTerms, thresholdLines } from "../lib/emailHealth";
import { getEmailHealthOverview, listEmailDeliverabilitySettings } from "../services/emailHealthService";

export function EmailHealthPage() {
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [notSetUp, setNotSetUp] = useState(false);
  const [overview, setOverview] = useState(null);
  const [settings, setSettings] = useState({ settings: [], audit: [] });
  const [selected, setSelected] = useState(null);
  // #4972 (L): bumped on every successful load, so an open brand detail reads its brand again too.
  const [version, setVersion] = useState(0);

  const load = useCallback(async (spinner = true) => {
    if (spinner) setLoading(true);
    setLoadError(null);
    try {
      const [o, s] = await Promise.all([getEmailHealthOverview(), listEmailDeliverabilitySettings()]);
      if (!mounted.current) return;
      setOverview(o);
      setSettings({ settings: Array.isArray(s?.settings) ? s.settings : [], audit: Array.isArray(s?.audit) ? s.audit : [] });
      setVersion((v) => v + 1);
    } catch (err) {
      if (!mounted.current) return;
      if (isMissingFunctionError(err)) { setNotSetUp(true); return; }
      setLoadError(emailHealthErrorMessage(err));
    } finally {
      if (mounted.current && spinner) setLoading(false);
    }
  }, []);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- load on open, like the other admin pages
  useEffect(() => { load(true); }, [load]);

  const lines = useMemo(() => thresholdLines(settings.settings), [settings.settings]);
  const probation = useMemo(() => probationTerms(settings.settings), [settings.settings]);
  const config = overview?.config || {};
  const heartbeat = overview?.heartbeat || null;
  const selectedRow = (overview?.brands || []).find((b) => b.brand_id === selected) || null;
  const unsent = Array.isArray(overview?.alerts_unsent) ? overview.alerts_unsent : [];
  const stuck = Array.isArray(overview?.stuck_paced) ? overview.stuck_paced : [];

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Email health"
        description={`${heartbeat?.evaluated_at ? `Health check last ran ${timeAgo(heartbeat.evaluated_at)}` : "Health check has not run yet"} · rules in ${modeLabel(config.reputation_mode)} for holds, ${modeLabel(config.pacing_mode)} for pacing · Admin on news.: ${modeLabel(config.news_domain_mode)}`}
        actions={<Button variant="secondary" size="sm" icon={RefreshCw} onClick={() => load(true)}>Refresh</Button>}
      />
      {notSetUp ? (
        <AlertCard variant="warning" title="Email health is not set up in production yet">
          The database update behind this page has not been applied. Nothing else is affected.
        </AlertCard>
      ) : null}
      {loadError ? (
        <AlertCard variant="error" title="Couldn't load Email health" action={<Button variant="secondary" size="sm" onClick={() => load(true)}>Retry</Button>}>{loadError}</AlertCard>
      ) : null}
      {heartbeat?.stale ? <AlertCard variant="warning" title="The health check is late">It has not run for over an hour, so holds and warnings may be behind.</AlertCard> : null}
      {unsent.some((a) => a.overdue) ? <AlertCard variant="warning" title="Some host emails have not gone out">{unsent.filter((a) => a.overdue).length} deliverability notices are waiting to send.</AlertCard> : null}
      {stuck.length > 0 ? <AlertCard variant="warning" title="Some paced sends look stuck">{stuck.length} {stuck.length === 1 ? "campaign has" : "campaigns have"} been going out gradually for over 72 hours.</AlertCard> : null}
      {loading && !overview ? <Skeleton className="h-64 w-full" /> : overview ? (
        <>
          <TodayCard overview={overview} />
          <AddressesCard overview={overview} />
          <BrandsCard overview={overview} lines={lines} selectedId={selected} onSelect={setSelected} />
          {selected ? <BrandDetail key={selected} brandId={selected} row={selectedRow} lines={lines} probationRules={probation} version={version} onChanged={() => load(false)} /> : null}
          <SettingsCard settings={settings.settings} audit={settings.audit} onSaved={() => load(false)} />
          <SuppressionsCard suppressionMode={config.suppression_mode || "off"} byReason={overview?.suppressions?.by_reason} onChanged={() => load(false)} />
        </>
      ) : null}
    </div>
  );
}

