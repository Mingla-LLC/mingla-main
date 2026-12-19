// Issue #4959 §8.4 — the side sheet for a play or a saved audience: New play, Edit, Duplicate, Save as play (from
// People) and History (with Restore). Only admins reach it; the database refuses anyone else. Saving sends the
// revision the sheet opened with, so a second admin's change is never overwritten (stale_revision).
import { useCallback, useEffect, useMemo, useState } from "react";
import { X } from "lucide-react";
import { Button } from "../ui/Button";
import { Modal, ModalBody, ModalFooter } from "../ui/Modal";
import { Spinner } from "../ui/Spinner";
import { AddFilterMenu } from "./AddFilterMenu";
import {
  audienceErrorMessage,
  canSaveSheet,
  chipFor,
  cleanAudienceFilter,
  definitionFromSheet,
  sheetChipsFrom,
  staleDetail,
  whenWords,
} from "../../lib/audienceModel";
import { audienceHistory, listAudiences, restoreAudience, saveAudience, savePlayGroup } from "../../services/audienceService";
import { formatRelativeTime } from "../../lib/formatters";

const NEW_GROUP = "__new__";
const fmt = (value) => Number(value || 0).toLocaleString();

function Chip({ field, value, onRemove, accent = false }) {
  return (
    <span className={`inline-flex min-h-[30px] max-w-full items-center gap-1 whitespace-nowrap rounded-full border pl-2.5 pr-1 text-[12.5px] ${accent ? "border-[var(--color-brand-500)]" : "border-[var(--gray-300)]"}`}>
      <i className="not-italic text-[var(--color-text-tertiary)]">{field}</i>
      <b className="max-w-[160px] truncate font-semibold" title={value}>{value}</b>
      <button type="button" onClick={onRemove} aria-label={`Remove ${field}`} className="grid h-[22px] w-[22px] place-items-center rounded-full text-[var(--color-text-tertiary)] hover:bg-[var(--gray-100)]">
        <X className="h-3 w-3" aria-hidden="true" />
      </button>
    </span>
  );
}

function historyWords(rev, current) {
  const action = { create: "created", edit: "edited", archive: "archived", unarchive: "restored from Archived", restore: `restored revision ${rev.restored_from}`, seed: "built by Mingla", migrate: "moved from a browser" }[rev.action] || rev.action;
  const when = rev.changed_at ? new Date(rev.changed_at).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "";
  return `Rev ${rev.revision}${rev.revision === current ? " (current)" : ""} · ${rev.changed_by_name || rev.changed_by} · ${when} · ${action}`;
}

/**
 * @param {object} props
 * @param {"new"|"edit"|"duplicate"|"history"} props.mode
 * @param {"play"|"audience"} props.kind
 * @param {object|null} props.item          the play or audience (edit, duplicate, history)
 * @param {Array<{key:string,value:string}>} [props.prefillChips]  Save as play from People
 */
