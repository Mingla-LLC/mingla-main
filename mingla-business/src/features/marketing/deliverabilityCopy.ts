/**
 * #4962 — every word the Host app says about how email leaves Mingla: gradual
 * ("paced") sends, honest progress, the health warning and pause, the list
 * counts, and the quiet "Sent from" line. Pure functions and constants so the
 * words are tested once and every surface (card, report, composer, sheet) says
 * the same thing.
 *
 * Rules the copy keeps (design page, sections 1 to 4):
 *  - never a tier, "updates", "probation" or a threshold;
 *  - never who complained: a spam complaint reads exactly like an unsubscribe;
 *  - times are "about"; the hours come from the server's estimate.
 */


export * from "./deliverabilityLabels";
export * from "./deliverabilityTime";
export * from "./deliverabilityComposerCopy";
export * from "./deliverabilityProgressCopy";
export * from "./deliverabilityReportCopy";
export * from "./deliverabilityBannerCopy";
export * from "./deliverabilityListCopy";
