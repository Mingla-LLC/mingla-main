// #4737 rework (tester P1-1) — the ONE lazy owner of a brand's own links.
//
// The links feature (CustomLinksBlock, CustomLinkRow, the auto icons and the
// rules in customLinks.ts) ships in ONE on-demand chunk. Every surface reaches
// it through this loader: the public page only when the brand has links, the
// Host app's tap handler on a tap, and Edit brand's link sheet when it opens.
// No other module may import CustomLinksBlock, customLinkIcons or customLinks
// statically on business web: a second importer (or a second dynamic import
// inside the feature) makes Metro hoist the shared modules into the eager
// `__common` chunk (#4514, measured +17 KB here before this loader).
//
// Jest's Node VM does not enable native dynamic imports, so tests take the
// synchronous branch; Expo replaces NODE_ENV on export and drops it.
export type CustomLinksModule = typeof import("./CustomLinksBlock");

export const loadCustomLinks = (): Promise<CustomLinksModule> => {
  if (process.env.NODE_ENV === "test") {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return Promise.resolve(require("./CustomLinksBlock") as CustomLinksModule);
  }
  return import("./CustomLinksBlock");
};
