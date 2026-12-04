// #4736 — web build: web keeps its hosted pages (the .web route siblings), so
// the phone redirect stays out of the boot chunk. Never rendered on web.
export const ConnectLinkRedirect = (): null => null;
export default ConnectLinkRedirect;
