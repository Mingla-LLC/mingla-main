// Issue #4931 — the title and message of an alert, with its details to add.
// Shared by Mingla's own alerts and the ones the team builds. A detail goes in
// where the cursor was; a problem shows under the box it is in.
import { useRef } from "react";
import { insertDetail } from "../../lib/pushAlerts";
import { FIELD, FOCUS, FieldLabel } from "./parts";
import { fieldEdge } from "./fieldEdge";

export function WordsFields({ id, title, body, titleMax, bodyMax, details, problem, onChange, disabled = false }) {
  const last = useRef("body");
  const titleBox = useRef(null);
  const bodyBox = useRef(null);
  const bad = (field) => problem?.field === field;
  const props = (field) => ({
    id: `${id}-${field}`,
    disabled,
    "aria-invalid": bad(field) || undefined,
    "aria-describedby": bad(field) ? `${id}-problem` : undefined,
    onChange: (e) => onChange({ [field]: e.target.value }),
    className: `${FIELD} ${fieldEdge(bad(field))}`,
  });
  const place = (field, start, end, name) => {
    const next = insertDetail(field === "title" ? title : body, start, end, name);
    onChange({ [field]: next.text });
    requestAnimationFrame(() => {
      const box = field === "title" ? titleBox.current : bodyBox.current;
      box?.focus();
      box?.setSelectionRange(next.cursor, next.cursor);
    });
  };
  const add = (name) => {
    const box = last.current === "title" ? titleBox.current : bodyBox.current;
    place(last.current, box?.selectionStart, box?.selectionEnd, name);
  };
  const fix = () => {
    const value = problem.field === "title" ? title : body;
    const at = value.indexOf(`{${problem.detail}}`);
    if (at >= 0) place(problem.field, at, at + problem.detail.length + 2, problem.closest);
  };
  const words = problem ? (
    <div className="mt-1.5 flex flex-wrap items-center gap-x-2 text-[13.5px] leading-[19px] text-[var(--color-error-700)]">
      <p id={`${id}-problem`} role="alert" className="text-pretty">{problem.message}</p>
      {problem.closest ? <button type="button" onClick={fix} className={`min-h-11 cursor-pointer font-semibold underline ${FOCUS}`}>Use {problem.closest}</button> : null}
    </div>
  ) : null;
  return (
    <div className="grid gap-3.5">
      <div>
        <FieldLabel htmlFor={`${id}-title`} side={`${title.length}/${titleMax}`}>Title</FieldLabel>
        <input ref={titleBox} type="text" value={title} onFocus={() => { last.current = "title"; }} {...props("title")} />
        {bad("title") ? words : null}
      </div>
      <div>
        <FieldLabel htmlFor={`${id}-body`} side={`${body.length}/${bodyMax}`}>Message</FieldLabel>
        <textarea ref={bodyBox} rows={3} value={body} onFocus={() => { last.current = "body"; }} {...props("body")} />
        {bad("body") ? words : null}
        {details.length ? (
          <div role="group" aria-label="Add a detail" className="mt-2 flex flex-wrap gap-1.5">
            {details.map((d) => (
              <button key={d.name} type="button" disabled={disabled} aria-label={`Add ${d.name}`} onClick={() => add(d.name)} className={`min-h-11 cursor-pointer rounded-sm border border-dashed border-[var(--a-muted)] px-2.5 text-[13px] text-[var(--a-text2)] hover:border-solid ${FOCUS}`}>{d.name}</button>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}
