/**
 * #4931 D7 / G2 — Explorer brand Guest chat media and brand reactions.
 * Happy: a guest in a brand Guest chat has +, and a stored photo/video sends
 * with its media arguments. Adversarial: a removed guest has no +, view once is
 * never allowed there, and a file / view-once / legacy URL never sends as media.
 */
import {
  BRAND_REACTION_USER_ID,
  brandGuestAttachmentsAllowed,
  brandGuestFilesAllowed,
  brandGuestMediaFor,
  brandGuestMediaRpcArgs,
  brandGuestViewOnceAllowed,
} from '../brandGuestMedia';
import fs from 'node:fs';
import path from 'node:path';

const CONV = '11111111-2222-4333-8444-555555555555';
const PATH = `${CONV}/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.jpg`;

describe('#4931 D7 attachments in a brand Guest chat', () => {
  it('turns the + on for a guest in a brand Guest chat (happy)', () => {
    expect(brandGuestAttachmentsAllowed(true, { removed: false })).toBe(true);
    expect(brandGuestAttachmentsAllowed(true, null)).toBe(true);
  });
  it('keeps + off for a removed guest and never allows view once in a Guest chat (adversarial)', () => {
    expect(brandGuestAttachmentsAllowed(true, { removed: true })).toBe(false);
    expect(brandGuestViewOnceAllowed(true, { removed: false })).toBe(false);
    expect(brandGuestViewOnceAllowed(true, null)).toBe(true);
  });
  it('MessageInterface reads the gate from these helpers, not the old text-only rule', () => {
    const source = fs.readFileSync(path.join(__dirname, '../../components/MessageInterface.tsx'), 'utf8');
    expect(source).toContain('brandGuestAttachmentsAllowed(allowAttachments, brandGuest)');
    expect(source).toContain('const viewOnce = viewOnceAllowed && attachViewOnce;');
    expect(source).not.toContain('allowAttachments && !brandGuest;');
  });
  // [TEST-MOD-APPROVED #4969] D7 (Seth, 19 Dec): files are back in Guest chats; the send takes them.
  it('#4969 offers File in a brand Guest chat again; allowFiles=false (program chats, D5) still turns it off', () => {
    expect(brandGuestFilesAllowed(true, { removed: false })).toBe(true);
    expect(brandGuestFilesAllowed(true, {})).toBe(true);
    expect(brandGuestFilesAllowed(true, null)).toBe(true);
    expect(brandGuestFilesAllowed(false, null)).toBe(false);
    expect(brandGuestFilesAllowed(false, {})).toBe(false);
    const source = fs.readFileSync(path.join(__dirname, '../../components/MessageInterface.tsx'), 'utf8');
    expect(source).toContain('const filesAllowed = brandGuestFilesAllowed(allowFiles, brandGuest);');
    expect(source).toContain('allowFiles={filesAllowed}');
    expect(source).not.toContain('allowFiles={allowFiles}');
  });
});

describe('#4931 D7 media arguments', () => {
  it('sends a stored photo with its facts (happy)', () => {
    const media = brandGuestMediaFor({ type: 'image', fileUrl: PATH, fileSize: '2048', mediaWidth: 1600, mediaHeight: 1200, viewOnce: false });
    expect(media).toEqual({ type: 'image', path: PATH, thumbPath: null, mime: null, fileSize: 2048, width: 1600, height: 1200, durationMs: null });
    expect(brandGuestMediaRpcArgs(media)).toEqual({
      p_message_type: 'image', p_file_path: PATH, p_thumb_path: null, p_mime: null,
      p_file_size: 2048, p_width: 1600, p_height: 1200, p_duration_ms: null,
    });
    expect(brandGuestMediaRpcArgs(null)).toEqual({});
  });
  it('#4969 sends a stored document with its name, and a GIF by reference only (happy)', () => {
    const DOC = `${CONV}/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.pdf`;
    const file = brandGuestMediaFor({ type: 'file', fileUrl: DOC, fileName: 'Menu.pdf', fileSize: 900, mediaWidth: 10, mediaHeight: 10 });
    expect(file).toEqual({ type: 'file', path: DOC, thumbPath: null, mime: null, fileSize: 900, width: null, height: null, durationMs: null, fileName: 'Menu.pdf' });
    expect(brandGuestMediaRpcArgs(file)).toMatchObject({ p_message_type: 'file', p_file_path: DOC, p_file_name: 'Menu.pdf', p_width: null });
    const gif = { provider: 'giphy' as const, id: 'abc', mp4: 'https://media.giphy.com/a.mp4', webp: 'https://media.giphy.com/a.webp', still: 'https://media.giphy.com/a.gif', w: 200, h: 150 };
    expect(brandGuestMediaRpcArgs(brandGuestMediaFor({ type: 'gif', gif }))).toEqual({ p_message_type: 'gif', p_gif: gif });
    expect(brandGuestMediaFor({ type: 'gif', gif: null })).toBeNull();
  });
  // [TEST-MOD-APPROVED #4969] a file is no longer refused here (D7); the other refusals stand.
  it('never sends a view-once photo, a public URL or a photo not yet uploaded (adversarial)', () => {
    expect(brandGuestMediaFor({ type: 'file', fileUrl: null })).toBeNull();
    expect(brandGuestMediaFor({ type: 'image', fileUrl: PATH, viewOnce: true })).toBeNull();
    expect(brandGuestMediaFor({ type: 'image', fileUrl: 'https://x.supabase.co/storage/v1/object/public/messages/a.jpg' })).toBeNull();
    expect(brandGuestMediaFor({ type: 'image', fileUrl: null })).toBeNull();
    expect(brandGuestMediaFor({ type: 'text', fileUrl: PATH })).toBeNull();
    const args = brandGuestMediaRpcArgs({ type: 'video', path: PATH, width: 0, height: 99999, durationMs: -5 });
    expect(args.p_width).toBeNull();
    expect(args.p_height).toBeNull();
    expect(args.p_duration_ms).toBeNull();
    expect(Object.keys(args)).not.toContain('p_view_once');
  });
  it('a brand reaction never carries a uuid that could be a person', () => {
    expect(BRAND_REACTION_USER_ID).not.toMatch(/^[0-9a-f]{8}-/);
  });
});
