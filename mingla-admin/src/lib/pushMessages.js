// MINGLA-INVARIANT: I-4931-ADMIN-NO-STALE-ERROR | issue #4931 | On Admin's Push page an error never outlives its cause: the next message, an edit, or leaving takes it down.
//
// Issue #4931 — what the Push page says after something was pressed. Admin's
// errors stay until they are closed, and the shared message box can't know when
// the cause is gone, so this page takes its own errors down.
const AFTER_LEAVING_MS = 8000;

export function pushMessages(addToast, removeToast) {
  let errors = [];
  let away = false;
  const clear = () => { const old = errors; errors = []; old.forEach(removeToast); };
  return {
    clear,
    fail: (title) => {
      clear();
      // An answer that comes after leaving is still said, but not left standing on someone else's page.
      const id = addToast({ variant: "error", title, ...(away ? { duration: AFTER_LEAVING_MS } : {}) });
      if (!away) errors.push(id);
    },
    say: (message) => { clear(); addToast({ variant: "success", ...message }); },
    arrive: () => { away = false; },
    leave: () => { away = true; clear(); },
  };
}
