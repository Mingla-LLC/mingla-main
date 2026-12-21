// #4912 bundle C — Admin › Explorer app › New explorer nudge
// (#/explorer-save-nudge). Where the words of the two new-explorer messages
// are typed, per live city and for everyone else, and where the test accounts
// are listed. It also shows whether the messages are switched on (the switch
// itself is in Feature flags) and what went out in the last 30 days.
// Staff only: the page default (lib/access.js) and is_admin_user on the server.
import { useCallback, useMemo, useState } from "react";
import { PageHeader } from "../components/ui/PageHeader";
import { Button } from "../components/ui/Button";
import { Input, Textarea } from "../components/ui/Input";
import { LoadError } from "../components/ui/LoadError";
import { Skeleton } from "../components/ui/Skeleton";
import { useServerRead } from "../hooks/useServerRead";
import {
  COUNT_COLUMNS, FIELDS, PAGE_COPY, changeField, changeTestAccount, charCount, checkDraft, copyGroups, countRows, draftFor, isDirty, pageActions, reconcileDraft,
  savedWords, statusAfterTyping, submitDraft, testAccounts, warnings,
} from "../lib/explorerSaveNudgeModel";
import {
  explorerSaveNudgeErrorWords, fetchExplorerSaveNudge, saveExplorerSaveNudgeCopy, setExplorerSaveNudgeTestAccount,
} from "../services/explorerSaveNudgeService";

const TH = "whitespace-nowrap border-b border-[var(--a-line)] bg-[var(--a-panel)] px-4 py-3 text-left font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-[var(--color-text-tertiary)]";
const TD = "px-4 py-3.5";
const SECTION = "overflow-hidden rounded-2xl border border-[var(--a-line)] bg-[var(--color-background-primary)] shadow-[var(--a-shadow)]";
const BANNER = "rounded-xl border border-[var(--a-line)] bg-[var(--a-soft)] px-4 py-3 text-sm font-medium text-[var(--color-text-primary)]";

