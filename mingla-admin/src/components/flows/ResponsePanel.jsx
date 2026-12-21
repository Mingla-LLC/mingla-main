// #4847 S4, M60 — one response in a side panel: who, the grade, the path they took, their answers, the timeline,
// the ad they came from, and their card.
//
// "Their card" follows the server's card_links state (the one owner of a response's card):
//   on_card        the card chip, Open card, Not their card
//   two_match      a row per card that holds their details; a person picks (Link to this one)
//   needs_grading  the Grade block: ICP, one select per question, country and city, Save grading, and Make a card
//                  (enabled only when nothing is missing; the server checks again and makes it through its one maker)
//   response_only  this source links to cards but never makes one: Link to a card, or Grade and make a card
//   test / no_details as before
// Every action waits for the server and reads the response again; nothing is toasted before the server answers.
import { useCallback, useEffect, useMemo, useState } from "react";
import { ExternalLink, Link2, UserPlus } from "lucide-react";
import { Button } from "../ui/Button";
import { Badge } from "../ui/Badge";
import { LoadError } from "../ui/LoadError";
import { Skeleton } from "../ui/Skeleton";
import { Select } from "../ui/Input";
import { useToast } from "../../context/ToastContext";
import { useServerRead } from "../../hooks/useServerRead";
import { formatDateTime } from "../../lib/formatters";
import { countryChoices, entryWord, takeOpenAtGrade, parseResponsePanelId, responseAnswerLines, responsePathWords, responseStateWord, responseStepWord, responseWho } from "../../lib/flowsModel";
import { gradeResponse, getResponse, linkResponseCard, makeResponseCard, unlinkResponseCard } from "../../services/flowsService";
import { formsErrorWords } from "../../services/formsService";
import { newRequestKey } from "../../services/crmService";
import { CardPicker } from "../messages/CardPicker";
import { BookingLine } from "../leads/BookingLine";

const LINK = "inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold text-[var(--color-text-primary)] underline-offset-2 hover:underline";
const H4 = "mb-1 text-[12.5px] font-semibold uppercase tracking-wide text-[var(--color-text-tertiary)]";
/** How the response came to be on its card, in words: made from it, picked by a person, or the same email, phone, handle or link. */
export function cardLinkWords(r) {
  if (r?.matched_on === "made") return "Made from this response.";
  if (r?.by_hand) return "Linked by hand.";
  if (r?.matched_on) return `Same ${r.matched_on === "door" ? "link" : r.matched_on}.`;
  return "Made from this response.";
}
const FROM_WORDS = Object.freeze({ answers: "From their answers", tool: "From the tool", profile: "From their profile" });

/** "{name} · {Hosts|Creators} · {stage} · {owner or Up for grabs} · Grade {A–D}". */
export function cardChipWords(card) {
  if (!card) return "";
  return [card.name, card.pipeline === "creators" ? "Creators" : "Hosts", card.stage_label || card.stage, card.owner || "Up for grabs",
    card.grade ? `Grade ${card.grade}` : "Not graded"].filter(Boolean).join(" · ");
}

/** What is still missing in the Grade block, from what is picked now. */
export function gradeMissing(grading, pick) {
  if (!grading) return [];
  const out = [];
  if (!pick.icp) out.push("icp");
  for (const q of grading.questions || []) if (!pick.answers[q.key]) out.push(q.key);
  if (!pick.regionId) out.push("city");
  return out;
}

