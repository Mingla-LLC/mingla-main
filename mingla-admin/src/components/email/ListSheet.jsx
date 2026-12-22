// Issue #4959 §8.5 — Paste a list / Upload CSV. The browser reads and shapes the rows (lib/audienceListParse.js);
// "Check rows" asks the server for the upload review without saving (a dry run): who gets the email, who is new,
// who is left out and why, and what happens to cards. Nothing is created or sent until the button is pressed.
//
// #4959 (Seth, 21 Dec): a list reaches everyone on it. On confirm the list is saved, then every valid email that
// matched nobody becomes a person in People ("Lead, no app") with one card in the chosen pipeline, owned by the
// uploader (the server adds them in batches; this sheet shows the progress and carries on where it stopped).
// People already in People get a note on their card. The send still leaves out unsubscribed, Do not contact,
// Warm intro only, past bounces and spam complaints, invalid, duplicate, phone-only and staff/test rows.
import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "../ui/Button";
import { Spinner } from "../ui/Spinner";
import {
  COLUMN_USES,
  LIST_PIPELINES,
  LIST_WHO,
  addingWords,
  autoMapColumns,
  checkRows,
  csvRows,
  listParseMessage,
  parseCsv,
  parsePaste,
  readCsvFile,
  reviewButtonWords,
  reviewCardWords,
  reviewLines,
} from "../../lib/audienceListParse";
import { audienceErrorMessage } from "../../lib/audienceModel";
import { addListPeople, buildList } from "../../services/audienceService";

const fmt = (value) => Number(value || 0).toLocaleString();
export const LIST_SEND_RULE = "Everyone on this list gets the email, except people who unsubscribed, are marked Do not contact or Warm intro only, bounced or marked it as spam before, or are staff or test.";

// The review's colours (the design's stacked bar and legend).
const TONES = {
  ok: "bg-emerald-600",
  new: "bg-emerald-300 dark:bg-emerald-700",
  bad: "bg-red-600",
  rule: "bg-red-300",
  warn: "bg-amber-500",
  invalid: "bg-yellow-600/60",
  dup: "bg-[var(--gray-300)]",
  phone: "bg-stone-400",
  staff: "bg-stone-500",
};

function ReviewLine({ line }) {
  return (
    <li className="flex items-center gap-2.5 border-b border-[var(--gray-100)] py-1.5 text-[13px] last:border-0">
      <i className={`h-2.5 w-2.5 shrink-0 rounded-[3px] ${TONES[line.tone]}`} aria-hidden="true" />
      <span className="min-w-0 flex-1">{line.label}</span>
      <span className="shrink-0 tabular-nums text-[var(--color-text-secondary)]">{fmt(line.count)}</span>
    </li>
  );
}

function SkippedRows({ rows }) {
  return (
    <ul className="max-h-40 overflow-y-auto rounded-lg border border-[var(--gray-200)] text-xs">
      {rows.map((row) => (
        <li key={row.row_no} className="flex justify-between gap-3 border-b border-[var(--gray-100)] px-3 py-1.5 last:border-0">
          <span className="min-w-0 truncate font-mono" title={row.email || row.phone || ""}>{row.email || row.phone || "(empty)"}</span>
          <span className="shrink-0 text-[var(--color-text-tertiary)]">{row.status === "invalid" ? "Not valid" : "Phone only"}</span>
        </li>
      ))}
    </ul>
  );
}

