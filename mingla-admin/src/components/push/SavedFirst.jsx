// Issue #4931 — someone else saved first. What this person typed stays in the
// boxes; they look at the other version, then keep theirs or take it.
import { useEffect, useRef } from "react";
import { Button } from "../ui/Button";
import { HINT } from "./parts";

/** `clash`: { who, theirs: [{ label, text }] | null, loading, failed }. `what` is "alert" or "push". */
export function SavedFirst({ clash, what, onSee, onKeep, onTake }) {
  const box = useRef(null);
  useEffect(() => { box.current?.focus(); box.current?.scrollIntoView?.({ block: "nearest" }); }, []);
  return (
    <div ref={box} tabIndex={-1} role="alert" className="mb-4 rounded-[14px] border border-[var(--a-line)] p-4 outline-none">
      <p className="text-balance text-base font-semibold text-[var(--a-text)]">{clash.who || "Someone else"} changed this {what}</p>
      {clash.theirs ? (
        <>
          <dl className="my-2 grid gap-2">
            {clash.theirs.map((line) => (
              <div key={line.label}><dt className="text-[13px] text-[var(--a-muted)]">{line.label}</dt><dd className="whitespace-pre-line break-words text-sm text-[var(--a-text)]">{line.text}</dd></div>
            ))}
          </dl>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" className="min-h-11" onClick={onTake}>Use theirs</Button>
            <Button className="min-h-11" onClick={onKeep}>Keep mine</Button>
          </div>
        </>
      ) : (
        <>
          <p className={HINT}>{clash.failed ? "Their version didn’t load. Your words are still here." : "Your words are kept. Look at theirs first."}</p>
          <Button className="mt-3 min-h-11" loading={clash.loading} onClick={onSee}>{clash.failed ? "Try again" : "See their version"}</Button>
        </>
      )}
    </div>
  );
}
