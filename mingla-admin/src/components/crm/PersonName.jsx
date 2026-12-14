// #4847 M29: one host card = one person. Lists show "Person · Business"; a card whose person is not known yet
// shows its business with a small "no contact yet" mark.
import { NO_CONTACT_WORDS, cardNameParts } from "../../lib/personCardModel";

export function PersonName({ row, className = "", nameClassName = "", businessClassName = "text-[var(--a-text2,var(--color-text-tertiary))] font-normal", stacked = false }) {
  const { title, business, unknown } = cardNameParts(row);
  return (
    <span data-person-name="" className={`min-w-0 break-words ${className}`}>
      <span className={nameClassName}>{title}</span>
      {business && (stacked
        ? <span data-business-line="" className={`block text-[12.5px] ${businessClassName}`}>{business}</span>
        : <span data-business-line="" className={businessClassName}> · {business}</span>)}
      {unknown && (
        <span data-no-contact="" className="ml-1.5 inline-flex items-center whitespace-nowrap rounded-full border border-dashed border-[var(--gray-400)] px-1.5 align-middle text-[11px] font-medium leading-4 text-[var(--color-text-tertiary)]">
          {NO_CONTACT_WORDS}
        </span>
      )}
    </span>
  );
}
