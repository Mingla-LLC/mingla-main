// Issue #5023: "Add a site". One search on that one site says whether it is worth adding, before it is added.
import { useEffect, useRef, useState } from "react";
import { Input } from "../ui/Input";
import { cityReportErrorWords, siteAddress, siteProblem, tryWords } from "../../lib/cityReportAdmin";
import { readSiteTry, startSiteTry } from "../../services/cityReportAdminService";
import { Act, Row, Say, Section } from "./parts";

const LOOK_MS = 3_000;
const GIVE_UP_MS = 120_000;
const day = (iso) => (iso ? new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "long", timeZone: "UTC" }) : "");

/** `city` is where the site is tried: { id, name }, or null when no city uses the list yet. `asked` is a suggested site to try at once. */
export function SiteTry({ city, sites, suggested = [], onAdd, addLabel }) {
  const [text, setText] = useState("");
  const [state, setState] = useState({ kind: "idle" });
  const run = useRef(0);
  const box = useRef(null);
  useEffect(() => () => { run.current += 1; }, []);

  const add = (host) => { run.current += 1; onAdd(host); setText(""); setState({ kind: "idle" }); };
  const start = async (value) => {
    const problem = siteProblem(value, sites);
    if (problem) { setState({ kind: "error", words: problem }); return; }
    const host = siteAddress(value);
    setText(host);
    if (!city) { add(host); return; }
    const mine = ++run.current;
    const live = () => mine === run.current;
    setState({ kind: "busy", host });
    box.current?.scrollIntoView({ block: "nearest" });
    try {
      const id = await startSiteTry(city.id, host);
      for (const until = Date.now() + GIVE_UP_MS; live() && Date.now() < until;) {
        await new Promise((done) => { setTimeout(done, LOOK_MS); });
        if (!live()) return;
        const answer = await readSiteTry(id);
        if (!live()) return;
        if (answer?.state === "done") { setState({ kind: "found", host, result: answer.result }); return; }
        if (!answer || answer.state === "failed") break;
      }
      if (live()) setState({ kind: "error", host, words: `The search for ${host} didn't finish. Try it again, or add it without trying.` });
    } catch (error) {
      if (live()) setState({ kind: "error", host, words: cityReportErrorWords(error) });
    }
  };

  const words = state.kind === "found" ? tryWords(state.host, city.name, state.result) : null;
  return (
    <>
      <Section title="Add a site" detail={city ? "Try it first to see what it finds. What it finds shows once a page or Ticketmaster lists it too." : "Paste a link or address."}>
        <form ref={box} className="mt-2 flex items-start gap-2" onSubmit={(event) => { event.preventDefault(); start(text); }}>
          <Input
            value={text} aria-label="Site address" placeholder="Paste a link or address" autoCapitalize="off" autoCorrect="off" spellCheck={false}
            onChange={(event) => { run.current += 1; setText(event.target.value); setState({ kind: "idle" }); }}
          />
          <Act type="submit" variant="primary" className="shrink-0" disabled={state.kind === "busy" || !text.trim()}>{city ? "Try it" : "Add"}</Act>
        </form>
        <div className="mt-3" aria-live="polite">
          {state.kind === "busy" ? <Say>{`Searching ${state.host} for events in ${city.name}. This can take up to a minute.`}</Say> : null}
          {state.kind === "error" ? (
            <Say tone="error">
              <p>{state.words}</p>
              {state.host ? <Act className="mt-2" onClick={() => add(state.host)}>Add it anyway</Act> : null}
            </Say>
          ) : null}
          {words ? (
            <div className="rounded-xl border border-[var(--a-line)] p-3.5">
              <p className="font-semibold text-[var(--color-text-primary)]">{words.title}</p>
              <p className="mt-0.5 text-sm text-[var(--color-text-secondary)]">{words.text}</p>
              <ul className="my-2">
                {state.result.events.map((event) => (
                  <li key={`${event.title}${event.starts_on}`} className="flex justify-between gap-3 border-t border-[var(--gray-200)] py-2 text-sm">
                    <span className="min-w-0 break-words text-[var(--color-text-primary)]">{event.title}</span>
                    <span className="shrink-0 text-[var(--color-text-tertiary)]">{day(event.starts_on)}</span>
                  </li>
                ))}
              </ul>
              <div className="flex flex-wrap gap-2">
                <Act variant={words.good ? "primary" : "secondary"} onClick={() => add(state.host)}>{words.good ? addLabel : "Add it anyway"}</Act>
                <Act onClick={() => { setText(""); setState({ kind: "idle" }); }}>{words.good ? "Not now" : "Leave it out"}</Act>
              </div>
            </div>
          ) : null}
        </div>
      </Section>
      {suggested.length ? (
        <Section title="Sites worth a look" detail="They turned up in searches but aren't on the list.">
          {suggested.map((site) => (
            <Row key={site.host} title={site.host} detail={`${site.events} ${site.events === 1 ? "event" : "events"} came from it in the last 4 weeks`}>
              <Act disabled={state.kind === "busy"} aria-label={`Try ${site.host}`} onClick={() => start(site.host)}>Try it</Act>
            </Row>
          ))}
        </Section>
      ) : null}
    </>
  );
}