export function CountsTable({ data }) {
  const rows = countRows(data);
  return (
    <div className="overflow-x-auto">
      <table data-admin-table="" data-nudge-counts="" className="w-full border-collapse text-sm">
        <thead>
          <tr>
            <th scope="col" className={TH}>Message</th>
            {COUNT_COLUMNS.map((c) => <th key={c.key} scope="col" className={`${TH} !text-right`}>{c.label}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.step} data-nudge-count-step={r.step} className="border-b border-[var(--a-line)] last:border-0">
              <th scope="row" className={`${TD} text-left font-semibold text-[var(--color-text-primary)]`}>{r.label}</th>
              {COUNT_COLUMNS.map((c) => <td key={c.key} className={`${TD} text-right tabular-nums`}>{r[c.key]}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** One message's four boxes. `onSave(draft)` resolves when saved or rejects with the server's error. */
export function CopyForm({ groupName, step, onSave, initialDraft }) {
  const [form, setForm] = useState(() => ({ draft: initialDraft || draftFor(step.copy), base: step.copy ?? null }));
  const [status, setStatus] = useState({ kind: "idle", words: "" });
  // The page was read again (after a save here or elsewhere): take the new copy, but never
  // over something typed since.
  if ((form.base?.updatedAt ?? null) !== (step.copy?.updatedAt ?? null)) {
    setForm((f) => reconcileDraft(f.draft, f.base, step.copy));
  }
  const draft = form.draft;
  const setDraft = (next) => setForm((f) => ({ ...f, draft: typeof next === "function" ? next(f.draft) : next }));
  const check = checkDraft(draft);
  const dirty = isDirty(draft, step.copy);
  const submit = async (e) => {
    e.preventDefault();
    if (status.kind === "saving") return;
    setStatus({ kind: "saving", words: "" });
    setStatus(await submitDraft(draft, onSave, explorerSaveNudgeErrorWords));
  };
  return (
    <form onSubmit={submit} data-nudge-copy-form={step.step} className="flex flex-col gap-3 border-t border-[var(--a-line)] px-4 py-4 first:border-t-0">
      <div>
        <h3 className="text-sm font-semibold text-[var(--color-text-primary)]">{step.label}</h3>
        <p className="text-xs text-[var(--color-text-tertiary)]">
          {step.when}{step.copy ? (step.copy.updatedAt ? ` · saved ${savedWords(step.copy.updatedAt)}` : "") : " · no copy yet"}
        </p>
      </div>
      {FIELDS.map((f) => {
        const n = charCount(draft[f.key]);
        const props = {
          label: f.label,
          value: draft[f.key],
          "aria-label": `${groupName}, ${step.label}: ${f.label}`,
          helper: `${n} of ${f.max}`,
          error: n > f.max ? `${n} of ${f.max}: too long` : undefined,
          onChange: (e) => { setDraft((d) => changeField(d, f.key, e.target.value)); setStatus(statusAfterTyping); },
        };
        return f.multiline
          ? <Textarea key={f.key} {...props} className="!font-sans" rows={f.key === "emailBody" ? 6 : 2} />
          : <Input key={f.key} {...props} />;
      })}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" size="sm" disabled={!dirty || status.kind === "saving"}>
          {status.kind === "saving" ? "Saving…" : check.ok && check.clear && step.copy ? "Remove this message" : "Save"}
        </Button>
        {status.words ? (
          <p role="status" data-nudge-copy-status={status.kind}
            className={`text-xs ${status.kind === "error" ? "text-[var(--color-error-500)]" : "text-[var(--color-text-secondary)]"}`}>
            {status.words}
          </p>
        ) : null}
      </div>
    </form>
  );
}

export function TestAccounts({ data, onSet }) {
  const rows = testAccounts(data);
  const [email, setEmail] = useState("");
  const [status, setStatus] = useState({ kind: "idle", words: "" });
  const run = async (address, on) => {
    if (status.kind === "saving") return;
    setStatus({ kind: "saving", words: "" });
    const result = await changeTestAccount(address, on, onSet, explorerSaveNudgeErrorWords);
    setStatus(result);
    if (on && result.kind === "saved") setEmail("");
  };
  return (
    <div className="flex flex-col gap-3 px-4 py-4" data-nudge-test-accounts="">
      {rows.length === 0 ? (
        <p className="text-sm text-[var(--color-text-secondary)]" data-nudge-test-empty="">{PAGE_COPY.testEmpty}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {rows.map((t) => (
            <li key={t.userId} data-nudge-test-account={t.userId} className="flex flex-wrap items-center justify-between gap-3 text-sm">
              <span className="min-w-0 break-all text-[var(--color-text-primary)]">{t.email || "An account with no email"}</span>
              {t.email ? (
                <Button variant="secondary" size="sm" disabled={status.kind === "saving"} onClick={() => run(t.email, false)}
                  aria-label={`Remove ${t.email} from the test accounts`}>Remove</Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      <form className="flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); run(email, true); }}>
        <div className="w-72 max-w-full">
          <Input label="Add by account email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
        <Button type="submit" size="sm" disabled={!email.trim() || status.kind === "saving"}>Add</Button>
      </form>
      {status.words ? (
        <p role="status" data-nudge-test-status={status.kind}
          className={`text-xs ${status.kind === "error" ? "text-[var(--color-error-500)]" : "text-[var(--color-text-secondary)]"}`}>
          {status.words}
        </p>
      ) : null}
    </div>
  );
}

/**
 * Everything under the header, from one read's state. Loading shows skeletons;
 * a failed first read says why with Retry and draws no form.
 */
export function NudgeView({ state, onSaveCopy, onSetTestAccount }) {
  const data = state.data;
  if (!data) {
    if (state.status === "error") {
      return <LoadError title="Couldn't load the nudge" message={explorerSaveNudgeErrorWords(state.error)} onRetry={state.retry} />;
    }
    return (
      <div className="flex flex-col gap-6" aria-busy="true" aria-label="Loading the nudge" data-nudge-loading="">
        <Skeleton height={48} rounded="12px" />
        <Skeleton height={140} rounded="16px" />
        <Skeleton height={320} rounded="16px" />
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-6" data-nudge-ready="" aria-busy={state.status === "refreshing" || undefined}>
      <p role="status" data-nudge-switch={data.on ? "on" : "off"} className={BANNER}>
        {data.on ? PAGE_COPY.on : (
          <>Switched off. Only the test accounts below get these messages. Turn it on in{" "}
            <a href="#/feature-flags" className="underline">Feature flags</a> (explorer_save_nudge).</>
        )}
      </p>
      {warnings(data).map((w) => <p key={w} role="status" data-nudge-warning="" className={BANNER}>{w}</p>)}
      {state.status === "error" ? (
        <LoadError title="Couldn't refresh the nudge" message={explorerSaveNudgeErrorWords(state.error)} onRetry={state.retry} />
      ) : null}

      <section className={SECTION}>
        <div className="border-b border-[var(--a-line)] px-4 py-3">
          <h2 className="text-[15px] font-semibold text-[var(--color-text-primary)]">{PAGE_COPY.countsTitle}</h2>
        </div>
        <CountsTable data={data} />
      </section>

      <div className="flex flex-col gap-2">
        <h2 className="text-[15px] font-semibold text-[var(--color-text-primary)]">{PAGE_COPY.copyTitle}</h2>
        <p className="text-xs text-[var(--color-text-tertiary)]">{PAGE_COPY.copyHint}</p>
      </div>
      {copyGroups(data).map((g) => (
        <section key={g.key} className={SECTION} data-nudge-group={g.key} aria-label={`Copy for ${g.name}`}>
          <div className="border-b border-[var(--a-line)] bg-[var(--a-panel)] px-4 py-3">
            <h3 className="text-[15px] font-semibold text-[var(--color-text-primary)]">{g.name}</h3>
          </div>
          {g.steps.map((s) => (
            <CopyForm key={`${g.key}:${s.step}`} groupName={g.name} step={s}
              onSave={(draft) => onSaveCopy(g.cityId, s.step, draft)} />
          ))}
        </section>
      ))}

      <section className={SECTION}>
        <div className="border-b border-[var(--a-line)] px-4 py-3">
          <h2 className="text-[15px] font-semibold text-[var(--color-text-primary)]">{PAGE_COPY.testTitle}</h2>
          <p className="text-xs text-[var(--color-text-tertiary)]">{PAGE_COPY.testHint}</p>
        </div>
        <TestAccounts data={data} onSet={onSetTestAccount} />
      </section>

      <ul className="list-disc space-y-1 pl-5 text-xs text-[var(--color-text-tertiary)]" data-nudge-notes="">
        {PAGE_COPY.notes.map((n) => <li key={n}>{n}</li>)}
      </ul>
    </div>
  );
}

export function ExplorerSaveNudgePage() {
  const load = useCallback(() => fetchExplorerSaveNudge(), []);
  const state = useServerRead(load);
  const { retry } = state;
  const actions = useMemo(
    () => pageActions({ saveCopy: saveExplorerSaveNudgeCopy, setTestAccount: setExplorerSaveNudgeTestAccount, retry }),
    [retry],
  );
  return (
    <div className="flex flex-col gap-6" data-explorer-save-nudge-page="">
      <PageHeader title={PAGE_COPY.title} description={PAGE_COPY.description} />
      <NudgeView state={state} onSaveCopy={actions.onSaveCopy} onSetTestAccount={actions.onSetTestAccount} />
    </div>
  );
}

export default ExplorerSaveNudgePage;
