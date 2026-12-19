// Issue #4959 §8.5 — Paste a list / Upload CSV. The browser reads and shapes the rows (lib/audienceListParse.js);
// "Check rows" asks the server to match them without saving (a dry run); Save keeps them as a list, frozen. Rows
// that match nobody in People, or are not valid, stay with the list and are never sent to.
import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "../ui/Button";
import { Spinner } from "../ui/Spinner";
import {
  COLUMN_USES,
  autoMapColumns,
  checkRows,
  csvRows,
  listParseMessage,
  parseCsv,
  parsePaste,
  readCsvFile,
} from "../../lib/audienceListParse";
import { audienceErrorMessage } from "../../lib/audienceModel";
import { buildList } from "../../services/audienceService";

const fmt = (value) => Number(value || 0).toLocaleString();
const CONSENT_RULE = "People with no Mingla account get marketing email only if they agreed to it. Unsubscribed or suppressed people are always left out.";

function Tag({ children, tone = "plain" }) {
  const tones = {
    plain: "bg-[var(--gray-100)] text-[var(--color-text-primary)]",
    good: "bg-emerald-50 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200",
    warn: "bg-amber-50 text-amber-800 dark:bg-amber-950 dark:text-amber-200",
  };
  return <span className={`whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ${tones[tone]}`}>{children}</span>;
}

function UnmatchedRows({ rows }) {
  return (
    <ul className="max-h-40 overflow-y-auto rounded-lg border border-[var(--gray-200)] text-xs">
      {rows.map((row) => (
        <li key={row.row_no} className="flex justify-between gap-3 border-b border-[var(--gray-100)] px-3 py-1.5 last:border-0">
          <span className="min-w-0 truncate font-mono" title={row.email || row.phone || ""}>{row.email || row.phone || "(empty)"}</span>
          <span className="shrink-0 text-[var(--color-text-tertiary)]">{row.status === "invalid" ? "Not valid" : "Not in People"}</span>
        </li>
      ))}
    </ul>
  );
}

