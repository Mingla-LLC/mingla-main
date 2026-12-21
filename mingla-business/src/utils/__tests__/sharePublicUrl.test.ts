import { readFileSync } from "fs";
import path from "path";

import { beforeEach, describe, expect, jest, test } from "@jest/globals";

let mockPlatformOS = "ios";
const mockShare = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockSetStringAsync = jest.fn<(...args: unknown[]) => Promise<void>>();

jest.mock("react-native", () => ({
  Platform: {
    get OS() {
      return mockPlatformOS;
    },
  },
  Share: {
    share: (...args: unknown[]) => mockShare(...args),
  },
}));

jest.mock("expo-clipboard", () => ({
  setStringAsync: (...args: unknown[]) => mockSetStringAsync(...args),
}));

// eslint-disable-next-line import/first
import {
  buildAndroidPublicShareMessage,
  buildPublicShareBody,
  buildPublicShareText,
  copyPublicUrl,
  sharePublicUrl,
} from "../sharePublicUrl";

const repoFile = (relativePath: string): string =>
  readFileSync(path.join(process.cwd(), relativePath), "utf8");

const canonicalUrl = "https://host.usemingla.com/e/test-stripe/great-free-event";

const countOccurrences = (source: string, needle: string): number =>
  source.split(needle).length - 1;

const setNavigator = (value: unknown): void => {
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value,
  });
};

