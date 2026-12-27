// Issue #4931 — one question before something that can't be undone or that
// reaches many people. `ask`: { title, body, yes, no, danger, run } or null.
import { Modal, ModalBody, ModalFooter } from "../ui/Modal";
import { Button } from "../ui/Button";

export function AskDialog({ ask, busy = false, onClose }) {
  const no = () => { if (!busy) onClose(); };
  return (
    <Modal open={Boolean(ask)} onClose={no} title={ask?.title || ""} size="sm">
      <ModalBody><div className="text-pretty text-sm text-[var(--a-text2)]">{ask?.body}</div></ModalBody>
      <ModalFooter className="flex-wrap">
        <Button variant="secondary" className="min-h-11" disabled={busy} onClick={() => { no(); ask?.onNo?.(); }}>{ask?.no || "Go back"}</Button>
        <Button variant={ask?.danger ? "danger" : "primary"} className="min-h-11" loading={busy} onClick={ask?.run}>{ask?.yes}</Button>
      </ModalFooter>
    </Modal>
  );
}