export function ResponsePanel({ responseId, onOpenSide = null }) {
  const { addToast } = useToast();
  const { source: given, id } = parseResponsePanelId(responseId);
  const load = useCallback(() => getResponse(id, given), [id, given]);
  const read = useServerRead(load);
  const [busy, setBusy] = useState("");
  const [picking, setPicking] = useState(false);
  const [grading, setGrading] = useState(() => takeOpenAtGrade(responseId));
  const r = read.data;

  if (read.status === "loading") return <div data-response-loading=""><Skeleton height={280} rounded="16px" /></div>;
  if (read.status === "error" && !r) return <LoadError message={formsErrorWords(read.error)} onRetry={read.retry} />;
  if (!r) return null;
  const source = r.source || given || "form_submissions";
  // A booking made inside a flow response opens as that response: act on the id the server answered with.
  const rid = r.response_id || id;
  const state = r.card_state || (r.crm_record_id ? "on_card" : "response_only");
  const openCard = (card) => onOpenSide?.(card.pipeline === "creators" ? "creator" : "host", card.id);

  const run = async (what, fn, fail) => {
    setBusy(what);
    try { return await fn(); }
    catch (e) { addToast({ variant: "error", title: fail, description: formsErrorWords(e) }); return null; }
    finally { setBusy(""); }
  };
  const linkTo = async (card) => {
    const res = await run(`link:${card.id}`, () => linkResponseCard(source, rid, card.id), "Couldn't link the card");
    if (!res) return;
    addToast({ variant: "success", title: `Linked to ${card.name}` });
    setPicking(false);
    read.retry();
  };
  const unlink = async () => {
    const res = await run("unlink", () => unlinkResponseCard(source, rid), "Couldn't link the card");
    if (!res) return;
    addToast({ variant: "info", title: res.card_state === "on_card" ? `Still on ${res.card?.name || "a card"}: it holds their details` : "Not linked to that card" });
    read.retry();
  };

  return (
    <div data-response-panel={r.response_id} data-response-source={source} className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="min-w-0 break-words text-[17px] font-semibold text-[var(--color-text-primary)]">{responseWho(r)}</h3>
        <Badge variant={r.state === "finished" && !r.did_not_book ? "live" : "draft"}>{responseStateWord(r)}</Badge>
        {r.grade && <Badge variant="info">Grade {r.grade}</Badge>}
        {r.came_back && <Badge variant="info">Came back</Badge>}
      </div>
      <p className="text-sm text-[var(--color-text-secondary)]">{r.flow_name || r.source_label} · {entryWord(r.entry_point) || r.source_label || "Unknown start"}{responseStepWord(r) ? ` · Last step: ${responseStepWord(r)}` : ""}</p>

      <section aria-label="Contact" className="grid gap-1 text-sm">
        {r.phone_e164 && <p><span className="text-[var(--color-text-tertiary)]">WhatsApp </span>{r.phone_e164}</p>}
        {r.email && <p className="break-all"><span className="text-[var(--color-text-tertiary)]">Email </span>{r.email}</p>}
        {!r.phone_e164 && !r.email && <p className="text-[var(--color-text-tertiary)]">No contact details were given.</p>}
      </section>

      <section aria-label="Their card" data-response-card={state} className="flex min-w-0 flex-col gap-2">
        <h4 className={H4}>Their card</h4>
        {state === "on_card" && r.card && (
          <div data-card-chip={r.card.id} className="flex min-w-0 flex-col gap-2 rounded-xl border-[1.5px] border-[var(--a-rule)] p-3">
            <p className="break-words text-sm font-semibold text-[var(--color-text-primary)]">{cardChipWords(r.card)}</p>
            <p className="text-[12px] text-[var(--color-text-tertiary)]">{cardLinkWords(r)}</p>
            <div className="flex flex-wrap gap-2">
              <button type="button" className={LINK} onClick={() => openCard(r.card)}><ExternalLink aria-hidden="true" className="h-4 w-4" /> Open card</button>
              <Button size="sm" variant="secondary" loading={busy === "unlink"} disabled={!!busy} onClick={unlink}>Not their card</Button>
            </div>
          </div>
        )}
        {state === "two_match" && (
          <div data-two-match="" className="flex min-w-0 flex-col gap-2">
            <p className="text-sm text-[var(--color-text-secondary)]">Both hold this person&apos;s {r.email ? "email" : "phone"}. Pick the right one.</p>
            {(r.candidates || []).map((c) => (
              <div key={c.id} data-candidate={c.id} className="flex min-w-0 flex-wrap items-center gap-2 rounded-lg border border-[var(--a-line)] p-2.5">
                <span className="min-w-0 flex-1 break-words text-sm">{cardChipWords(c)}</span>
                <Button size="sm" loading={busy === `link:${c.id}`} disabled={!!busy} onClick={() => linkTo(c)}>Link to this one</Button>
                <button type="button" className={LINK} onClick={() => openCard(c)}>Open</button>
              </div>
            ))}
          </div>
        )}
        {state === "response_only" && (
          <p className="text-sm text-[var(--color-text-secondary)]">This {source === "form_submissions" || source === "form_sessions" ? "flow" : "source"} links to cards but never makes one.</p>
        )}
        {state === "test" && <p className="text-sm text-[var(--color-text-tertiary)]">This is a test response. It never goes on a card.</p>}
        {state === "no_details" && <p className="text-sm text-[var(--color-text-tertiary)]">No email, phone or handle to find a card by.</p>}
        {(state === "needs_grading" || (state === "response_only" && grading)) && r.grading && (
          <GradeBlock key={`${r.grading.icp || ""}|${r.grading.city?.region_id || ""}`} r={r} source={source} id={rid} busy={busy} run={run}
            onSaved={(words) => { if (words) addToast({ variant: "success", title: words }); read.retry(); }} onMade={(res) => {
              if (res.made) addToast({ variant: "success", title: "Made a graded card and linked this response" });
              else if (res.state === "on_card") addToast({ variant: "info", title: `They were already on ${res.card?.name || "a card"}: linked` });
              setGrading(false);
              read.retry();
            }} />
        )}
        {state !== "on_card" && state !== "test" && (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" icon={Link2} disabled={!!busy} onClick={() => setPicking(true)}>Link to a card</Button>
            {state === "response_only" && !grading && r.grading && <Button size="sm" variant="secondary" icon={UserPlus} disabled={!!busy} onClick={() => setGrading(true)}>Grade and make a card</Button>}
          </div>
        )}
      </section>

      {r.booking && (
        <section aria-label="Booking">
          <h4 className={H4}>Booking</h4>
          {/* #4339's booking line, kept from the retired Leads drawer: the call, its status, city, social, website. */}
          {r.booking && <BookingLine booking={r.booking} />}
        </section>
      )}

      <section aria-label="Answers">
        <h4 className={H4}>Answers</h4>
        {responseAnswerLines(r).length ? (
          <dl className="grid gap-2 text-sm" data-answer-lines="">
            {responseAnswerLines(r).map((line, i) => (
              <div key={`${line.question}-${i}`} className="min-w-0"><dt className="break-words text-[var(--color-text-tertiary)]">{line.question}</dt><dd className="break-words">{line.answer}</dd></div>
            ))}
          </dl>
        ) : <p className="text-sm text-[var(--color-text-tertiary)]">No answers yet.</p>}
      </section>

      {responsePathWords(r).length > 0 && (
        <section aria-label="Path">
          <h4 className={H4}>Path</h4>
          <p className="break-words text-sm">{responsePathWords(r).join(" → ")}</p>
        </section>
      )}

      <section aria-label="Timeline">
        <h4 className={H4}>Timeline</h4>
        <ol className="grid gap-1 text-sm">
          {(r.timeline || []).map((t, i) => <li key={`${t.what}-${i}`} className="flex flex-wrap gap-x-2"><span className="tabular-nums text-[var(--color-text-tertiary)]">{t.at ? formatDateTime(t.at) : ""}</span><span>{t.what}</span></li>)}
        </ol>
      </section>

      <section aria-label="Ad events">
        <h4 className={H4}>Where they came from</h4>
        <p className="break-words text-sm">{[r.click_source, r.utm_source, r.utm_campaign].filter(Boolean).join(" · ") || r.source_label || "No ad on this response."}</p>
      </section>

      <CardPicker open={picking} title="Link to a card" onClose={() => setPicking(false)} onPick={linkTo} />
    </div>
  );
}

