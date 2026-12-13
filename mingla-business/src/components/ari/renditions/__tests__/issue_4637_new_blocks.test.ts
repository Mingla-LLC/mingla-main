import fs from "node:fs";
import path from "node:path";

import { buildAriUiCapabilities } from "../ariRenditionCapabilities";
import { parseAriRendition } from "../ariRenditionProtocol";

const rendition = (block: Record<string, unknown>) => ({
  schema_version: 2,
  rendition_id: "issue-4637",
  kind: "result",
  title: "Answer",
  body: "Here is the answer.",
  blocks: [block],
});

describe("#4637 Wave 3 client rendition contract", () => {
  it("advertises additive features without changing base block_types", () => {
    const capabilities = buildAriUiCapabilities({
      platform: "ios",
      appVersion: null,
      runtimeVersion: null,
    });
    expect(capabilities.features?.extra_blocks).toEqual([
      "diff",
      "checklist",
      "preview",
      // #4599: the events-list card.
      "event_list",
    ]);
    expect(capabilities.features?.metric_series).toBe(1);
    expect(capabilities.block_types).not.toContain("diff");
    expect(capabilities.block_types).not.toContain("checklist");
    expect(capabilities.block_types).not.toContain("preview");
  });

  it("strictly parses bounded metric deltas and series", () => {
    const parsed = parseAriRendition(
      rendition({
        type: "metrics",
        version: 1,
        id: "metrics",
        items: [
          {
            id: "revenue",
            label: "Revenue",
            value: "$125",
            delta: {
              direction: "up",
              percent: 25,
              period_label: "previous 30 days",
              good: "up",
            },
            series: {
              points: [10, 12, 11, 15],
              period_label: "30 days",
            },
          },
        ],
      }),
    );
    expect(parsed?.schema_version).toBe(2);
    expect(
      parsed && parsed.schema_version === 2 ? parsed.blocks[0] : null,
    ).toMatchObject({
      type: "metrics",
      items: [
        {
          delta: { direction: "up" },
          series: { points: [10, 12, 11, 15] },
        },
      ],
    });

    expect(
      parseAriRendition(
        rendition({
          type: "metrics",
          version: 1,
          id: "bad-series",
          items: [
            {
              id: "revenue",
              label: "Revenue",
              value: "$125",
              series: {
                points: Array.from({ length: 31 }, (_, index) => index),
                period_label: "31 days",
              },
            },
          ],
        }),
      ),
    ).toBeNull();
  });

  it.each([
    {
      type: "diff",
      version: 1,
      id: "diff",
      rows: [{ id: "title", label: "Title", before: "Before", after: "After" }],
    },
    {
      type: "checklist",
      version: 1,
      id: "checklist",
      items: [{ id: "cover", label: "Add a cover", state: "todo" }],
    },
    {
      type: "preview",
      version: 1,
      id: "preview",
      subject: "event",
      fields: [{ id: "title", label: "Title", value: "Friday Dinner" }],
      media_url: "https://images.example/event.jpg",
    },
  ])("parses the $type block", (block) => {
    const parsed = parseAriRendition(rendition(block));
    expect(
      parsed && parsed.schema_version === 2 ? parsed.blocks[0]?.type : null,
    ).toBe(block.type);
  });

  it("rejects unsafe preview media and keeps actions/choices on one line", () => {
    expect(
      parseAriRendition(
        rendition({
          type: "preview",
          version: 1,
          id: "preview",
          subject: "event",
          fields: [{ id: "title", label: "Title", value: "Dinner" }],
          media_url: "http://images.example/event.jpg",
        }),
      ),
    ).toBeNull();

    const root = path.resolve(__dirname, "../../../../..");
    const preview = fs.readFileSync(
      path.join(root, "src/components/ari/renditions/AriRenditionPreview.tsx"),
      "utf8",
    );
    const chips = fs.readFileSync(
      path.join(root, "src/components/ari/QuickReplyChips.tsx"),
      "utf8",
    );
    // #4599 one card: the two-action cap now lives in footerActions (and
    // ariCanonicalFooterActions for canonical cards).
    expect(preview).toContain("(rendition.actions ?? []).slice(0, 2)");
    expect(preview).toContain(
      'import Svg, { Circle, Polyline } from "react-native-svg"',
    );
    expect(preview).toContain(
      'importantForAccessibility="no-hide-descendants"',
    );
    expect(preview).toContain('accessibilityRole="checkbox"');
    expect(preview).toContain("stroke={color.text2}");
    expect(preview).toContain("diffArrow: { color: color.text2");
    expect(preview).toContain("previewSubject: {\n    color: color.text2");
    expect(preview).not.toContain("metricSeriesBar");
    expect(preview).toContain(
      'actions: { flexDirection: "row", gap: space[2] }',
    );
    expect(chips).toContain("<ScrollView");
    expect(chips).toContain("horizontal");
    expect(chips).not.toMatch(/choiceRow:\s*\{[^}]*flexWrap/s);
  });
});
