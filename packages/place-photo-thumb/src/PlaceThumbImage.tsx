import React from "react";
import { Image, View } from "react-native";
import type { ImageProps } from "react-native";
import { usePlacePhotoThumbSource } from "./usePlacePhotoThumbSource.ts";

export type PlaceThumbImageProps = Omit<ImageProps, "source"> & {
  /** The stored (full-size) photo URL. The wrapper derives the thumb itself. */
  uri: string | null | undefined;
};

/**
 * Small-box place photo: thumb first, the original once if the thumb fails.
 * With no URL it renders an empty View of the same style, so the box keeps its
 * size (callers that have a placeholder keep their own branch). Never use it for hero, detail, lightbox or wide-card imagery.
 */
export function PlaceThumbImage({
  uri,
  onError,
  ...rest
}: PlaceThumbImageProps): React.ReactElement {
  const thumb = usePlacePhotoThumbSource(uri);
  if (thumb.uri === null) return <View style={rest.style} />;
  return (
    <Image
      {...rest}
      source={{ uri: thumb.uri }}
      onError={(event) => {
        if (!thumb.onError()) onError?.(event);
      }}
    />
  );
}
