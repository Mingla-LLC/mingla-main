/**
 * #4943 — Host photos that can become place photos carry a device-made thumbnail.
 *
 * Contract: a venue gallery photo and a brand cover each upload `<stem>_thumb.jpg` beside the
 * original; when the thumbnail cannot be made the original is removed and the upload throws, so
 * no URL is ever handed back without its thumbnail. Menu photos are never thumbed. The client
 * path rule is the server's `buildThumbPathFromObjectPath` rule.
 *
 * fails-on-revert: delete the `uploadBrandCoverThumb` call in venueGalleryService or
 * brandCoverService → the "uploads the thumbnail" and "removes the original" cases fail.
 */
const mockUpload = jest.fn();
const mockRemove = jest.fn();
const mockGetPublicUrl = jest.fn();
const mockReadBytes = jest.fn();
const mockMakeThumb = jest.fn();
const mockVerify = jest.fn();

jest.mock("../supabase", () => ({
  supabase: {
    storage: {
      from: () => ({ upload: mockUpload, remove: mockRemove, getPublicUrl: mockGetPublicUrl }),
    },
  },
}));
jest.mock("../brandAvatarFileReader", () => ({ readBrandAvatarFileBytes: mockReadBytes }));
jest.mock("../brandCoverFileReader", () => ({ readBrandCoverFileBytes: mockReadBytes }));
jest.mock("../venueGalleryDeviceMedia", () => ({ launchGalleryImagePicker: jest.fn() }));
jest.mock("../brandCoverThumb", () => ({ makeBrandCoverThumbBytes: mockMakeThumb }));
jest.mock("../../utils/brandAvatarRules", () => ({ generateBrandAvatarPathToken: () => "tok" }));
jest.mock("../../utils/brandCoverRules", () => ({
  ...jest.requireActual("../../utils/brandCoverRules"),
  generateBrandCoverPathToken: () => "ctok",
  verifyBrandCoverPublicUrl: mockVerify,
}));

// eslint-disable-next-line import/first
import { uploadGalleryPhoto } from "../venueGalleryService";
// eslint-disable-next-line import/first
import { uploadBrandCover } from "../brandCoverService";
// eslint-disable-next-line import/first
import { brandCoverThumbPath, BRAND_COVER_THUMB_SIZE, BRAND_COVER_THUMB_JPEG_QUALITY } from "../brandCoverThumbRules";

/** Copy of supabase/functions/backfill-place-photo-thumbs/index.ts buildThumbPathFromObjectPath. */
function serverThumbPath(objectPath: string): string | null {
  const cleaned = objectPath.split("?")[0];
  const lastSlash = cleaned.lastIndexOf("/");
  if (lastSlash < 0) return null;
  const dirPart = cleaned.slice(0, lastSlash + 1);
  const basename = cleaned.slice(lastSlash + 1);
  if (!basename) return null;
  const dotIdx = basename.lastIndexOf(".");
  const stem = dotIdx > 0 ? basename.slice(0, dotIdx) : basename;
  return `${dirPart}${stem}_thumb.jpg`;
}

const THUMB = new Uint8Array([9, 9]);

beforeEach(() => {
  jest.clearAllMocks();
  mockReadBytes.mockResolvedValue({ bytes: new Uint8Array([1, 2, 3]).buffer, byteLength: 3 });
  mockUpload.mockResolvedValue({ error: null });
  mockRemove.mockResolvedValue({ error: null });
  mockGetPublicUrl.mockImplementation((p: string) => ({ data: { publicUrl: `https://x.test/brand_covers/${p}` } }));
  mockMakeThumb.mockResolvedValue(THUMB);
  mockVerify.mockResolvedValue(undefined);
});

describe("#4943 thumbnail path rule", () => {
  it("matches the server rule and the server's thumb shape", () => {
    for (const p of ["b/gallery/tok.jpeg", "b/cover/a.b.png", "b/gallery/noext", "b/g/x.heic?v=2", "noslash.jpg", "b/"]) {
      expect(brandCoverThumbPath(p)).toBe(serverThumbPath(p));
    }
    expect(BRAND_COVER_THUMB_SIZE).toBe(384);
    expect(BRAND_COVER_THUMB_JPEG_QUALITY).toBe(0.8);
  });
});

describe("#4943 venue gallery upload", () => {
  const asset = { uri: "file:///p.jpg", mimeType: "image/jpeg", fileName: "p.jpg", fileSize: 3 };

  it("uploads <stem>_thumb.jpg beside a gallery photo", async () => {
    await expect(uploadGalleryPhoto("b", asset)).resolves.toBe("https://x.test/brand_covers/b/gallery/tok.jpg");
    expect(mockMakeThumb).toHaveBeenCalledWith("file:///p.jpg");
    expect(mockUpload).toHaveBeenCalledWith("b/gallery/tok_thumb.jpg", THUMB, expect.objectContaining({ contentType: "image/jpeg", upsert: true }));
    expect(mockRemove).not.toHaveBeenCalled();
  });

  it("removes the original and throws thumb_failed when the thumbnail cannot be made", async () => {
    mockMakeThumb.mockRejectedValue(new Error("decode"));
    await expect(uploadGalleryPhoto("b", asset)).rejects.toEqual(expect.objectContaining({ code: "thumb_failed" }));
    expect(mockRemove).toHaveBeenCalledWith(["b/gallery/tok.jpg"]);
    expect(mockGetPublicUrl).not.toHaveBeenCalled();
  });

  it("removes the original when the thumbnail upload fails", async () => {
    mockUpload.mockResolvedValueOnce({ error: null }).mockResolvedValueOnce({ error: new Error("503") });
    await expect(uploadGalleryPhoto("b", asset)).rejects.toEqual(expect.objectContaining({ code: "thumb_failed" }));
    expect(mockRemove).toHaveBeenCalledWith(["b/gallery/tok.jpg"]);
  });

  it("makes no thumbnail for a menu photo", async () => {
    await expect(uploadGalleryPhoto("b", asset, "menu")).resolves.toBe("https://x.test/brand_covers/b/menu/tok.jpg");
    expect(mockMakeThumb).not.toHaveBeenCalled();
    expect(mockUpload).toHaveBeenCalledTimes(1);
  });
});

describe("#4943 brand cover upload", () => {
  const input = { uri: "file:///c.png", mimeType: "image/png", fileName: "c.png", fileSize: 3 };

  it("uploads the cover's thumbnail and removes the previous cover's thumbnail too", async () => {
    const result = await uploadBrandCover("b", input as never, {
      previousPublicUrl: "https://x.supabase.co/storage/v1/object/public/brand_covers/b/old.jpg",
    });
    const thumb = brandCoverThumbPath(result.storagePath);
    expect(mockUpload).toHaveBeenCalledWith(thumb, THUMB, expect.objectContaining({ contentType: "image/jpeg" }));
    expect(mockRemove).toHaveBeenCalledWith(["b/old.jpg", "b/old_thumb.jpg"]);
  });

  it("removes the original and throws when the thumbnail cannot be made", async () => {
    mockMakeThumb.mockRejectedValue(new Error("decode"));
    await expect(uploadBrandCover("b", input as never)).rejects.toEqual(
      expect.objectContaining({ code: "upload_failed", message: "We couldn't prepare that photo. Try a different one." }),
    );
    expect(mockRemove).toHaveBeenCalledTimes(1);
    const removed = mockRemove.mock.calls[0][0] as string[];
    expect(removed).toHaveLength(1);
    expect(mockUpload.mock.calls[0][0]).toBe(removed[0]);
    expect(mockVerify).not.toHaveBeenCalled();
  });
});