describe("sharePublicUrl helpers", () => {
  beforeEach(() => {
    mockPlatformOS = "ios";
    mockShare.mockReset();
    mockSetStringAsync.mockReset();
    mockShare.mockResolvedValue({ action: "sharedAction" });
    mockSetStringAsync.mockResolvedValue(undefined);
    setNavigator(undefined);
  });

  test("native copy writes the exact canonical public URL to expo-clipboard", async () => {
    await copyPublicUrl(canonicalUrl);

    expect(mockSetStringAsync).toHaveBeenCalledWith(canonicalUrl);
  });

  test("web copy writes the exact canonical public URL to navigator.clipboard", async () => {
    const writeText = jest.fn<(...args: unknown[]) => Promise<void>>();
    writeText.mockResolvedValue(undefined);
    mockPlatformOS = "web";
    setNavigator({ clipboard: { writeText } });

    await copyPublicUrl(canonicalUrl);

    expect(writeText).toHaveBeenCalledWith(canonicalUrl);
  });

  test("iOS native share payload carries the SEO public URL in the text AND the url item", async () => {
    // [TEST-MOD-APPROVED #3187] This test pinned the iOS defect itself: the URL
    // stripped out of `message` and carried only in `url`, so a target that
    // reads just the text item pasted the prose with no link (Seth's report).
    // iOS now puts the link in the text too, so the payload holds it TWICE by
    // design — once in `message`, once in `url` — and the text holds it once.
    await sharePublicUrl({
      title: "Great Free Event",
      url: canonicalUrl,
      description: "A free Mingla QA event.",
    });

    expect(mockShare).toHaveBeenCalledWith({
      title: "Great Free Event",
      url: canonicalUrl,
      message: `A free Mingla QA event.\n${canonicalUrl}`,
    });
    const payload = JSON.stringify(mockShare.mock.calls);
    expect(countOccurrences(payload, canonicalUrl)).toBe(2);
    const [{ message }] = mockShare.mock.calls[0] as [{ message: string }];
    expect(countOccurrences(message, canonicalUrl)).toBe(1);
    expect(payload).not.toContain("exp://");
    expect(payload).not.toContain("localhost");
    expect(payload).not.toContain("https://mingla.com/e");
    expect(payload).not.toContain("business.mingla.com");
  });

  test("android native share payload includes the SEO public URL once in message", async () => {
    mockPlatformOS = "android";

    await sharePublicUrl({
      title: "Great Free Event",
      url: canonicalUrl,
      description: "A free Mingla QA event.",
    });

    expect(mockShare).toHaveBeenCalledWith({
      title: "Great Free Event",
      message: `A free Mingla QA event.\n${canonicalUrl}`,
    });
    const payload = JSON.stringify(mockShare.mock.calls);
    expect(countOccurrences(payload, canonicalUrl)).toBe(1);
    expect(payload).not.toContain("exp://");
    expect(payload).not.toContain("localhost");
    expect(payload).not.toContain("https://mingla.com/e");
    expect(payload).not.toContain("business.mingla.com");
  });

  test("web share payload carries the SEO public URL exactly once", async () => {
    const webShare = jest.fn<(...args: unknown[]) => Promise<void>>();
    webShare.mockResolvedValue(undefined);
    mockPlatformOS = "web";
    setNavigator({ share: webShare });

    await sharePublicUrl({
      title: "Great Free Event",
      url: canonicalUrl,
      description: "A free Mingla QA event.",
    });

    expect(webShare).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Great Free Event",
        url: canonicalUrl,
        text: "A free Mingla QA event.",
      }),
    );
    const payload = JSON.stringify(webShare.mock.calls);
    expect(countOccurrences(payload, canonicalUrl)).toBe(1);
    expect(payload).not.toContain("exp://");
    expect(payload).not.toContain("localhost");
    expect(payload).not.toContain("https://mingla.com/e");
    expect(payload).not.toContain("business.mingla.com");
  });

  test("share body excludes the URL while android share text includes it once", () => {
    expect(
      buildPublicShareBody({
        title: "Great Free Event",
        url: canonicalUrl,
        description: "A free Mingla QA event.",
      }),
    ).toBe("A free Mingla QA event.");

    expect(
      buildPublicShareBody({
        title: "Great Free Event",
        url: canonicalUrl,
        description: `Already includes ${canonicalUrl}`,
      }),
    ).toBe("Already includes");

    expect(
      buildPublicShareBody({
        title: "Great Free Event",
      }),
    ).toBe("Great Free Event");

    expect(
      buildAndroidPublicShareMessage({
        title: "Great Free Event",
        url: canonicalUrl,
        description: "A free Mingla QA event.",
      }),
    ).toBe(`A free Mingla QA event.\n${canonicalUrl}`);

    expect(
      buildAndroidPublicShareMessage({
        title: "Great Free Event",
        url: canonicalUrl,
      }),
    ).toBe(`Great Free Event\n${canonicalUrl}`);

    expect(
      buildAndroidPublicShareMessage({
        title: "Great Free Event",
        url: canonicalUrl,
        description: `Already includes ${canonicalUrl}`,
      }),
    ).toBe(`Already includes\n${canonicalUrl}`);

    expect(
      buildPublicShareText({
        title: "Great Free Event",
        url: canonicalUrl,
        description: "A free Mingla QA event.",
      }),
    ).toBe(`A free Mingla QA event.\n${canonicalUrl}`);
  });

  test("ShareModal guards copy/share with pending state and preserves copy toasts", () => {
    // [TEST-MOD-APPROVED #3988] Share and Copy share one busy lock, while the
    // common target can be either the prepared share or the validated canonical
    // fallback produced after a retryable preview failure.
    const source = repoFile("src/components/ui/ShareModal.tsx") +
      repoFile("src/components/ui/ShareModalContent.tsx");
    expect(source).toContain("const [busy, setBusy]");
    // [TEST-MOD-APPROVED #4969] Share is never held on a readiness check; the full link is the target from frame one.
    expect(source).toContain("if (!shareTarget || busy) return;");
    expect(source).toContain("setBusy(true)");
    expect(source).toContain("setBusy(false)");
    expect(source).toContain("const actionsOff = !shareTarget || busy;");
    expect(source).toContain("await copyPublicUrl(shareTarget.url);");
    expect(source).toContain("Couldn't copy the link. Please try again.");
    expect(source).not.toContain("Tap Share via to copy on iOS / Android.");
  });
});
