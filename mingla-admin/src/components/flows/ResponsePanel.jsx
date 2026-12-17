// #4847 S4 — one Flows response in a side panel: who, the grade, the path they
// took, their answers, the timeline, the ad they came from, and the card.
//
// "Make a card (prefilled)" makes a card from what they gave (the same fields
// as Unfinished's Add to Hosts pipeline) and links the response to it; "Link to
// a card" links it to a card that already exists. Both are CRM-area writes the
// server checks again. A response that already has a card shows it instead.
import { useCallback, useState } from "react";
import { ExternalLink, Link2, UserPlus } from "lucide-react";
import { Button } from "../ui/Button";
import { Badge } from "../ui/Badge";
import { LoadError } from "../ui/LoadError";
import { Skeleton } from "../ui/Skeleton";
import { useToast } from "../../context/ToastContext";
import { useServerRead } from "../../hooks/useServerRead";
import { formatDateTime } from "../../lib/formatters";
import { sessionCardFields } from "../../lib/formsModel";
import { entryWord, responseAnswerLines, responsePathWords, responseStateWord, responseStepWord, responseWho } from "../../lib/flowsModel";
import { getResponse } from "../../services/flowsService";
import { formsErrorWords, linkFormSessionRecord } from "../../services/formsService";
import { createRecord, newRequestKey } from "../../services/crmService";
import { CardPicker } from "../messages/CardPicker";

const LINK = "inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold text-[var(--color-text-primary)] underline-offset-2 hover:underline";

export function ResponsePanel({ responseId, onOpenSide = null }) {
  const { addToast } = useToast();
  const load = useCallback(() => getResponse(responseId), [responseId]);
  const read = useServerRead(load);
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);
  const r = read.data;

  if (read.status === "loading") return <div data-response-loading=""><Skeleton height={280} rounded="16px" /></div>;
  if (read.status === "error" && !r) return <LoadError message={formsErrorWords(read.error)} onRetry={read.retry} />;
  if (!r) return null;

  const pipeline = r.lead_label === "creator" ? "creators" : "hosts";
  const canLink = Boolean(r.session_id);
  const makeCard = async () => {
    setBusy(true);
    try {
      const res = await createRecord(pipeline, { ...sessionCardFields({ name: r.name, phone: r.phone_e164, email: r.email }), source: "flow" }, newRequestKey());
      const record = res?.status === "duplicate" ? res.existing : res?.record;
      if (!record?.id) throw new Error("The server did not return the card.");
      if (canLink) await linkFormSessionRecord(r.session_id, record.id);
      addToast({ variant: res?.status === "duplicate" ? "info" : "success", title: res?.status === "duplicate" ? "They were already on a card: linked to it" : "Made a card" });
      read.retry();
    } catch (e) {
      addToast({ variant: "error", title: "Couldn't make the card", description: formsErrorWords(e) });
    } finally { setBusy(false); }
  };
  const linkTo = async (card) => {
    await linkFormSessionRecord(r.session_id, card.id);
    addToast({ variant: "success", title: "Linked to the card" });
    setPicking(false);
    read.retry();
  };

  return (
    <div data-response-panel={r.response_id} className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="min-w-0 break-words text-[17px] font-semibold text-[var(--color-text-primary)]">{responseWho(r)}</h3>
        <Badge variant={r.state === "finished" && !r.did_not_book ? "live" : "draft"}>{responseStateWord(r)}</Badge>
        {r.grade && <Badge variant="info">Grade {r.grade}</Badge>}
        {r.came_back && <Badge variant="info">Came back</Badge>}
      </div>
      <p className="text-sm text-[var(--color-text-secondary)]">{r.flow_name} · {entryWord(r.entry_point) || "Unknown start"}{responseStepWord(r) ? ` · Last step: ${responseStepWord(r)}` : ""}</p>

      <section aria-label="Contact" className="grid gap-1 text-sm">
        {r.phone_e164 && <p><span className="text-[var(--color-text-tertiary)]">WhatsApp </span>{r.phone_e164}</p>}
        {r.email && <p className="break-all"><span className="text-[var(--color-text-tertiary)]">Email </span>{r.email}</p>}
        {!r.phone_e164 && !r.email && <p className="text-[var(--color-text-tertiary)]">No contact details were given.</p>}
      </section>

      <section aria-label="Their card" className="flex flex-wrap items-center gap-2" data-response-card="">
        {r.crm_record_id ? (
          <button type="button" className={LINK} onClick={() => onOpenSide?.(r.card_pipeline === "creators" ? "creator" : "host", r.crm_record_id)}>
            <ExternalLink aria-hidden="true" className="h-4 w-4" /> Open their card
          </button>
        ) : (
          <>
            <Button size="sm" icon={UserPlus} loading={busy} onClick={makeCard}>Make a card</Button>
            <Button size="sm" variant="secondary" icon={Link2} disabled={!canLink} title={canLink ? undefined : "This response has no saved session to link"} onClick={() => setPicking(true)}>Link to a card</Button>
          </>
        )}
      </section>

      <section aria-label="Answers">
        <h4 className="mb-1 text-[12.5px] font-semibold uppercase tracking-wide text-[var(--color-text-tertiary)]">Answers</h4>
        {/* Final test P2-3: each question in its own words and the answer they chose, never the stored JSON. */}
        {responseAnswerLines(r).length ? (
          <dl className="grid gap-2 text-sm" data-answer-lines="">
            {responseAnswerLines(r).map((line, i) => (
              <div key={`${line.question}-${i}`} className="min-w-0"><dt className="break-words text-[var(--color-text-tertiary)]">{line.question}</dt><dd className="break-words">{line.answer}</dd></div>
            ))}
          </dl>
        ) : <p className="text-sm text-[var(--color-text-tertiary)]">No answers yet.</p>}
      </section>

      {/* #4847 retest P2-B: the path in words from the server (step titles), never step ids. */}
      {responsePathWords(r).length > 0 && (
        <section aria-label="Path">
          <h4 className="mb-1 text-[12.5px] font-semibold uppercase tracking-wide text-[var(--color-text-tertiary)]">Path</h4>
          <p className="break-words text-sm">{responsePathWords(r).join(" → ")}</p>
        </section>
      )}

      <section aria-label="Timeline">
        <h4 className="mb-1 text-[12.5px] font-semibold uppercase tracking-wide text-[var(--color-text-tertiary)]">Timeline</h4>
        <ol className="grid gap-1 text-sm">
          {(r.timeline || []).map((t, i) => <li key={`${t.what}-${i}`} className="flex flex-wrap gap-x-2"><span className="tabular-nums text-[var(--color-text-tertiary)]">{t.at ? formatDateTime(t.at) : ""}</span><span>{t.what}</span></li>)}
        </ol>
      </section>

      <section aria-label="Ad events">
        <h4 className="mb-1 text-[12.5px] font-semibold uppercase tracking-wide text-[var(--color-text-tertiary)]">Where they came from</h4>
        <p className="break-words text-sm">{[r.click_source, r.utm_source, r.utm_campaign].filter(Boolean).join(" · ") || "No ad on this response."}</p>
      </section>

      <CardPicker open={picking} title="Link to a card" onClose={() => setPicking(false)} onPick={linkTo} />
    </div>
  );
}
