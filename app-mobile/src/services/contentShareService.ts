import { buildShortShareUrl, isShortShareCode, type ShareDestination, type ShareFactsV1, type ShareMediaIdentity } from '@mingla/sharing';
import type { PublicShareDetails } from './contentShareAdapter';

export type ContentShareRead = {
  state: 'active'; gone: false; shortCode: string; version: number;
  facts: ShareFactsV1; media: ShareMediaIdentity | null;
  destination: ShareDestination;
  publicDetails: PublicShareDetails | null;
  /** #4814: the sender's opt-in display name, from the top-level `sharedBy`. */
  sharedBy: ContentShareSharedBy | null;
};

export type ContentShareSharedBy = { firstName: string; avatarUrl: string | null };

/**
 * #4814: read the top-level `sharedBy` of /api/content-share/<code>. The first
 * name is trimmed and capped at 80 characters; an avatar that is not an
 * absolute https URL becomes null. Anything else gives null.
 */
export function parseContentShareSharedBy(value: unknown): ContentShareSharedBy | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const firstName = typeof raw.firstName === 'string' ? raw.firstName.trim().slice(0, 80).trim() : '';
  if (firstName.length === 0) return null;
  let avatarUrl: string | null = null;
  if (typeof raw.avatarUrl === 'string') {
    try {
      const url = new URL(raw.avatarUrl);
      avatarUrl = url.protocol === 'https:' && url.hostname.length > 0 ? raw.avatarUrl : null;
    } catch {
      avatarUrl = null;
    }
  }
  return { firstName, avatarUrl };
}

export type ContentShareReadErrorCode = 'not_found' | 'gone' | 'temporarily_unavailable';

export class ContentShareReadError extends Error {
  constructor(readonly code: ContentShareReadErrorCode) {
    super(code);
    this.name = 'ContentShareReadError';
  }
}

export async function readContentShare(code: string): Promise<ContentShareRead> {
  if (!isShortShareCode(code)) throw new ContentShareReadError('not_found');
  const response = await fetch(`https://usemingla.com/api/content-share/${encodeURIComponent(code)}`, {
    headers: { accept: 'application/json' },
  });
  if (!response.ok) {
    if (response.status === 410) throw new ContentShareReadError('gone');
    if (response.status === 404) throw new ContentShareReadError('not_found');
    throw new ContentShareReadError('temporarily_unavailable');
  }
  const body = await response.json();
  if (!body?.contentShare || body.contentShare.shortCode !== code) throw new ContentShareReadError('not_found');
  // Exercise the package-owned canonical grammar at the read boundary too.
  buildShortShareUrl(code);
  return {
    ...body.contentShare,
    publicDetails: body.contentShare.publicDetails ?? null,
    sharedBy: parseContentShareSharedBy(body.sharedBy),
  } as ContentShareRead;
}
