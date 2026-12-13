import { useEffect, useRef } from "react";
import { X } from "lucide-react";

const SIZE_CLASSES = {
  sm: "max-w-[480px]",
  md: "max-w-[640px]",
  lg: "max-w-[800px]",
  xl: "max-w-[1240px]",
};

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function Modal({ open, onClose, title, size = "md", destructive = false, children }) {
  const overlayRef = useRef(null);
  const modalRef = useRef(null);
  const previousFocusRef = useRef(null);

  // Keep the latest onClose in a ref so the keydown effect only depends on
  // `open`. Prior versions depended on `handleEscape` (which depended on
  // onClose), so any parent re-render that recreated an inline onClose prop
  // re-fired the effect — its cleanup re-focused the launcher button, which
  // stole focus from any input the user was typing in. (ORCH-0708 surfaced
  // this when typing in the LabelEditor textareas: only 1 char per refresh.)
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!open) return undefined;

    previousFocusRef.current = document.activeElement;
    document.body.style.overflow = "hidden";

    const handleEscape = (e) => {
      if (e.key !== "Escape") return;
      const tag = document.activeElement?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
        document.activeElement.blur();
        return;
      }
      onCloseRef.current?.();
    };

    const handleTabKey = (e) => {
      if (e.key !== "Tab" || !modalRef.current) return;
      const focusable = modalRef.current.querySelectorAll(FOCUSABLE_SELECTOR);
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (e.shiftKey) {
        if (document.activeElement === first) { e.preventDefault(); last.focus(); }
      } else {
        if (document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    };

    document.addEventListener("keydown", handleEscape);
    document.addEventListener("keydown", handleTabKey);
    requestAnimationFrame(() => {
      // Focus the modal container, not the first button (which is the X close button)
      modalRef.current?.focus();
    });

    return () => {
      document.removeEventListener("keydown", handleEscape);
      document.removeEventListener("keydown", handleTabKey);
      document.body.style.overflow = "";
      if (previousFocusRef.current?.focus) previousFocusRef.current.focus();
    };
  }, [open]);

  if (!open) return null;

  return (
    <div
      ref={overlayRef}
      onMouseDown={(e) => { if (e.target === overlayRef.current) onClose(); }}
      className="fixed inset-0 flex items-center justify-center p-4 bg-black/50 backdrop-blur-[4px] motion-safe:animate-[fade-in_200ms_ease-out]"
      style={{ zIndex: "var(--z-modal)" }}
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      <div
        ref={modalRef}
        tabIndex={-1}
        className={[
          "w-full bg-[var(--color-background-primary)] rounded-xl shadow-[var(--shadow-xl)]",
          "motion-safe:animate-[scale-in_200ms_ease-out]",
          SIZE_CLASSES[size] || SIZE_CLASSES.md,
          "max-h-[calc(100vh-32px)] flex flex-col",
        ].join(" ")}
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-[var(--gray-200)] shrink-0">
          <h2 className={`text-lg font-semibold ${destructive ? "text-[var(--color-error-700)]" : "text-[var(--color-text-primary)]"}`}>
            {title}
          </h2>
          <button
            onClick={onClose}
            className="flex h-11 w-11 items-center justify-center rounded-lg text-[var(--color-text-secondary)] hover:bg-[var(--gray-100)] transition-colors duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-brand-700)]"
            aria-label="Close"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function ModalBody({ children, className = "" }) {
  return (
    <div className={`p-6 overflow-y-auto flex-1 max-h-[70vh] ${className}`}>
      {children}
    </div>
  );
}

export function ModalFooter({ children, className = "" }) {
  return (
    <div className={`flex items-center justify-end gap-2 px-6 py-4 border-t border-[var(--gray-200)] shrink-0 ${className}`}>
      {children}
    </div>
  );
}