/** The Grade block: everything the card is graded on, saved through the server's grader. */
function GradeBlock({ r, source, id, busy, run, onSaved, onMade }) {
  const g = r.grading;
  const [pick, setPick] = useState(() => ({
    icp: g.icp || "",
    answers: Object.fromEntries((g.questions || []).filter((q) => q.answer).map((q) => [q.key, q.answer])),
    country: g.city?.country || "",
    regionId: g.city?.region_id || "",
  }));
  const [missingShown, setMissingShown] = useState(null);
  useEffect(() => { setMissingShown(null); }, [r]);
  const missing = useMemo(() => gradeMissing(g, pick), [g, pick]);
  const cities = (g.city?.choices || []).filter((c) => c.country === pick.country);
  const dirty = pick.icp !== (g.icp || "") || pick.regionId !== (g.city?.region_id || "")
    || (g.questions || []).some((q) => (pick.answers[q.key] || "") !== (q.answer || ""));
  const save = async (next = pick) => run("grade", () => gradeResponse(source, id, {
    icp: next.icp || null,
    answers: Object.fromEntries(Object.entries(next.answers).filter(([k, v]) => v && (g.questions || []).some((q) => q.key === k))),
    regionId: next.regionId || null,
    country: next.country && next.country !== "elsewhere" ? next.country : null,
  }), "Couldn't save the grading");
  const setIcp = async (icp) => {
    // The questions belong to the host type: a new one is saved at once and the block reads its questions.
    const next = { ...pick, icp, answers: {} };
    setPick(next);
    if (await save(next)) onSaved();
  };
  const make = async () => {
    if (dirty && !(await save())) return;
    const res = await run("make", () => makeResponseCard(source, id, newRequestKey()), "Couldn't make the card");
    if (!res) return;
    if (res.state === "needs_grading") { setMissingShown(Array.isArray(res.missing) ? res.missing : []); onSaved(); return; }
    onMade(res);
  };
  const shownMissing = missingShown || missing;
  return (
    <div data-grade-block="" className="flex min-w-0 flex-col gap-3 rounded-xl border-[1.5px] border-[var(--a-rule)] p-3">
      <h5 className="text-sm font-semibold text-[var(--color-text-primary)]">Grade to make a card</h5>
      <Select label="What do they run?" value={pick.icp} disabled={!!busy} onChange={(e) => setIcp(e.target.value)} placeholder="Pick one"
        options={(g.icp_choices || []).map((c) => ({ value: c.id, label: c.label }))}
        helper={g.icp_from && FROM_WORDS[g.icp_from] ? FROM_WORDS[g.icp_from] : undefined} />
      {(g.questions || []).map((q) => (
        <div key={q.key} data-grade-question={q.key}>
          <Select label={q.wording} value={pick.answers[q.key] || ""} disabled={!!busy} placeholder="Pick one"
            error={missingShown && shownMissing.includes(q.key) ? "Still needed" : undefined}
            helper={q.from && FROM_WORDS[q.from] ? FROM_WORDS[q.from] : undefined}
            onChange={(e) => setPick((p) => ({ ...p, answers: { ...p.answers, [q.key]: e.target.value } }))}
            options={(q.answers || []).map((a) => ({ value: a.key, label: a.shown }))} />
        </div>
      ))}
      <div className="grid gap-2 sm:grid-cols-2">
        <Select label="Country" value={pick.country} disabled={!!busy} placeholder="Pick one" options={countryChoices(g.city?.choices)}
          onChange={(e) => setPick((p) => ({ ...p, country: e.target.value, regionId: "" }))} />
        <Select label="City" value={pick.regionId} disabled={!!busy || !pick.country || pick.country === "elsewhere"} placeholder={pick.country === "elsewhere" ? "Somewhere else" : "Pick one"}
          error={missingShown && shownMissing.includes("city") ? "Still needed" : undefined}
          onChange={(e) => setPick((p) => ({ ...p, regionId: e.target.value }))}
          options={cities.map((c) => ({ value: c.id, label: c.name }))} />
      </div>
      {g.grade_preview && <p data-grade-preview="" className="text-[13px] text-[var(--color-text-secondary)]">Grade {g.grade_preview} once saved</p>}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="secondary" loading={busy === "grade"} disabled={!!busy || !dirty}
          onClick={async () => { const res = await save(); if (res) onSaved("Grading saved"); }}>Save grading</Button>
        <Button size="sm" icon={UserPlus} loading={busy === "make"} disabled={!!busy || missing.length > 0} data-make-card="" onClick={make}>Make a card</Button>
        {missing.length > 0 && <span data-grade-missing={missing.length} className="text-[12.5px] text-[var(--color-text-tertiary)]">Answer {missing.length} more to make the card</span>}
      </div>
    </div>
  );
}