export function PlaySheet({ open, mode, kind = "play", item = null, prefillChips = null, data: givenData = null, callEdgeFunction = null, facets = null, languages = [], onClose, onSaved, onChanged }) {
  // The sheet is mounted only while open, so every field starts from the item (edit, duplicate) or the People
  // filter (Save as play) each time it opens.
  const initialGoal = cleanAudienceFilter(item?.goal);
  const [loadedData, setLoadedData] = useState(null);
  const data = givenData || loadedData;
  const [name, setName] = useState(() => (item ? (mode === "duplicate" ? `${item.name} (copy)` : item.name) : ""));
  const [description, setDescription] = useState(item?.description || "");
  const [pickedGroup, setGroupId] = useState(item?.group_id || "");
  const [newGroup, setNewGroup] = useState("");
  const [chips, setChips] = useState(() => (item ? sheetChipsFrom(item) : Array.isArray(prefillChips) ? prefillChips : []));
  const [lists, setLists] = useState(item?.definition?.lists || []);
  const [excludeLists, setExcludeLists] = useState(item?.definition?.exclude_lists || []);
  const [goal, setGoal] = useState(Object.keys(initialGoal).length ? { key: Object.keys(initialGoal)[0], value: Object.values(initialGoal)[0] } : null);
  const [message, setMessage] = useState(item?.message || "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const [nameError, setNameError] = useState(null);
  const [stale, setStale] = useState(null);
  const [addOpen, setAddOpen] = useState(false);
  const [goalOpen, setGoalOpen] = useState(false);
  const [live, setLive] = useState(null);
  const [history, setHistory] = useState(null);
  const [historyError, setHistoryError] = useState(null);
  const [restoreAsk, setRestoreAsk] = useState(null);
  const [restoring, setRestoring] = useState(false);
  const isPlay = kind === "play";
  const editing = mode === "edit" && item;
  const groupId = pickedGroup || (isPlay && data?.groups?.length ? data.groups[0].id : "");

  useEffect(() => {
    if (!open || givenData) return undefined;
    let cancelled = false;
    listAudiences().then((d) => { if (!cancelled) setLoadedData(d); }).catch((e) => { if (!cancelled) setError(e.message); });
    return () => { cancelled = true; };
  }, [givenData, open]);

  // History view.
  useEffect(() => {
    if (!open || mode !== "history" || !item) return undefined;
    let cancelled = false;
    audienceHistory(item.id).then((h) => { if (!cancelled) setHistory(h.revisions || []); })
      .catch((e) => { if (!cancelled) setHistoryError(e.message); });
    return () => { cancelled = true; };
  }, [item, mode, open]);

  const definition = useMemo(() => definitionFromSheet({ chips, lists, excludeLists }), [chips, excludeLists, lists]);
  const goalFilter = useMemo(() => (goal ? { [goal.key]: goal.value } : null), [goal]);

  // The live line: "172 in the play · 14 reached the goal and left".
  useEffect(() => {
    if (!open || mode === "history" || !callEdgeFunction || (!chips.length && !lists.length)) return undefined;
    let cancelled = false;
    const timer = setTimeout(() => {
      setLive((current) => ({ ...(current || {}), loading: true }));
      callEdgeFunction({ action: "audience_counts", draft: { definition, goal: goalFilter } })
        .then((result) => { if (!cancelled) setLive({ loading: false, ...(result?.counts?.draft || { matched: 0, goal_reached: 0 }) }); })
        .catch(() => { if (!cancelled) setLive({ loading: false, error: true }); });
    }, 400);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [callEdgeFunction, chips.length, definition, goalFilter, lists.length, mode, open]);

  const listName = useCallback((id) => (data?.lists || []).find((l) => l.id === id)?.name || "A list", [data]);
  const names = useMemo(() => ({ language: Object.fromEntries((languages || []).map((l) => [l.value, l.label])) }), [languages]);

  async function save({ asNew = false } = {}) {
    if (!canSaveSheet({ name, chips, lists })) return;
    setSaving(true);
    setError(null);
    setNameError(null);
    try {
      let group = groupId;
      if (isPlay && groupId === NEW_GROUP) {
        const created = await savePlayGroup(newGroup);
        group = created.id;
      }
      const payload = {
        kind,
        name: name.trim(),
        description: description.trim(),
        group_id: isPlay ? group : null,
        definition,
        goal: goalFilter,
        goal_label: goal ? `${chipFor(goal.key, goal.value, { as: "done", names }).value}` : null,
        message: message.trim(),
      };
      const row = await saveAudience({
        id: editing && !asNew ? item.id : null,
        expectedRevision: editing && !asNew ? item.revision : null,
        payload,
      });
      onSaved?.(row, { created: !editing || asNew });
    } catch (e) {
      const text = `${e.code || ""} ${e.message || ""}`;
      if (/name_taken/.test(text)) setNameError(isPlay ? "A play with this name already exists." : "An audience with this name already exists.");
      else if (/stale_revision/.test(text)) setStale(staleDetail(e) || {});
      else setError(audienceErrorMessage(e));
    } finally {
      setSaving(false);
    }
  }

  async function loadTheirs() {
    try {
      const fresh = await listAudiences();
      setLoadedData(fresh);
      const theirs = (fresh.audiences || []).find((a) => a.id === item?.id);
      if (theirs) onChanged?.(theirs);
      setStale(null);
    } catch (e) {
      setError(audienceErrorMessage(e));
    }
  }

  async function confirmRestore() {
    if (!restoreAsk || !item) return;
    setRestoring(true);
    try {
      const row = await restoreAudience({ id: item.id, revision: restoreAsk, expectedRevision: item.revision });
      setRestoreAsk(null);
      onSaved?.(row, { created: false, restored: true });
    } catch (e) {
      setRestoreAsk(null);
      setHistoryError(audienceErrorMessage(e));
    } finally {
      setRestoring(false);
    }
  }

  if (!open) return null;
  const title = mode === "history" ? `History · ${item?.name || ""}` : isPlay ? (editing ? "Edit play" : "New play") : (editing ? "Edit audience" : "Save audience");
  const saveLabel = isPlay ? "Save play" : "Save audience";
  const inputClass = "h-9 w-full rounded-lg border border-[var(--gray-300)] bg-[var(--color-background-primary)] px-3 text-sm text-[var(--color-text-primary)] outline-none focus:border-[var(--color-brand-500)]";

  return (
    <>
      <div className="fixed inset-0 z-40 bg-black/30" onMouseDown={onClose} aria-hidden="true" />
      <div role="dialog" aria-modal="true" aria-label={title} className="fixed inset-y-0 right-0 z-50 flex w-[420px] max-w-full flex-col gap-3.5 overflow-y-auto border-l border-[var(--color-text-primary)] bg-[var(--color-background-primary)] p-5 shadow-xl max-[640px]:w-full">
        <div className="flex items-center justify-between gap-3">
          <h2 className="min-w-0 truncate text-lg font-semibold text-[var(--color-text-primary)]" title={title}>{title}</h2>
          <button type="button" onClick={onClose} className="whitespace-nowrap rounded-lg px-2.5 py-1.5 text-sm font-semibold hover:bg-[var(--gray-100)]">Close</button>
        </div>

        {mode === "history" ? (
          <div className="grid gap-2">
            {historyError && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{historyError}</p>}
            {history === null && !historyError ? <div className="flex items-center gap-2 text-sm"><Spinner size="xs" /> Loading history…</div> : (history || []).map((rev) => (
              <div key={rev.revision} className="flex items-center justify-between gap-3 rounded-lg border border-[var(--gray-200)] px-3 py-2 text-sm">
                <span className="min-w-0">{historyWords(rev, item?.revision)}</span>
                {rev.revision < (item?.revision || 0) && (
                  <button type="button" onClick={() => setRestoreAsk(rev.revision)} className="shrink-0 whitespace-nowrap text-xs font-semibold text-[var(--color-brand-700)] hover:underline">Restore</button>
                )}
              </div>
            ))}
          </div>
        ) : (
          <>
            {stale && (
              <div role="alert" className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
                <p>Someone changed this play after you opened it.{stale.updated_by_name ? ` (${stale.updated_by_name}${stale.updated_at ? `, ${whenWords(formatRelativeTime(stale.updated_at))}` : ""})` : ""}</p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <button type="button" onClick={() => void loadTheirs()} className="whitespace-nowrap rounded-lg border border-amber-300 px-2.5 py-1 text-xs font-semibold">Load theirs</button>
                  <button type="button" onClick={() => void save({ asNew: true })} className="whitespace-nowrap rounded-lg border border-amber-300 px-2.5 py-1 text-xs font-semibold">Save as new</button>
                </div>
              </div>
            )}
            {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>}
            <label className="grid gap-1.5 text-[13px] font-semibold">
              Name
              <input value={name} maxLength={80} onChange={(e) => { setName(e.target.value); setNameError(null); }} className={inputClass} aria-invalid={Boolean(nameError)} />
              {nameError && <span className="text-xs font-normal text-[var(--color-error-700)]">{nameError}</span>}
            </label>
            <label className="grid gap-1.5 text-[13px] font-semibold">
              One-line description
              <input value={description} maxLength={200} onChange={(e) => setDescription(e.target.value)} className={inputClass} />
            </label>
            {isPlay && (
              <label className="grid gap-1.5 text-[13px] font-semibold">
                Group
                <select value={groupId} onChange={(e) => setGroupId(e.target.value)} className={inputClass}>
                  {(data?.groups || []).map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
                  <option value={NEW_GROUP}>New group…</option>
                </select>
                {groupId === NEW_GROUP && <input value={newGroup} maxLength={40} placeholder="Group name" onChange={(e) => setNewGroup(e.target.value)} className={inputClass} aria-label="New group name" />}
              </label>
            )}
            <div>
              <div className="mb-2 text-[13px] font-semibold">Who's in it</div>
              <div className="relative flex flex-wrap items-center gap-1.5">
                {chips.map((chip, i) => {
                  const c = chipFor(chip.key, chip.value, { names });
                  return <Chip key={`${chip.key}:${i}`} field={c.field} value={c.value} onRemove={() => setChips(chips.filter((_, j) => j !== i))} />;
                })}
                {lists.map((id) => <Chip key={`list:${id}`} field="List" value={listName(id)} onRemove={() => setLists(lists.filter((x) => x !== id))} />)}
                {excludeLists.map((id) => <Chip key={`not:${id}`} field="Not in list" value={listName(id)} onRemove={() => setExcludeLists(excludeLists.filter((x) => x !== id))} />)}
                <span className="relative">
                  <button id="play-sheet-add-filter" type="button" onClick={() => { setGoalOpen(false); setAddOpen(!addOpen); }} className="min-h-[30px] whitespace-nowrap rounded-full border border-dashed border-[var(--gray-300)] px-2.5 text-[13px] font-semibold">+ Add filter</button>
                  {addOpen && (
                    <AddFilterMenu
                      facets={facets}
                      languages={languages}
                      usedKeys={chips.map((c) => c.key)}
                      lists={data?.lists || []}
                      usedLists={[...lists, ...excludeLists]}
                      onPick={(chip) => { setChips([...chips, chip]); setAddOpen(false); }}
                      onPickList={({ id, mode: listMode }) => {
                        if (listMode === "include") setLists([...lists, id]);
                        else setExcludeLists([...excludeLists, id]);
                        setAddOpen(false);
                      }}
                      onClose={() => setAddOpen(false)}
                      triggerId="play-sheet-add-filter"
                    />
                  )}
                </span>
              </div>
            </div>
            <div>
              <div className="mb-2 text-[13px] font-semibold">{isPlay ? "Goal" : "Leave out"}</div>
              <div className="relative flex flex-wrap items-center gap-1.5">
                {goal ? (() => {
                  const c = chipFor(goal.key, goal.value, { as: isPlay ? "done" : "goal", names });
                  return <Chip field={c.field} value={c.value} accent onRemove={() => setGoal(null)} />;
                })() : (
                  <span className="relative">
                    <button id="play-sheet-add-goal" type="button" onClick={() => { setAddOpen(false); setGoalOpen(!goalOpen); }} className="min-h-[30px] whitespace-nowrap rounded-full border border-dashed border-[var(--gray-300)] px-2.5 text-[13px] font-semibold">{isPlay ? "+ Add goal" : "+ Leave out"}</button>
                    {goalOpen && (
                      <AddFilterMenu
                        facets={facets}
                        languages={languages}
                        onPick={(chip) => { setGoal(chip); setGoalOpen(false); }}
                        onClose={() => setGoalOpen(false)}
                        triggerId="play-sheet-add-goal"
                      />
                    )}
                  </span>
                )}
              </div>
              {isPlay && <p className="mt-1.5 text-xs text-[var(--color-text-tertiary)]">People leave the play on their own once they reach the goal.</p>}
            </div>
            {isPlay && (
              <label className="grid gap-1.5 text-[13px] font-semibold">
                Suggested message
                <textarea value={message} maxLength={500} rows={3} onChange={(e) => setMessage(e.target.value)} className="w-full rounded-lg border border-[var(--gray-300)] bg-[var(--color-background-primary)] px-3 py-2 text-sm font-normal outline-none focus:border-[var(--color-brand-500)]" />
              </label>
            )}
            <p className="text-sm text-[var(--color-text-secondary)]" aria-live="polite">
              {!live || (!chips.length && !lists.length) ? "Add a filter or a list to see who's in it." : live.loading ? "Counting…" : live.error ? "Couldn't count." : (
                <><b className="text-[var(--color-text-primary)]">{fmt(Number(live.matched) - Number(live.goal_reached))}</b> in the {isPlay ? "play" : "audience"} · <b className="text-[var(--color-text-primary)]">{fmt(live.goal_reached)}</b> {isPlay ? "reached the goal and left" : "left out"}</>
              )}
            </p>
            <div className="mt-auto flex justify-end gap-2 pt-2">
              <Button variant="secondary" onClick={onClose} disabled={saving}>Cancel</Button>
              <Button onClick={() => void save()} loading={saving} disabled={!canSaveSheet({ name, chips, lists }) || (isPlay && groupId === NEW_GROUP && !newGroup.trim())}>{saveLabel}</Button>
            </div>
          </>
        )}
      </div>

      <Modal open={restoreAsk !== null} onClose={() => !restoring && setRestoreAsk(null)} title="Restore revision" size="sm">
        <ModalBody><p className="text-sm text-[var(--color-text-secondary)]">Restore revision {restoreAsk}? This makes a new revision; nothing is lost.</p></ModalBody>
        <ModalFooter>
          <Button variant="secondary" onClick={() => setRestoreAsk(null)} disabled={restoring}>Cancel</Button>
          <Button onClick={() => void confirmRestore()} loading={restoring}>Restore</Button>
        </ModalFooter>
      </Modal>
    </>
  );
}
