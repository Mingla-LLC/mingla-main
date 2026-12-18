import { useContext } from "react";
import { ArrowLeft } from "lucide-react";
import { EmbeddedPageContext } from "../layout/embeddedPage";

// Issue #3802 (admin shell): the ONE page header. Every page starts with it,
// so the title is the same size, weight and place on every page.
// Invariant: I-3802-ADMIN-SHELL-ONE-FRAME (docs/INVARIANT_REGISTRY.md).
//
//   title        the page's name (the only <h1> on the page)
//   description  one line under the title (optional)
//   meta         small things that belong beside the title: a count, a state
//                badge (optional)
//   actions      buttons, right-aligned; they wrap under the title when the
//                page is narrow (optional)
//   back         { label, onClick }: a way back, above the title (optional)
//   tabs         the page's <Tabs>; it sits on the divider under the header
//                (optional)
//   titleId      an id for the <h1>, when a section is labelled by it
//   inline       #4255 (Work board v2): controls drawn on the title's own line,
//                one row that never wraps (the Work header: tabs, search,
//                filters, New card). The title keeps its one style. The row
//                is not overflow-hidden: its menus (views, Filters) open
//                below it and must not be clipped; the row fits by itself.
//
// A page puts nothing around this: no outer padding, width or centring. The
// shell sets those once (components/layout/AppShell.jsx).
export function PageHeader({ title, description, meta, actions, back, tabs, titleId, inline, phoneWrap = false }) {
  // #4130 (Wave 4b): inside another page's tab, only the controls are drawn;
  // the holding page owns the title.
  const embedded = useContext(EmbeddedPageContext);
  if (embedded) {
    if (!actions && !tabs) return null;
    return (
      <div className="flex min-w-0 flex-col gap-3">
        {actions && <div className="flex flex-wrap items-center justify-end gap-2">{actions}</div>}
        {tabs && <div className="min-w-0">{tabs}</div>}
      </div>
    );
  }
  const heading = (
    <h1
      id={titleId}
      className="shrink-0 break-words font-serif text-[34px] font-normal leading-none tracking-[-0.01em] text-[var(--color-text-primary)]"
    >
      {title}
    </h1>
  );
  if (inline) {
    return (
      <header data-page-header="inline" className={`flex h-12 min-w-0 flex-nowrap items-center gap-3 ${phoneWrap ? "max-[599.98px]:h-auto max-[599.98px]:flex-wrap max-[599.98px]:gap-y-2 @max-[780px]/work:h-auto @max-[780px]/work:flex-wrap @max-[780px]/work:gap-y-2" : ""}`}>
        {heading}
        {inline}
      </header>
    );
  }
  return (
    <header className="flex min-w-0 flex-col gap-3">
      {back && (
        <button
          type="button"
          onClick={back.onClick}
          title={back.label} className="-ml-1 inline-flex w-fit max-w-full items-center gap-1.5 whitespace-nowrap rounded-md px-1 py-0.5 text-[13px] font-medium text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] transition-colors duration-150 cursor-pointer"
        >
          <ArrowLeft aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0 truncate">{back.label}</span>
        </button>
      )}
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            {heading}
            {meta}
          </div>
          {description && (
            <p className="mt-0.5 max-w-[64ch] text-[13.5px] leading-5 text-[var(--color-text-secondary)]">
              {description}
            </p>
          )}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {tabs && <div className="min-w-0">{tabs}</div>}
    </header>
  );
}
