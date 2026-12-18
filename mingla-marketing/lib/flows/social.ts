// #4847 S3 — the social / URL field takes a handle (@name) or a link, never free text.
// Pure and unit tested. A handle is 2 to 30 of letters, digits, dots and underscores; a link is
// a web address with a dot in its host and no spaces. Anything else is refused with one line of help.

export type SocialRead =
  | { ok: true; kind: 'handle'; value: string }
  | { ok: true; kind: 'url'; value: string }
  | { ok: false; message: string }

export const SOCIAL_HELP = 'Use your @handle or paste your link.'
const HANDLE = /^@[A-Za-z0-9._]{2,30}$/
const HOST = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i

export function readSocial(raw: string): SocialRead {
  const v = raw.trim()
  if (v === '') return { ok: false, message: SOCIAL_HELP }
  if (/\s/.test(v)) return { ok: false, message: SOCIAL_HELP }
  if (v.startsWith('@')) {
    return HANDLE.test(v) ? { ok: true, kind: 'handle', value: v.toLowerCase() } : { ok: false, message: SOCIAL_HELP }
  }
  const withScheme = /^https?:\/\//i.test(v) ? v : `https://${v}`
  if (!/^https?:\/\//i.test(withScheme)) return { ok: false, message: SOCIAL_HELP }
  try {
    const u = new URL(withScheme)
    if (!HOST.test(u.hostname) || withScheme.length > 300) return { ok: false, message: SOCIAL_HELP }
    return { ok: true, kind: 'url', value: u.toString() }
  } catch {
    return { ok: false, message: SOCIAL_HELP }
  }
}
