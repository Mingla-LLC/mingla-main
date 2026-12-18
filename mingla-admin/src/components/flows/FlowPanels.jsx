// #4847 S4 — the Flows side panels. They open beside the builder (or any Flows
// tab), stack up to the workspace's limit, and keep what is typed, exactly like
// Work's panels: the shell draws them (components/ui/WorkspacePanels.jsx) and
// SidePanel hands the five Flows kinds to this file.
//
//   flowpanel:host-types       Host types: rename, retire, + New host type (the Grading screens, unchanged)
//   flowpanel:new-host-type    a new host type and its question set side by side
//   flowpanel:calendars        Calendars: who takes calls, hours, length, notice, daily cap
//   qset:<rubric id>           one question set: questions, answers, points, cut-offs, rules
//   flowauto:<flow id>         one flow's automations: steps, stop rules, save and turn on
//   response:<response id>     one response (see ResponsePanel)
//
// Roles are the server's, per area: Website for flows, CRM for question sets
// and host types, owners and admins for calendars. A panel never decides.
import { useCallback, useMemo, useState } from "react";
import { Drawer } from "../ui/Drawer";
import { Button } from "../ui/Button";
import { LoadError } from "../ui/LoadError";
import { Skeleton } from "../ui/Skeleton";
import { EmbeddedPageContext } from "../layout/embeddedPage";
import { useAuth } from "../../context/AuthContext";
import { GradingSection } from "../../pages/GradingPage";
import { BookingCards } from "../../pages/BookingSettingsPage";
import { AutomationsTab } from "../forms/AutomationsTab";
import { ReadOnlyHint } from "../forms/formsUi";
import { useServerRead } from "../../hooks/useServerRead";
import { kindsOf, normalizeStops } from "../../lib/flowModel";
import { detailKeys, flowPanelAllowed } from "../../lib/flowsModel";
import { formsErrorWords, getAutomation, getForm, getSchedulerProfiles } from "../../services/formsService";
import { ResponsePanel } from "./ResponsePanel";

/** The Grading body in a panel: the same screens, with the page header left out. */
function GradingInPanel({ tab, rubricId = "", openAdd = false }) {
  const [params, setParams] = useState(() => new URLSearchParams(openAdd ? "new=1" : ""));
  const set = (patch) => setParams((cur) => {
    const q = new URLSearchParams(cur);
    for (const [k, v] of Object.entries(patch)) { if (v == null || v === "") q.delete(k); else q.set(k, v); }
    return q;
  });
  return (
    <EmbeddedPageContext.Provider value={true}>
      <div data-flow-grading-panel="" className="min-w-0">
        <GradingSection tab={tab} params={params} set={set} rubricId={rubricId} />
      </div>
    </EmbeddedPageContext.Provider>
  );
}

/** A flow's automations (the same steps, stop rules and Save and turn on as the Forms builder; automations.form_id is the flow). */
function FlowAutomations({ flowId, onClose }) {
  const load = useCallback(async () => {
    const [f, a, schedulers] = await Promise.all([getForm(flowId), getAutomation(flowId), getSchedulerProfiles().catch(() => [])]);
    return { f, a, schedulers: Array.isArray(schedulers) ? schedulers : [] };
  }, [flowId]);
  const read = useServerRead(load);
  const [flow, setFlow] = useState(null);
  const [stops, setStops] = useState(null);
  const [auto, setAuto] = useState(null);
  const [meta, setMeta] = useState(null);
  // A new read fills the editor once (state adjusted while rendering, not in an effect).
  const [loadedFrom, setLoadedFrom] = useState(null);
  if (read.data && read.data !== loadedFrom) {
    setLoadedFrom(read.data);
    setFlow(read.data.a.draft || { v: 1, steps: [] });
    setStops(normalizeStops(read.data.a.stops));
    setAuto(read.data.a);
    setMeta({ form: read.data.f.form });
  }
  const kinds = useMemo(() => kindsOf(flow), [flow]);
  // The flow's automations read the person's details, so they see the About you fields as the form's fields.
  const def = useMemo(() => {
    const draft = read.data?.f?.draft || {};
    const details = (draft.steps || []).find((s) => s.type === "details");
    const audience = read.data?.f?.form?.audience;
    return { ...draft, audience, fields: (detailKeys(details?.fields).length ? detailKeys(details?.fields) : ["name", "whatsapp", "email"]).map((k) => ({ key: k, type: k === "email" ? "email" : "text", label: k })), routing: { card: { on: audience === "host" || audience === "creator", pipeline: audience === "creator" ? "creators" : "hosts" } } };
  }, [read.data]);
  if (read.status === "loading") return <Skeleton height={320} rounded="16px" />;
  if (read.status === "error") return <LoadError message={formsErrorWords(read.error)} onRetry={read.retry} />;
  if (!flow || !stops || !meta) return <Skeleton height={320} rounded="16px" />;
  const canEdit = Boolean(read.data.f.form.can_edit);
  return (
    <div data-flow-automations="" className="min-w-0 space-y-3">
      {!canEdit && <ReadOnlyHint />}
      <AutomationsTab
        form={read.data.f.form} def={def} canEdit={canEdit} flow={flow} setFlow={setFlow} stops={stops} setStops={setStops}
        kinds={kinds} auto={auto} setMeta={setMeta} schedulers={read.data.schedulers}
        reloadAuto={async () => { const a = await getAutomation(flowId); setAuto(a); setFlow(a.draft); setStops(normalizeStops(a.stops)); }}
      />
      <Button variant="secondary" onClick={onClose}>Close</Button>
    </div>
  );
}

/** What a Flows side panel is called, for the header and the panel bar. */
function flowPanelTitle(side) {
  if (side.kind === "qset") return "Question set";
  if (side.kind === "response") return "Response";
  if (side.kind === "flowauto") return "Automations";
  return { "host-types": "Host types", "new-host-type": "New host type", calendars: "Calendars" }[side.id] || "Flows";
}

export function FlowSidePanel({ side, onClose, onOpenSide = null }) {
  // #4820: flowpanel:calendars is owners and admins only; anyone else gets nothing (not an error panel).
  const { access } = useAuth();
  if (!flowPanelAllowed(side, access)) return null;
  const title = flowPanelTitle(side);
  let body = null;
  if (side.kind === "qset") body = <GradingInPanel tab="rubrics" rubricId={side.id} />;
  else if (side.kind === "response") body = <ResponsePanel responseId={side.id} onOpenSide={onOpenSide} />;
  else if (side.kind === "flowauto") body = <FlowAutomations flowId={side.id} onClose={onClose} />;
  else if (side.id === "calendars") body = <div data-flow-calendars-panel=""><BookingCards /></div>;
  else if (side.id === "new-host-type") {
    // A new host type and its question set side by side: add the type here; its question set opens beside it from the saved row.
    body = (
      <div className="flex min-w-0 flex-col gap-3" data-flow-new-host-type="">
        <p className="text-[13px] text-[var(--color-text-secondary)]">Add the host type, then open its question set beside it. Copy an existing type to start from its questions.</p>
        <GradingInPanel tab="icps" openAdd />
        <div>
          <Button variant="secondary" onClick={() => onOpenSide?.("flowpanel", "host-types")}>Open Host types</Button>
        </div>
      </div>
    );
  } else body = <GradingInPanel tab="icps" />;
  return (
    <Drawer open onClose={onClose} title={title}>
      <div className="flex min-w-0 flex-col gap-3" data-flow-panel={side.kind === "flowpanel" ? side.id : side.kind}>{body}</div>
    </Drawer>
  );
}
