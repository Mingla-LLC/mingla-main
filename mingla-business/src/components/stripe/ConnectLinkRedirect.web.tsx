// #4736 — web build: web keeps its hosted pages (the .web route siblings), so
// the phone redirect stays out of the boot chunk. Never rendered on web.
// Same exports as ConnectLinkRedirect.tsx (i-1378 web-shim export parity).
export const connectLinkRedirectTarget = (_brandId: unknown): string => "/(tabs)/account";
export const ConnectLinkRedirect = (): null => null;
export default ConnectLinkRedirect;
