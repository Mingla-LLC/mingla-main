/**
 * issue #4921 — the one way the Host / buyer-web previews mount the full-screen
 * offering photo viewer. Native: the viewer itself, unchanged. Web
 * (LazyOfferingPhotoViewer.web.tsx): the viewer's code loads on intent, the
 * first time a photo is tapped, because the experience and trip previews live in
 * different web chunks and Metro would otherwise hoist the viewer into the eager
 * web __common chunk.
 */
export { OfferingPhotoViewer, type OfferingPhotoViewerProps } from "./OfferingPhotoViewer";