/** @param {{ open: boolean, mode: "paste" | "csv", onClose: () => void, onSaved: (list: object) => void }} props */
export function ListSheet({ open, mode, onClose, onSaved }) {
  const [text, setText] = useState("");
  const [early, setEarly] = useState(null);
  const [file, setFile] = useState(null);
  const [parsed, setParsed] = useState(null);
  const [mapping, setMapping] = useState([]);
  const [fileError, setFileError] = useState(null);
  const [checked, setChecked] = useState(null);
  const [checking, setChecking] = useState(false);
  const [showUnmatched, setShowUnmatched] = useState(false);
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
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
    setShowUnmatched(false);
    setFileError(null);
    setError(null);
    if (fileRef.current) fileRef.current.value = "";
  }

  async function check() {
    if (!rows?.length) return;
    setChecking(true);
    setError(null);
    try {
      setChecked(await buildList({ name, source: mode, fileName: file?.name || null, rows, dryRun: true }));
    } catch (e) {
      setError(audienceErrorMessage(e));
    } finally {
      setChecking(false);
    }
  }

  async function save() {
    if (!rows?.length || !name.trim()) return;
    setSaving(true);
    setError(null);
    try {
      const result = await buildList({ name: name.trim(), source: mode, fileName: file?.name || null, rows, dryRun: false });
      onSaved?.(result.list, result);
    } catch (e) {
      setError(/name_taken/.test(`${e.code} ${e.message}`) ? "A list with this name already exists." : audienceErrorMessage(e));
    } finally {
      setSaving(false);
    }
  }

  if (!open) return null;
  const title = mode === "paste" ? "Paste a list" : "Upload CSV";
  const unmatched = checked ? Number(checked.not_found) + Number(checked.invalid) : 0;
  const inputClass = "h-9 w-full rounded-lg border border-[var(--gray-300)] bg-[var(--color-background-primary)] px-3 text-sm outline-none focus:border-[var(--color-brand-500)]";

  return (
    <>
      <div className="fixed inset-0 z-40 bg-black/30" onMouseDown={onClose} aria-hidden="true" />
      <div role="dialog" aria-modal="true" aria-label={title} className="fixed inset-y-0 right-0 z-50 flex w-[420px] max-w-full flex-col gap-3.5 overflow-y-auto border-l border-[var(--color-text-primary)] bg-[var(--color-background-primary)] p-5 shadow-xl max-[640px]:w-full">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-lg font-semibold text-[var(--color-text-primary)]">{title}</h2>
          <button type="button" onClick={onClose} className="whitespace-nowrap rounded-lg px-2.5 py-1.5 text-sm font-semibold hover:bg-[var(--gray-100)]">Close</button>
        </div>
        {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>}

        {mode === "paste" ? (
          <>
            <label className="grid gap-1.5 text-[13px] font-semibold">
              Emails or phone numbers, one per line
              <textarea value={text} onChange={(e) => { setText(e.target.value); setChecked(null); }} rows={8} className="w-full rounded-lg border border-[var(--gray-300)] bg-[var(--color-background-primary)] px-3 py-2 font-mono text-[13px] font-normal outline-none focus:border-[var(--color-brand-500)]" />
            </label>
            {early?.error && <p className="text-xs text-[var(--color-error-700)]">{listParseMessage(early.error)}</p>}
            {early && !early.error && early.total > 0 && !checked && (
              <p className="text-xs text-[var(--color-text-tertiary)]">{fmt(early.total)} lines{early.invalid ? ` · ${fmt(early.invalid)} not valid` : ""}{early.duplicate ? ` · ${fmt(early.duplicate)} repeated` : ""}</p>
            )}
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
              <span className="text-xs text-[var(--color-text-tertiary)]">One row per person, with a header row</span>
              <input ref={fileRef} type="file" accept=".csv,text/csv" className="hidden" onChange={(e) => void chooseFile(e.target.files?.[0])} />
              <Button variant="secondary" size="sm" onClick={() => fileRef.current?.click()}>Choose file</Button>
            </div>
            <p className="rounded-lg bg-[var(--gray-50)] px-3 py-2 text-xs text-[var(--color-text-secondary)]">{CONSENT_RULE}</p>
          </>
        ) : !checked ? (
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
            <p className="text-xs text-[var(--color-text-tertiary)]">First name and phone are optional. Emails use People's own names for personalisation.</p>
          </>
        ) : null}

        {!checked && (
          <div className="flex justify-end">
            <Button onClick={() => void check()} loading={checking} disabled={!rows?.length || Boolean(mode === "csv" && (!parsed || csv?.error))}>Check rows</Button>
          </div>
        )}

        {checking && !checked && <div className="flex items-center gap-2 text-sm"><Spinner size="xs" /> Checking rows…</div>}

        {checked && (
          <>
            {mode === "csv" && (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="min-w-0 text-sm"><b className="break-all">{file?.name}</b></p>
                <button type="button" onClick={chooseAnother} className="whitespace-nowrap rounded-lg px-2 py-1 text-xs font-semibold hover:bg-[var(--gray-100)]">Choose another file</button>
              </div>
            )}
            <div className="flex flex-wrap items-center gap-1.5">
              {mode === "csv" && <Tag>{fmt(checked.rows_total)} rows</Tag>}
              <Tag tone="good">{fmt(checked.matched)} {mode === "csv" ? "matched to People" : "matched"}</Tag>
              {mode === "paste" ? <Tag tone="warn">{fmt(unmatched)} not matched</Tag> : (
                <>
                  <Tag>{fmt(checked.not_found)} not in People</Tag>
                  <Tag tone="warn">{fmt(checked.invalid)} invalid</Tag>
                  <Tag>{fmt(checked.duplicate)} duplicates merged</Tag>
                </>
              )}
              {unmatched > 0 && (
                <button type="button" onClick={() => setShowUnmatched((v) => !v)} className="whitespace-nowrap rounded-lg px-2 py-1 text-xs font-semibold hover:bg-[var(--gray-100)]">
                  Show the {fmt(Math.min(unmatched, (checked.unmatched_rows || []).length))}
                </button>
              )}
            </div>
            {showUnmatched && <UnmatchedRows rows={checked.unmatched_rows || []} />}
            <p className="text-xs text-[var(--color-text-tertiary)]">
              {mode === "csv" && Number(checked.duplicate) > 0 ? "Duplicates were merged by email, keeping the first row. " : ""}They stay with the list and are never sent to.
            </p>
            {mode === "csv" && <p className="rounded-lg bg-[var(--gray-50)] px-3 py-2 text-xs text-[var(--color-text-secondary)]">{CONSENT_RULE}</p>}
            <label className="grid gap-1.5 text-[13px] font-semibold">
              List name
              <input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} className={inputClass} />
            </label>
            <div className="mt-auto flex justify-end gap-2 pt-2">
              <Button variant="secondary" onClick={onClose} disabled={saving}>Cancel</Button>
              <Button onClick={() => void save()} loading={saving} disabled={!name.trim()}>{mode === "csv" ? "Save as list" : "Save list"}</Button>
            </div>
          </>
        )}
      </div>
    </>
  );
}
