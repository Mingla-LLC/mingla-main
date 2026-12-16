// #4847 S4 — "Grade on a call": the card's question set in a side panel, in the
// call wording, with each answer saved as source "call" (never over a call or
// panel answer the server already keeps). The card's own Grade box is unchanged.
import { useCallback, useEffect, useState } from "react";
import { Drawer } from "../ui/Drawer";
import { LoadError } from "../ui/LoadError";
import { Skeleton } from "../ui/Skeleton";
import { useToast } from "../../context/ToastContext";
import * as crm from "../../services/crmService";
import { errorWords } from "../../lib/crmModel";

export function CallGradePanel({ recordId, onClose }) {
  const { addToast } = useToast();
  const [pipeline, setPipeline] = useState("hosts");
  const [card, setCard] = useState(null);
  const [error, setError] = useState(null);
  const load = useCallback(async () => {
    setError(null);
    try { setCard(await crm.gradeCard(recordId, "hosts")); setPipeline("hosts"); } catch {
      try { setCard(await crm.gradeCard(recordId, "creators")); setPipeline("creators"); } catch (e) { setError(e); }
    }
  }, [recordId]);
  useEffect(() => { void Promise.resolve().then(load); }, [load]);
  const picked = (q) => (q.answer && typeof q.answer === "object" ? q.answer.key : q.answer) || "";
  const answer = async (q, key) => {
    setCard((c) => c && { ...c, questions: c.questions.map((x) => (x.key === q.key ? { ...x, answer: key } : x)) });
    try { await crm.saveAnswers(recordId, pipeline, { [q.key]: key }, "call"); await load(); } catch (e) { addToast({ variant: "error", title: "That answer wasn’t saved", description: errorWords(e) }); void load(); }
  };
  return (
    <Drawer open onClose={onClose} title="Grade on a call">
      <div data-call-grade="" className="flex min-w-0 flex-col gap-3">
        {error ? <LoadError message={errorWords(error)} onRetry={load} /> : !card ? <Skeleton height={200} rounded="16px" /> : card.needs_icp ? (
          <p className="text-sm text-[var(--color-text-secondary)]">Pick the card's host type first. Its question set gives the questions.</p>
        ) : (
          <>
            <p className="text-sm text-[var(--color-text-secondary)]">Ask in these words. Each answer is saved as given on a call. Grade {card.grade || "not set yet"}.</p>
            {(card.questions || []).map((q) => (
              <label key={q.key} className="grid gap-1 text-sm" data-call-question={q.key}>
                <span className="font-medium text-[var(--color-text-primary)]">{q.call_wording || q.form_wording}</span>
                <select value={picked(q)} onChange={(e) => e.target.value && answer(q, e.target.value)} className="h-11 rounded-xl border border-[var(--a-line)] bg-[var(--color-background-primary)] px-3 text-sm">
                  {!picked(q) && <option value="">Answer</option>}
                  {(q.answers || []).map((a) => <option key={a.key} value={a.key}>{a.shown || a.label}</option>)}
                </select>
              </label>
            ))}
          </>
        )}
      </div>
    </Drawer>
  );
}
