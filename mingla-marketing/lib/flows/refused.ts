// #4847 final gate 3 - an answer the server refused is always marked on its field.
//
// A flow step the server refuses answers 400 { error: 'validation', field } (forms-submit flowRefusedField, from the
// SQL DETAIL): a contact key (name, email, phone) or one of the step's own field keys. The page marks that field with
// a message and focuses it, so "1 answer needs a fix" never shows with nothing marked. Pure.
import { errorMessage, type FormField } from '@/lib/forms/contract'

/** What a submit handed to the page may say back: nothing (it went on), a line to show, or a refused field. */
export type StepProblem = string | { message: string; field: string | null } | null

type FieldLike = Pick<FormField, 'key' | 'type'>

/** The rendered field a refusal names: its own key, else the contact kind (name, email, phone) by the field's type. */
export function refusedFieldKey(fields: readonly FieldLike[], refused: string | null | undefined): string | null {
  if (!refused) return null
  if (fields.some((f) => f.key === refused)) return refused
  const type = refused === 'phone' ? 'phone' : refused === 'email' ? 'email' : refused === 'name' ? 'name' : null
  return type ? fields.find((f) => f.type === type)?.key ?? null : null
}

/** The words under a refused field: "add it" when it is empty, else "check it", in the field's own words. */
export function refusedFieldMessage(field: FieldLike | undefined, value: unknown): string {
  const empty = value === undefined || value === null || (typeof value === 'string' && value.trim() === '')
  return errorMessage(field?.type ?? null, empty ? 'required' : 'invalid')
}
