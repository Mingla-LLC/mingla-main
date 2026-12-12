// #4847 B1: a small stored thumbnail for a library file, made in the browser (no Supabase Image Transformations,
// #1643). Pictures: createImageBitmap honouring EXIF orientation, scaled to 320 px on the long side, JPEG ~0.8.
// Videos: one frame at 0.5 s where the browser can decode it. HEIC and anything the browser cannot draw: no thumb
// (the row shows a type tile). Never throws; resolves null when it cannot make one.

export const THUMB_PX = 320;

function scale(w, h) {
  const k = Math.min(1, THUMB_PX / Math.max(w, h));
  return [Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k))];
}

function toJpeg(source, w, h) {
  const [tw, th] = scale(w, h);
  const canvas = document.createElement("canvas");
  canvas.width = tw; canvas.height = th;
  const ctx = canvas.getContext("2d");
  if (!ctx) return Promise.resolve(null);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, tw, th);
  ctx.drawImage(source, 0, 0, tw, th);
  return new Promise((ok) => canvas.toBlob((b) => ok(b && b.size > 0 ? b : null), "image/jpeg", 0.8));
}

async function pictureThumb(blob) {
  if (typeof createImageBitmap !== "function") return null;
  const bmp = await createImageBitmap(blob, { imageOrientation: "from-image" });
  try {
    const out = await toJpeg(bmp, bmp.width, bmp.height);
    return out ? { blob: out, width: bmp.width, height: bmp.height } : null;
  } finally { bmp.close?.(); }
}

function videoThumb(blob) {
  return new Promise((ok) => {
    const url = URL.createObjectURL(blob);
    const v = document.createElement("video");
    let done = false;
    const finish = (val) => { if (done) return; done = true; URL.revokeObjectURL(url); v.removeAttribute("src"); v.load?.(); ok(val); };
    const timer = setTimeout(() => finish(null), 8000);
    v.muted = true; v.playsInline = true; v.preload = "auto";
    v.onerror = () => { clearTimeout(timer); finish(null); };
    v.onloadedmetadata = () => { try { v.currentTime = Math.min(0.5, (v.duration || 1) / 2); } catch { clearTimeout(timer); finish(null); } };
    v.onseeked = async () => {
      clearTimeout(timer);
      try {
        const out = v.videoWidth ? await toJpeg(v, v.videoWidth, v.videoHeight) : null;
        finish(out ? { blob: out, width: v.videoWidth, height: v.videoHeight, duration_ms: Math.round((v.duration || 0) * 1000) || null } : null);
      } catch { finish(null); }
    };
    v.src = url;
  });
}

/** { blob, width, height, duration_ms? } or null. `kind` is the library kind (image | video). */
export async function makeThumb(blob, kind) {
  try {
    if (typeof document === "undefined" || !blob) return null;
    if (kind === "image") return await pictureThumb(blob);
    if (kind === "video") return await videoThumb(blob);
  } catch { /* the row shows a type tile */ }
  return null;
}
