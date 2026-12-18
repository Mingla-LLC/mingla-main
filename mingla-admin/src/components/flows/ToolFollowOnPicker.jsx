// Issue #4847 S10 — Flows › Where it shows › Tool report follow-on: which free tools offer this flow after their report.
// One flow per tool; picking this flow for a tool replaces the one it offered. Every change asks why (tool_follow_on_set).
// The report page offers it only while Flows is on and this flow is live; a card marked Do not contact never gets it.
import { useCallback, useState } from "react";
import { Badge } from "../ui/Badge";
import { LoadError } from "../ui/LoadError";
import { Skeleton } from "../ui/Skeleton";
import { useToast } from "../../context/ToastContext";
import { useServerRead } from "../../hooks/useServerRead";
import { ReasonSheet } from "../work/WorkKit";
import { setToolFollowOn, toolFollowOns } from "../../services/flowsService";
import { formsErrorWords } from "../../services/formsService";
import { toolFollowOnRows } from "../../lib/flowsModel";

export function ToolFollowOnPicker({ form, canEdit }) {
  const { addToast } = useToast();
  const read = useServerRead(useCallback(() => toolFollowOns(), []));
  const [asking, setAsking] = useState(null);   // { tool, name, on }
  if (read.status === "loading") return <Skeleton height={60} />;
  if (read.status === "error") return <LoadError message={formsErrorWords(read.error)} onRetry={read.retry} />;
  const rows = toolFollowOnRows(read.data, form.id);
  const editable = canEdit && read.data?.can_edit !== false;
  return (
    <div className="mt-2 grid gap-1 border-l-2 border-[var(--a-line)] pl-3" data-tool-follow-ons="">
      <p className="text-xs text-[var(--a-text2)]">After its report, a tool offers one flow, with the person's details filled in. Never for a card marked Do not contact.</p>
      {rows.map((r) => (
        <label key={r.tool} data-tool-follow-on={r.tool} className="flex min-h-11 flex-wrap items-center gap-2 text-sm">
          <input type="checkbox" checked={r.mine} disabled={!editable} onChange={(e) => setAsking({ tool: r.tool, name: r.name, on: e.target.checked })} />
          <span className="whitespace-nowrap">{r.name}</span>
          <Badge variant={r.mine ? "live" : "draft"}>{r.mine ? "This flow" : r.other ? "Another flow" : "None"}</Badge>
          <span className="min-w-0 text-xs text-[var(--a-text2)]">{r.words}</span>
        </label>
      ))}
      <ReasonSheet open={!!asking} title={asking?.on ? `Offer this flow after ${asking?.name}` : `Stop offering this flow after ${asking?.name}`}
        intro={asking?.on ? "It replaces any flow this tool offered before." : ""} saveLabel={asking?.on ? "Offer it" : "Stop"}
        onCancel={() => setAsking(null)}
        onSave={async (reason) => {
          try {
            await setToolFollowOn(asking.tool, asking.on ? form.id : null, reason);
            addToast({ variant: "success", title: asking.on ? `Offered after ${asking.name}` : `No longer offered after ${asking.name}` });
            setAsking(null);
            read.retry();
            return "";
          } catch (e) {
            return formsErrorWords(e);
          }
        }} />
    </div>
  );
}
