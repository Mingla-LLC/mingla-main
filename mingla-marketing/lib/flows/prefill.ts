// #4847 S3 — masked prefill from a link token. The server's preview returns only masked details
// ("Tolu B.", "+234 ••• 4418", "t•••@domain"), so the page can say who the link is for without
// holding their contact. A masked value is never sent back as an answer: the person confirms by
// typing the real one. "Not you?" clears the whole card and the token drops out of every request.

export interface PrefillCard {
  kind: 'outreach' | 'handoff'
  /** What we may show: a first name and an initial, a masked phone, a masked email. */
  masked: { name?: string; phone?: string; email?: string; business?: string }
  source_label: string
}

export const MASK = '•'

/** True for any value the server masked (it carries a bullet). */
export function isMasked(v: string | null | undefined): boolean {
  return typeof v === 'string' && v.includes(MASK)
}

export function prefillCardOf(raw: unknown): PrefillCard | null {
  if (typeof raw !== 'object' || raw === null) return null
  const r = raw as Record<string, unknown>
  if (r.kind !== 'outreach' && r.kind !== 'handoff') return null
  const m = (typeof r.masked === 'object' && r.masked !== null ? r.masked : {}) as Record<string, unknown>
  const pick = (k: string): string | undefined => (typeof m[k] === 'string' && (m[k] as string).trim() !== '' ? (m[k] as string).slice(0, 80) : undefined)
  const masked = { name: pick('name'), phone: pick('phone'), email: pick('email'), business: pick('business') }
  if (!masked.name && !masked.phone && !masked.email) return null
  return { kind: r.kind, masked, source_label: r.kind === 'handoff' ? 'From your Mingla set-up' : 'From your link' }
}

/** The token as the page may keep it: exactly 43 URL-safe characters, else nothing. */
export function cleanToken(raw: string | null | undefined): string | null {
  return typeof raw === 'string' && /^[A-Za-z0-9_-]{43}$/.test(raw) ? raw : null
}

/** What a masked field shows, and whether the person has to type the real value. */
export function maskedHint(card: PrefillCard | null, field: 'name' | 'phone' | 'email'): string | null {
  const v = card?.masked[field]
  return v ?? null
}

/** The first name a card may greet with ("Tolu B." gives "Tolu"). */
export function greetingFrom(card: PrefillCard | null): string | null {
  const n = card?.masked.name
  if (!n || isMasked(n)) return null
  const first = n.trim().split(/\s+/)[0]
  return first ? first : null
}

/** A form field as a moved form's own About you carries it (lib/forms/contract FormField, the parts read here). */
export interface MovedFieldLike { key: string; type: string; required: boolean; placeholder?: string; help?: string }

/**
 * #4847 retest P1-E - a moved form's own fields, dressed with the masked card exactly as a flow's About you is: the
 * phone and email say what the link holds and ask the person to type it to confirm, the name shows the masked name and
 * is no longer required (the server fills it from the card). Nothing is filled in as a value: a masked value is never
 * sent back as an answer. With no card the fields come back as they are.
 * #4847 retest 2 P3-2: the link already names the card, so the name is optional whenever there is a card, also when
 * the card holds no name to show (a tool report's card is often known by its email only).
 */
export function movedFieldsWithPrefill<F extends MovedFieldLike>(fields: readonly F[], card: PrefillCard | null): F[] {
  if (!card) return fields.slice()
  const hint = (v: string) => `On your link: ${v}. Type it to confirm.`
  return fields.map((f) => {
    const kind = f.type === 'phone' || f.key === 'whatsapp' || f.key === 'phone' ? 'phone'
      : f.type === 'email' || f.key === 'email' ? 'email'
      : f.type === 'name' || f.key === 'name' ? 'name' : null
    if (kind === 'phone' && card.masked.phone) return { ...f, help: hint(card.masked.phone) }
    if (kind === 'email' && card.masked.email) return { ...f, placeholder: card.masked.email, help: hint(card.masked.email) }
    if (kind === 'name') return card.masked.name ? { ...f, placeholder: card.masked.name, required: false } : { ...f, required: false }
    return f
  })
}
