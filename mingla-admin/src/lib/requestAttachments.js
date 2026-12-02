// Issue #4677 — photos on a new request, with no React and no network of its
// own (the callers pass the uploaders, so node tests can fake them).
//
//   Message a host: the request is made first (issue_4677_request_create has
//   no attachment ids), then each staged photo is uploaded to the new
//   conversation and sent to the host right after the first message in one
//   support-send reply, exactly as the Support composer sends images.
//   Internal only: no host conversation exists, so each staged photo becomes a
//   file on the new Work card (ops-work-files; staff only).
import { buildSendBody } from "../components/support/supportComposerModel.js";

/** Upload staged photos to the host conversation and send them as one reply. */
export async function sendHostPhotos({ supportTicketId, staged, deps }) {
  if (!staged?.length) return { ok: true, attachmentIds: [] };
  if (!supportTicketId) return { ok: false, error: "The conversation wasn’t found, so the photos weren’t sent." };
  const attachmentIds = [];
  try {
    for (const item of staged) {
      attachmentIds.push(await deps.uploadImage({
        ticketId: supportTicketId, blob: item.blob, mime: item.mime, width: item.width, height: item.height, isInternal: false,
      }));
    }
  } catch (error) {
    return { ok: false, error: error?.message || "A photo didn’t upload." };
  }
  const sent = await deps.sendMessage(buildSendBody({ ticketId: supportTicketId, mode: "reply", content: "", attachmentIds }));
  if (!sent?.ok) return { ok: false, error: sent?.error || "The photos weren’t sent." };
  return { ok: true, attachmentIds };
}

/** Put staged photos on the new Work card as picture files. */
export async function attachCardPhotos({ cardId, staged, makeFile, deps, keyFor }) {
  if (!staged?.length) return { ok: true, fileIds: [] };
  const fileIds = [];
  try {
    for (const [index, item] of staged.entries()) {
      const file = makeFile(item);
      const row = await deps.uploadCardFile(cardId, file, { kind: "image", mime: item.mime, key: keyFor(index) });
      if (row?.id) fileIds.push(row.id);
    }
  } catch (error) {
    return { ok: false, error: error?.message || "A photo didn’t upload.", fileIds };
  }
  return { ok: true, fileIds };
}
