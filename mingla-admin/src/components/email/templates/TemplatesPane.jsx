// Issue #4959 §5.6 (D14) — the Templates tab: two panes. Left, the list (search, All · Email · Text, each row's
// name, channel tag and when it was edited); right, the chosen template (its name, the subject for an email, the body
// as an email or as a phone bubble) with Use in a new message, Rename and Delete. Templates are made from Write
// ("Save current email / text" in the template manager); an empty list says so.
import { useCallback, useEffect, useMemo, useState } from "react";
import { FileText, Pencil, Search, Trash2 } from "lucide-react";
import { supabase } from "../../../lib/supabase";
import { formatRelativeTime } from "../../../lib/formatters";
import { previewText } from "../../../lib/textMessage";
import { filterTemplates, templateDraft } from "../../../lib/emailTemplatePane";
import { useToast } from "../../../context/ToastContext";
import { Badge } from "../../ui/Badge";
import { Button } from "../../ui/Button";

export function TemplatesPane({ onUse, onWrite }) {
  const { addToast } = useToast();
  const [state, setState] = useState({ status: "loading", rows: [], error: null });
  const [query, setQuery] = useState("");
  const [channel, setChannel] = useState("all");
  const [selectedId, setSelectedId] = useState(null);
  const [renaming, setRenaming] = useState(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const { data, error } = await supabase.from("email_templates").select("*").order("name");
    if (error) setState({ status: "error", rows: [], error });
    else setState({ status: "ready", rows: data || [], error: null });
  }, []);
  useEffect(() => { queueMicrotask(() => void load()); }, [load]);

  const list = useMemo(() => filterTemplates(state.rows, { query, channel }), [channel, query, state.rows]);
  const selected = list.find((t) => t.id === selectedId) || list[0] || null;

  async function rename() {
    const name = String(renaming || "").trim();
    if (!selected || !name) return;
    setBusy(true);
    const { error } = await supabase.from("email_templates").update({ name }).eq("id", selected.id);
    setBusy(false);
    if (error) {
      addToast({ variant: "error", title: "Couldn't rename the template", description: error.message });
      return;
    }
    setRenaming(null);
    await load();
  }
  async function remove() {
    if (!selected) return;
    setBusy(true);
    const { error } = await supabase.from("email_templates").delete().eq("id", selected.id);
    setBusy(false);
    setConfirmDelete(false);
    if (error) {
      addToast({ variant: "error", title: "Couldn't delete the template", description: error.message });
      return;
    }
    addToast({ variant: "success", title: "Template deleted" });
    setSelectedId(null);
    await load();
  }

  if (state.status === "ready" && state.rows.length === 0) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 rounded-2xl border border-[var(--gray-200)] bg-[var(--color-background-primary)] px-6 py-12 text-center" data-templates-empty>
        <FileText className="h-5 w-5 text-[var(--color-text-tertiary)]" aria-hidden="true" />
        <p className="text-sm text-[var(--color-text-secondary)]">No templates yet. Save any message as a template from Write.</p>
        <Button size="sm" icon={Pencil} onClick={onWrite}>Write</Button>
      </div>
    );
  }

  return (
    <div className="grid min-h-0 flex-1 gap-4 md:grid-cols-[300px_minmax(0,1fr)]" data-templates-pane>
      <section className="flex min-h-0 flex-col overflow-hidden rounded-2xl border border-[var(--gray-200)] bg-[var(--color-background-primary)]">
        <div className="flex shrink-0 flex-col gap-2 border-b border-[var(--gray-200)] p-3">
          <label className="flex h-8 items-center gap-2 rounded-lg border border-[var(--gray-200)] px-2.5 text-[var(--color-text-tertiary)]">
            <Search className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search templates" aria-label="Search templates" className="w-full min-w-0 bg-transparent text-sm text-[var(--color-text-primary)] outline-none" />
          </label>
          <span className="inline-grid h-8 grid-cols-3 rounded-[9px] bg-[var(--gray-100)] p-0.5" role="group" aria-label="Channel">
            {[["all", "All"], ["email", "Email"], ["text", "Text"]].map(([id, label]) => (
              <button key={id} type="button" aria-pressed={channel === id} onClick={() => setChannel(id)} className={`h-7 whitespace-nowrap rounded-[7px] px-2.5 text-xs ${channel === id ? "bg-[var(--color-background-primary)] font-semibold text-[var(--color-text-primary)] shadow-[var(--shadow-sm)]" : "text-[var(--color-text-secondary)]"}`}>{label}</button>
            ))}
          </span>
        </div>
        <ul className="min-h-0 flex-1 overflow-y-auto" aria-label="Templates" aria-busy={state.status === "loading"}>
          {state.status === "error" && (
            <li className="p-4 text-sm text-[var(--color-error-700)]">Couldn't load templates. <button type="button" className="whitespace-nowrap font-semibold underline" onClick={() => void load()}>Try again</button></li>
          )}
          {state.status === "loading" && <li className="p-4 text-sm text-[var(--color-text-tertiary)]">Loading templates…</li>}
          {state.status === "ready" && list.length === 0 && <li className="p-4 text-sm text-[var(--color-text-tertiary)]">Nothing matches.</li>}
          {list.map((t) => (
            <li key={t.id}>
              <button type="button" onClick={() => { setSelectedId(t.id); setRenaming(null); setConfirmDelete(false); }} aria-pressed={selected?.id === t.id} className={`flex w-full flex-col items-start gap-0.5 border-b border-[var(--gray-100)] px-3 py-2.5 text-left ${selected?.id === t.id ? "bg-[var(--gray-50)]" : "hover:bg-[var(--gray-50)]"}`}>
                <span className="flex w-full min-w-0 items-center gap-2"><span className="min-w-0 truncate text-sm font-semibold text-[var(--color-text-primary)]">{t.name}</span><Badge variant={t.channel === "text" ? "info" : "default"}>{t.channel === "text" ? "Text" : "Email"}</Badge></span>
                <span className="text-xs text-[var(--color-text-tertiary)]">Edited {formatRelativeTime(t.updated_at || t.created_at)}</span>
              </button>
            </li>
          ))}
        </ul>
      </section>
      <section className="flex min-h-0 flex-col overflow-hidden rounded-2xl border border-[var(--gray-200)] bg-[var(--color-background-primary)]" data-template-detail>
        {!selected ? (
          <p className="p-6 text-sm text-[var(--color-text-tertiary)]">Pick a template.</p>
        ) : (
          <>
            <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--gray-200)] px-4 py-3">
              {renaming !== null ? (
                <>
                  <input value={renaming} onChange={(e) => setRenaming(e.target.value)} aria-label="Template name" maxLength={120} className="h-8 min-w-0 flex-1 rounded-lg border border-[var(--gray-300)] px-2.5 text-sm" />
                  <Button size="sm" onClick={() => void rename()} loading={busy}>Save name</Button>
                  <Button size="sm" variant="secondary" onClick={() => setRenaming(null)}>Cancel</Button>
                </>
              ) : (
                <>
                  <h3 className="min-w-0 flex-1 truncate text-[15px] font-semibold text-[var(--color-text-primary)]">{selected.name}</h3>
                  <Button size="sm" onClick={() => onUse?.(templateDraft(selected))}>Use in a new message</Button>
                  <Button size="sm" variant="secondary" onClick={() => setRenaming(selected.name)}>Rename</Button>
                  <Button size="sm" variant="ghost" icon={Trash2} className="text-[var(--color-error-700)]" onClick={() => setConfirmDelete(true)}>Delete</Button>
                </>
              )}
            </div>
            {confirmDelete && (
              <div role="alert" className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-red-200 bg-red-50 px-4 py-2 text-sm text-red-800">
                <span>Delete “{selected.name}” for the whole team?</span>
                <span className="flex gap-2"><Button size="sm" variant="secondary" onClick={() => setConfirmDelete(false)}>Keep</Button><Button size="sm" variant="danger" onClick={() => void remove()} loading={busy}>Delete</Button></span>
              </div>
            )}
            <div className="min-h-0 flex-1 overflow-y-auto bg-[var(--gray-50)] p-5">
              {selected.channel === "text" ? (
                <div className="max-w-[78%] whitespace-pre-wrap break-words rounded-[18px] bg-[var(--color-background-primary)] px-3 py-2 text-[15px] leading-[1.35] text-[var(--color-text-primary)]" data-text-bubble>{previewText(selected.body, "termii")}</div>
              ) : (
                <div className="mx-auto max-w-[600px] rounded-xl bg-[var(--color-background-primary)] p-5 shadow-[var(--shadow-sm)]">
                  <p className="text-xs text-[var(--color-text-tertiary)]">Subject</p>
                  <p className="mb-3 font-semibold text-[var(--color-text-primary)]">{selected.subject || "No subject"}</p>
                  <p className="whitespace-pre-wrap text-sm text-[var(--color-text-secondary)]">{selected.body}</p>
                </div>
              )}
            </div>
          </>
        )}
      </section>
    </div>
  );
}
