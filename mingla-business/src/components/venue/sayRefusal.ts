/**
 * #5022: says a refused booking change in the app's own toast, which outlives
 * the screen it was made on, and stays until it is dismissed.
 */
import { registerSignOutCleanup } from "../../utils/signOutCleanups";
import { nextToastEntryId, useToastStore } from "../ui/toastStore";

const shown = new Set<number>();
let account = 0;
registerSignOutCleanup(() => {
  account += 1;
  for (const id of shown) useToastStore.getState().remove(id);
  shown.clear();
});

/** Take it when the change is sent: once that account signs out, it says nothing. */
export function refusalTeller(): (message: string) => void {
  const sentBy = account;
  return (message) => {
    const { toasts, upsert, remove } = useToastStore.getState();
    if (sentBy !== account || toasts.some((toast) => shown.has(toast.id) && toast.message === message)) return;
    const id = nextToastEntryId();
    shown.add(id);
    const onDismiss = (): void => {
      shown.delete(id);
      remove(id);
    };
    upsert({ id, kind: "error", message, onDismiss, testID: "venue-refusal" });
  };
}
