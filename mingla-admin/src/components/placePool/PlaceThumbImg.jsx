import { usePlacePhotoThumbSource } from "../../../../packages/place-photo-thumb/src/usePlacePhotoThumbSource.ts";

/**
 * Small-box place photo for admin lists: the 384px thumbnail only. Not for lightboxes or full-size previews.
 */
export function PlaceThumbImg({ src, ...rest }) {
  const thumb = usePlacePhotoThumbSource(src);
  return <img {...rest} src={thumb.uri ?? src} />;
}
