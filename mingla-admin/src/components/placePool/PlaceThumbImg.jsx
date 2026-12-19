import { usePlacePhotoThumbSource } from "../../../../packages/place-photo-thumb/src/usePlacePhotoThumbSource.ts";

/**
 * Small-box place photo for admin lists: the 384px thumb first, the original
 * once if the thumb is missing. Not for lightboxes or full-size previews.
 */
export function PlaceThumbImg({ src, onError, ...rest }) {
  const thumb = usePlacePhotoThumbSource(src);
  return (
    <img
      {...rest}
      src={thumb.uri ?? src}
      onError={(event) => {
        if (!thumb.onError() && onError) onError(event);
      }}
    />
  );
}