/** @param {{ open: boolean, mode: "paste" | "csv", onClose: () => void, onSaved: (list: object, result?: object) => void, uploaderName?: string }} props */
export function ListSheet({ open, mode, onClose, onSaved, uploaderName = "" }) {
  const [text, setText] = useState("");
  const [early, setEarly] = useState(null);
  const [file, setFile] = useState(null);
  const [parsed, setParsed] = useState(null);
  const [mapping, setMapping] = useState([]);
  const [fileError, setFileError] = useState(null);
  const [checked, setChecked] = useState(null);
  const [checking, setChecking] = useState(false);
  const [showSkipped, setShowSkipped] = useState(false);
  const [who, setWho] = useState("host");
  const [pipeline, setPipeline] = useState("hosts");
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const [savedList, setSavedList] = useState(null);
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState(null);
  const fileRef = useRef(null);

  // Paste: validate in the browser after a 600 ms pause.
  useEffect(() => {
    if (mode !== "paste") return undefined;
    const timer = setTimeout(() => {
      const result = parsePaste(text);
      setEarly(result.error ? { error: result.error } : { ...checkRows(result.rows) });
    }, 600);
    return () => clearTimeout(timer);
  }, [mode, text]);

  const csv = useMemo(() => (parsed ? csvRows(parsed, mapping) : null), [mapping, parsed]);
  const rows = useMemo(() => {
    if (mode === "paste") {
      const result = parsePaste(text);
      return result.error ? null : result.rows;
    }
    return csv && !csv.error ? csv.rows : null;
  }, [csv, mode, text]);

  async function chooseFile(chosen) {
    setFileError(null);
    setChecked(null);
    setParsed(null);
    if (!chosen) return;
    const bytes = new Uint8Array(await chosen.arrayBuffer());
    const read = readCsvFile({ name: chosen.name, size: chosen.size, bytes });
    if (read.error) {
      setFileError(listParseMessage(read.error, chosen.name));
      return;
    }
    const result = parseCsv(read.text);
    if (!result.rows.length) {
      setFileError(listParseMessage("no_rows"));
      return;
    }
    setFile({ name: chosen.name });
    setParsed(result);
    setMapping(autoMapColumns(result.header));
  }

  /** Back to the drop zone with nothing chosen (after the map or the checked rows). */
  function chooseAnother() {
    setFile(null);
    setParsed(null);
    setMapping([]);
    setChecked(null);
    setShowSkipped(false);
    setFileError(null);
    setError(null);
    if (fileRef.current) fileRef.current.value = "";
  }

  async function check(next = {}) {
    if (!rows?.length) return;
    const label = next.who ?? who;
    const pipe = next.pipeline ?? pipeline;
    setChecking(true);
    setError(null);
    try {
      setChecked(await buildList({ name, source: mode, fileName: file?.name || null, rows, dryRun: true, leadLabel: label, pipeline: pipe }));
    } catch (e) {
      setError(audienceErrorMessage(e));
    } finally {
      setChecking(false);
    }
  }

  function chooseWho(value) {
    const pipe = LIST_WHO.find((w) => w.value === value)?.pipeline || "hosts";
    setWho(value);
    setPipeline(pipe);
    void check({ who: value, pipeline: pipe });
  }

  function choosePipeline(value) {
    setPipeline(value);
    void check({ pipeline: value });
  }

  async function save() {
    if (!rows?.length || !name.trim()) return;
    setSaving(true);
    setError(null);
    let list = savedList;
    try {
      if (!list) {
        const built = await buildList({ name: name.trim(), source: mode, fileName: file?.name || null, rows, dryRun: false, leadLabel: who, pipeline });
        list = built.list;
        setSavedList(list);
      }
      // The new people and their cards, a batch at a time (the server stops each batch well inside its time limit).
      setProgress({ done: 0, total: Number(list?.to_add || 0) });
      const result = await addListPeople({ id: list.id, revision: list.revision, total: Number(list?.to_add || 0), onProgress: setProgress });
      setProgress(null);
      onSaved?.(result?.list || list, result);
    } catch (e) {
      setProgress(null);
      if (!list) {
        setError(/name_taken/.test(`${e.code} ${e.message}`) ? "A list with this name already exists." : audienceErrorMessage(e));
      } else {
        setError(`The list is saved, but adding its people stopped: ${audienceErrorMessage(e)} Press the button again to carry on.`);
      }
    } finally {
      setSaving(false);
    }
  }

  if (!open) return null;
  const title = mode === "paste" ? "Paste a list" : "Upload CSV";
  const review = checked?.review || null;
  const lines = reviewLines(review);
  const pipelineLabel = LIST_PIPELINES.find((p) => p.value === pipeline)?.label || "Hosts";
  const stackTotal = [...lines.gets, ...lines.out].reduce((sum, line) => sum + line.count, 0) || 1;
  const skippedRows = (checked?.unmatched_rows || []).filter((row) => row.status === "invalid" || !row.email);
  const columnsFound = parsed ? parsed.header.map((column, i) => ({ column, use: mapping[i] })).filter((c) => c.use && c.use !== "skip") : [];
  const inputClass = "h-9 w-full rounded-lg border border-[var(--gray-300)] bg-[var(--color-background-primary)] px-3 text-sm outline-none focus:border-[var(--color-brand-500)]";
  const locked = saving || Boolean(savedList);

  return (
    <>
      <div className="fixed inset-0 z-40 bg-black/30" onMouseDown={() => !saving && onClose()} aria-hidden="true" />
      <div role="dialog" aria-modal="true" aria-label={title} className={`fixed inset-y-0 right-0 z-50 flex ${checked ? "w-[820px]" : "w-[420px]"} max-w-full flex-col gap-3.5 overflow-y-auto border-l border-[var(--color-text-primary)] bg-[var(--color-background-primary)] p-5 shadow-xl max-[640px]:w-full`}>
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-lg font-semibold text-[var(--color-text-primary)]">{checked ? `${title} · review` : title}</h2>
          <button type="button" onClick={onClose} disabled={saving} className="whitespace-nowrap rounded-lg px-2.5 py-1.5 text-sm font-semibold hover:bg-[var(--gray-100)] disabled:opacity-50">Close</button>
        </div>
        {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>}

        {!checked && (mode === "paste" ? (
          <>
            <label className="grid gap-1.5 text-[13px] font-semibold">
              Emails or phone numbers, one per line
              <textarea value={text} onChange={(e) => { setText(e.target.value); setChecked(null); }} rows={8} className="w-full rounded-lg border border-[var(--gray-300)] bg-[var(--color-background-primary)] px-3 py-2 font-mono text-[13px] font-normal outline-none focus:border-[var(--color-brand-500)]" />
            </label>
            {early?.error && <p className="text-xs text-[var(--color-error-700)]">{listParseMessage(early.error)}</p>}
            {early && !early.error && early.total > 0 && (
              <p className="text-xs text-[var(--color-text-tertiary)]">{fmt(early.total)} lines{early.invalid ? ` · ${fmt(early.invalid)} not valid` : ""}{early.duplicate ? ` · ${fmt(early.duplicate)} repeated` : ""}</p>
            )}
            <p className="rounded-lg bg-[var(--gray-50)] px-3 py-2 text-xs text-[var(--color-text-secondary)]">{LIST_SEND_RULE}</p>
          </>
        ) : !parsed ? (
          <>
            {fileError && <div role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{fileError}</div>}
            <div
              className="grid justify-items-center gap-2 rounded-xl border-[1.5px] border-dashed border-[var(--gray-300)] p-6 text-center"
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => { e.preventDefault(); void chooseFile(e.dataTransfer.files?.[0]); }}
            >
              <b>Drop a .csv file here</b>
              <span className="text-xs text-[var(--color-text-tertiary)]">One row per person, with a header row: email, first name, last name, business name, phone</span>
              <input ref={fileRef} type="file" accept=".csv,text/csv" className="hidden" onChange={(e) => void chooseFile(e.target.files?.[0])} />
              <Button variant="secondary" size="sm" onClick={() => fileRef.current?.click()}>Choose file</Button>
            </div>
            <p className="rounded-lg bg-[var(--gray-50)] px-3 py-2 text-xs text-[var(--color-text-secondary)]">{LIST_SEND_RULE}</p>
          </>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="min-w-0 text-sm"><b className="break-all">{file?.name}</b> · {fmt(parsed.rows.length)} rows</p>
              <button type="button" onClick={chooseAnother} className="whitespace-nowrap rounded-lg px-2 py-1 text-xs font-semibold hover:bg-[var(--gray-100)]">Choose another file</button>
            </div>
            {csv?.error && <div role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{listParseMessage(csv.error)}</div>}
            <table className="w-full border-collapse text-[13px]">
              <thead><tr><td className="py-1 text-[var(--color-text-tertiary)]">Column in file</td><td className="py-1 text-[var(--color-text-tertiary)]">Use as</td></tr></thead>
              <tbody>
                {parsed.header.map((column, i) => (
                  <tr key={`${column}:${i}`} className="border-t border-[var(--gray-100)]">
                    <td className="py-1.5 pr-2"><code className="break-all">{column || `Column ${i + 1}`}</code></td>
                    <td className="py-1.5">
                      <select
                        value={mapping[i] || "skip"}
                        aria-label={`Use ${column} as`}
                        onChange={(e) => setMapping(mapping.map((m, j) => (j === i ? e.target.value : m === e.target.value && e.target.value !== "skip" ? "skip" : m)))}
                        className="h-8 w-full rounded-md border border-[var(--gray-300)] bg-[var(--color-background-primary)] px-2 text-[13px]"
                      >
                        {COLUMN_USES.map((use) => <option key={use.value} value={use.value}>{use.label}</option>)}
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="text-xs text-[var(--color-text-tertiary)]">Email is required. Names, business name and phone are saved on the person and their card.</p>
          </>
        ))}

        {!checked && (
          <div className="flex justify-end">
            <Button onClick={() => void check()} loading={checking} disabled={!rows?.length || Boolean(mode === "csv" && (!parsed || csv?.error))}>Check rows</Button>
          </div>
        )}

        {checking && !checked && <div className="flex items-center gap-2 text-sm"><Spinner size="xs" /> Checking rows…</div>}

        {checked && (
          <div className="grid gap-5 min-[820px]:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]" data-list-review>
            <div className="grid content-start gap-4">
              <div className="flex items-center gap-3 rounded-xl border border-[var(--gray-200)] p-3">
                <span className="grid h-11 w-9 shrink-0 place-items-center rounded-md bg-emerald-50 text-[11px] font-bold text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300">{mode === "csv" ? "CSV" : "List"}</span>
                <div className="min-w-0 text-sm">
                  <b className="break-all">{file?.name || "Pasted list"}</b>
                  <p className="text-xs text-[var(--color-text-tertiary)]">{fmt(checked.rows_total)} rows{uploaderName ? ` · uploaded by ${uploaderName}` : ""}</p>
                </div>
                {mode === "csv" && <button type="button" onClick={chooseAnother} disabled={locked} className="ml-auto whitespace-nowrap rounded-lg px-2 py-1 text-xs font-semibold hover:bg-[var(--gray-100)] disabled:opacity-50">Choose another file</button>}
              </div>
              {columnsFound.length > 0 && (
                <div className="grid gap-1.5 text-sm">
                  <span className="font-medium">Columns we found</span>
                  <table className="w-full border-collapse text-[13px]">
                    <tbody>
                      {columnsFound.map((c) => (
                        <tr key={`${c.column}:${c.use}`} className="border-b border-[var(--gray-100)]">
                          <td className="py-1.5"><code className="break-all">{c.column}</code></td>
                          <td className="py-1.5 text-right text-[var(--color-text-secondary)]">{COLUMN_USES.find((u) => u.value === c.use)?.label}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <div className="grid gap-1.5 text-sm">
                <span className="font-medium" id="list-who">Who are these people?</span>
                <div className="flex flex-wrap gap-1.5" role="group" aria-labelledby="list-who">
                  {LIST_WHO.map((w) => (
                    <button
                      key={w.value}
                      type="button"
                      aria-pressed={who === w.value}
                      disabled={locked || checking}
                      onClick={() => chooseWho(w.value)}
                      className={`min-h-[38px] whitespace-nowrap rounded-full border px-3.5 text-sm ${who === w.value ? "border-[var(--color-brand-500)] bg-orange-50 font-semibold text-orange-800 dark:bg-orange-950 dark:text-orange-200" : "border-[var(--gray-200)]"}`}
                    >
                      {w.label}{w.value === "host" ? " (default)" : ""}
                    </button>
                  ))}
                </div>
              </div>
              <label className="grid gap-1.5 text-sm">
                <span className="font-medium">Which pipeline gets their cards?</span>
                <select value={pipeline} disabled={locked || checking} onChange={(e) => choosePipeline(e.target.value)} className="h-10 rounded-lg border border-[var(--gray-300)] bg-[var(--color-background-primary)] px-2.5 text-sm">
                  {LIST_PIPELINES.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
                </select>
              </label>
              <div className="grid gap-1 text-sm">
                <span className="font-medium">Card owner</span>
                <span className="text-[var(--color-text-secondary)]">{uploaderName ? `${uploaderName} (the person uploading)` : "You (the person uploading)"}. Change it later on any card.</span>
              </div>
            </div>

            <div className="grid content-start gap-2">
              <span className="text-xs text-[var(--color-text-tertiary)]">Will receive this email</span>
              <div className="flex flex-wrap items-baseline gap-2.5">
                <strong className="text-[40px] font-semibold leading-none tabular-nums" data-will-receive>{fmt(lines.receive)}</strong>
                <span className="text-sm text-[var(--color-text-secondary)]">of {fmt(lines.total)} rows</span>
                {checking && <Spinner size="xs" />}
              </div>
              <div className="my-1.5 flex h-3.5 overflow-hidden rounded-full bg-[var(--gray-100)]" aria-hidden="true">
                {[...lines.gets, ...lines.out].map((line) => (
                  <i key={line.key} className={`block h-full ${TONES[line.tone]}`} style={{ width: `${(line.count / stackTotal) * 100}%` }} title={line.label} />
                ))}
              </div>
              <p className="pt-1 text-[13px] font-semibold">Gets the email</p>
              <ul>{lines.gets.map((line) => <ReviewLine key={line.key} line={line} />)}</ul>
              <p className="pt-2 text-[13px] font-semibold">Left out, and why</p>
              <ul>{lines.out.map((line) => <ReviewLine key={line.key} line={line} />)}</ul>
              {skippedRows.length > 0 && (
                <button type="button" onClick={() => setShowSkipped((v) => !v)} className="justify-self-start whitespace-nowrap rounded-lg px-2 py-1 text-xs font-semibold hover:bg-[var(--gray-100)]">
                  {showSkipped ? "Hide" : "Show"} the {fmt(skippedRows.length)} invalid and phone-only rows
                </button>
              )}
              {showSkipped && <SkippedRows rows={skippedRows} />}
              <p className="rounded-lg bg-[var(--gray-50)] px-3 py-2 text-xs text-[var(--color-text-secondary)]" data-card-words>{reviewCardWords(review, pipelineLabel)}</p>
              <p className="text-xs text-[var(--color-text-tertiary)]">{LIST_SEND_RULE}</p>
              <label className="grid gap-1.5 text-[13px] font-semibold">
                List name
                <input value={name} maxLength={80} disabled={locked} onChange={(e) => setName(e.target.value)} className={inputClass} />
              </label>
              {progress && (
                <div className="grid gap-1.5" role="status" aria-live="polite">
                  <span className="text-xs text-[var(--color-text-secondary)]">{addingWords(progress.done, progress.total)}</span>
                  <div className="h-2 overflow-hidden rounded-full bg-[var(--gray-100)]"><i className="block h-full bg-emerald-600" style={{ width: `${progress.total ? (progress.done / progress.total) * 100 : 100}%` }} /></div>
                </div>
              )}
              <div className="mt-2 flex flex-wrap justify-end gap-2">
                <Button variant="secondary" onClick={onClose} disabled={saving}>Cancel</Button>
                <Button onClick={() => void save()} loading={saving} disabled={!name.trim() || checking}>
                  {savedList ? "Carry on adding and continue to send" : reviewButtonWords(review, who, pipelineLabel)}
                </Button>
              </div>
            </div>
          </div>
        )}
      </div>
    </>
  );
}
